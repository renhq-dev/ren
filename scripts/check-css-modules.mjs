import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "vite";

const stylelintReq = createRequire(import.meta.resolve("stylelint/package.json"));
const postcss = stylelintReq("postcss");
const selectorParser = stylelintReq("postcss-selector-parser");

const KEYFRAMES_AT_RULE = /^(?:-\w+-)?keyframes$/i;
const COMPOSES_FROM_GLOBAL_RE = /^(.+?)\s+from\s+global$/i;
const COMPOSES_FROM_RE = /^(.+?)\s+from\s+["']([^"']+)["']$/;
const COMPOSES_GLOBAL_CALL_RE = /\bglobal\(\s*[^)]*\s*\)/gi;
const GLOBAL_WRAP_RE = /^:global\(\s*([^)]+?)\s*\)$/i;
const LOCAL_WRAP_RE = /^:local\(\s*([^)]+?)\s*\)$/i;

const SKIP_CHILD_KEYS = new Set([
  "typeAnnotation",
  "typeParameters",
  "typeArguments",
  "returnType",
  "implements",
  "superTypeArguments",
]);

const LEAF_NODES = new Set([
  "BreakStatement",
  "ContinueStatement",
  "ImportDeclaration",
  "ExportAllDeclaration",
  "MetaProperty",
  "PrivateIdentifier",
  "Literal",
  "ThisExpression",
  "Super",
  "DebuggerStatement",
  "EmptyStatement",
  "TemplateElement",
  "JSXText",
  "JSXEmptyExpression",
  "JSXClosingElement",
  "JSXOpeningFragment",
  "JSXClosingFragment",
]);

const EXPRESSION_WRAPPERS = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "JSXExpressionContainer",
  "JSXSpreadChild",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSExportAssignment",
]);

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, out);
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

function isInsideKeyframes(node) {
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (cur.type === "atrule" && KEYFRAMES_AT_RULE.test(cur.name)) return true;
  }
  return false;
}

function extractLocalClasses(selector) {
  const classes = [];
  selectorParser((root) => {
    for (const sel of root.nodes) {
      const visit = (container, isGlobal) => {
        let localGlobal = isGlobal;
        for (const node of container.nodes) {
          if (node.type === "pseudo") {
            const name = node.value.toLowerCase();
            if (name === ":global" || name === ":local") {
              const nextGlobal = name === ":global";
              if (node.nodes.length > 0) {
                for (const inner of node.nodes) visit(inner, nextGlobal);
              } else {
                localGlobal = nextGlobal;
              }
              continue;
            }
            for (const inner of node.nodes) visit(inner, localGlobal);
          } else if (node.type === "class" && !localGlobal) {
            classes.push(node.value);
          }
        }
      };
      visit(sel, false);
    }
  }).processSync(selector);
  return classes;
}

function extractLocalComposesNames(raw) {
  return raw.replace(COMPOSES_GLOBAL_CALL_RE, " ").trim().split(/\s+/).filter(Boolean);
}

function parseCssModule(absPath) {
  const source = fs.readFileSync(absPath, "utf8");
  const root = postcss.parse(source, { from: absPath });
  const defined = new Map();
  const keyframes = new Set();
  const composes = [];

  root.walkAtRules((atRule) => {
    if (!KEYFRAMES_AT_RULE.test(atRule.name)) return;
    const params = atRule.params.trim();
    if (!params || GLOBAL_WRAP_RE.test(params)) return;
    const localMatch = LOCAL_WRAP_RE.exec(params);
    keyframes.add(localMatch ? localMatch[1].trim() : params);
  });

  root.walkRules((rule) => {
    if (isInsideKeyframes(rule)) return;
    const line = rule.source?.start?.line ?? 1;
    for (const cls of extractLocalClasses(rule.selector)) {
      if (!defined.has(cls)) defined.set(cls, line);
    }
    for (const child of rule.nodes ?? []) {
      if (child.type !== "decl" || child.prop.toLowerCase() !== "composes") continue;
      const declLine = child.source?.start?.line ?? line;
      const value = child.value.trim();
      if (COMPOSES_FROM_GLOBAL_RE.test(value)) continue;
      const fromMatch = COMPOSES_FROM_RE.exec(value);
      if (fromMatch) {
        const names = extractLocalComposesNames(fromMatch[1]);
        const target = fromMatch[2];
        if (target.startsWith(".") && names.length > 0) {
          composes.push({
            fromFile: absPath,
            targetFile: path.resolve(path.dirname(absPath), target),
            classNames: names,
            line: declLine,
          });
        }
      } else {
        const names = extractLocalComposesNames(value);
        if (names.length > 0) {
          composes.push({
            fromFile: absPath,
            targetFile: absPath,
            classNames: names,
            line: declLine,
          });
        }
      }
    }
  });

  return { defined, keyframes, composes };
}

function createLineCounter(code) {
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) {
    const ch = code.charCodeAt(i);
    if (ch === 13) {
      if (code.charCodeAt(i + 1) === 10) i++;
      lineStarts.push(i + 1);
    } else if (ch === 10 || ch === 0x2028 || ch === 0x2029) {
      lineStarts.push(i + 1);
    }
  }
  return (offset) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function unwrapParens(node) {
  let cur = node;
  while (cur?.type === "ParenthesizedExpression") cur = cur.expression;
  return cur;
}

function staticKeyName(node, computed) {
  if (!computed) return node.type === "Identifier" ? node.name : null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (
    node.type === "TemplateLiteral" &&
    node.expressions.length === 0 &&
    node.quasis.length === 1 &&
    typeof node.quasis[0].value.cooked === "string"
  ) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

function extendScope(shadowed, names) {
  return names.size === 0 ? shadowed : new Set([...shadowed, ...names]);
}

function collectPatternNames(node, out = new Set()) {
  if (!node) return out;
  if (node.type === "Identifier") out.add(node.name);
  else if (node.type === "AssignmentPattern") collectPatternNames(node.left, out);
  else if (node.type === "RestElement") collectPatternNames(node.argument, out);
  else if (node.type === "TSParameterProperty") collectPatternNames(node.parameter, out);
  else if (node.type === "ArrayPattern") {
    for (const el of node.elements) collectPatternNames(el, out);
  } else if (node.type === "ObjectPattern") {
    for (const prop of node.properties) {
      collectPatternNames(prop.type === "RestElement" ? prop.argument : prop.value, out);
    }
  }
  return out;
}

function collectBlockBindings(statements, out = new Set()) {
  for (const stmt of statements) {
    if (!stmt || stmt.declare) continue;
    const target =
      (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") &&
      stmt.exportKind !== "type"
        ? stmt.declaration
        : stmt;
    if (!target || target.declare) continue;
    if (target.type === "VariableDeclaration") {
      for (const decl of target.declarations) collectPatternNames(decl.id, out);
    } else if (
      (target.type === "FunctionDeclaration" ||
        target.type === "ClassDeclaration" ||
        target.type === "TSEnumDeclaration" ||
        target.type === "TSModuleDeclaration") &&
      target.id?.type === "Identifier"
    ) {
      out.add(target.id.name);
    }
  }
  return out;
}

function parseSourceFile(absPath, onImport, onUnsupported) {
  const code = fs.readFileSync(absPath, "utf8");
  if (!code.includes(".module.css")) return;
  const { program, errors } = parseSync(absPath, code, { sourceType: "module" });
  if (errors.length > 0) throw new Error(`Failed to parse ${absPath}: ${errors[0].message}`);

  const lineOf = createLineCounter(code);
  const isCssModule = (node) =>
    typeof node.source?.value === "string" &&
    node.source.value.startsWith(".") &&
    node.source.value.endsWith(".module.css");

  const bindings = new Map();
  for (const stmt of program.body) {
    if (stmt.type === "ImportDeclaration") {
      if (stmt.importKind === "type" || !isCssModule(stmt)) continue;
      const [spec] = stmt.specifiers;
      if (stmt.specifiers.length !== 1 || spec.type !== "ImportDefaultSpecifier") {
        onUnsupported(lineOf(stmt.start), "imports a CSS module without a single default import");
        continue;
      }
      bindings.set(
        spec.local.name,
        onImport(path.resolve(path.dirname(absPath), stmt.source.value), lineOf(stmt.start)),
      );
    } else if (
      (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportAllDeclaration") &&
      stmt.exportKind !== "type" &&
      isCssModule(stmt)
    ) {
      onUnsupported(lineOf(stmt.start), "re-exports a CSS module");
    }
  }
  if (bindings.size === 0) return;

  const reportUnsupportedRef = (name, offset) =>
    onUnsupported(lineOf(offset), `uses "${name}" without reading a class from it`);

  const visitPattern = (node, shadowed) => {
    if (!node || node.type === "Identifier") return;
    if (node.type === "AssignmentPattern") {
      visitPattern(node.left, shadowed);
      visit(node.right, shadowed);
    } else if (node.type === "RestElement") {
      visitPattern(node.argument, shadowed);
    } else if (node.type === "ArrayPattern") {
      for (const el of node.elements) visitPattern(el, shadowed);
    } else if (node.type === "ObjectPattern") {
      for (const prop of node.properties) {
        if (prop.type === "RestElement") visitPattern(prop.argument, shadowed);
        else {
          if (prop.computed) visit(prop.key, shadowed);
          visitPattern(prop.value, shadowed);
        }
      }
    } else if (node.type === "TSParameterProperty") {
      for (const dec of node.decorators ?? []) visit(dec, shadowed);
      visitPattern(node.parameter, shadowed);
    }
  };

  function visit(node, shadowed) {
    if (!node || typeof node !== "object" || LEAF_NODES.has(node.type)) return;
    if (EXPRESSION_WRAPPERS.has(node.type)) {
      visit(node.expression, shadowed);
      return;
    }
    switch (node.type) {
      case "Identifier":
        if (bindings.has(node.name) && !shadowed.has(node.name)) {
          reportUnsupportedRef(node.name, node.start);
        }
        return;
      case "MemberExpression": {
        const obj = unwrapParens(node.object);
        if (obj?.type === "Identifier" && bindings.has(obj.name) && !shadowed.has(obj.name)) {
          const info = bindings.get(obj.name);
          const prop = node.computed ? unwrapParens(node.property) : node.property;
          const key = staticKeyName(prop, node.computed);
          if (key === null) {
            info.markDynamic();
            if (node.computed) visit(node.property, shadowed);
          } else {
            info.recordStatic(key, lineOf(prop.start));
          }
          return;
        }
        visit(node.object, shadowed);
        if (node.computed) visit(node.property, shadowed);
        return;
      }
      case "BlockStatement":
      case "StaticBlock": {
        const inner = extendScope(shadowed, collectBlockBindings(node.body));
        for (const stmt of node.body) visit(stmt, inner);
        return;
      }
      case "SwitchStatement": {
        visit(node.discriminant, shadowed);
        const names = new Set();
        for (const item of node.cases) collectBlockBindings(item.consequent, names);
        const inner = extendScope(shadowed, names);
        for (const item of node.cases) {
          visit(item.test, inner);
          for (const stmt of item.consequent) visit(stmt, inner);
        }
        return;
      }
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const head = node.type === "ForStatement" ? node.init : node.left;
        const names = new Set();
        if (head?.type === "VariableDeclaration") {
          for (const decl of head.declarations) collectPatternNames(decl.id, names);
        }
        const loopScope = extendScope(shadowed, names);
        if (node.type === "ForStatement") {
          visit(node.init, loopScope);
          visit(node.test, loopScope);
          visit(node.update, loopScope);
        } else {
          visit(node.left, loopScope);
          visit(node.right, loopScope);
        }
        visit(node.body, loopScope);
        return;
      }
      case "CatchClause": {
        const scope = node.param
          ? extendScope(shadowed, collectPatternNames(node.param))
          : shadowed;
        if (node.param) visitPattern(node.param, scope);
        visit(node.body, scope);
        return;
      }
      case "VariableDeclaration":
        if (node.declare) return;
        for (const decl of node.declarations) {
          visitPattern(decl.id, shadowed);
          visit(decl.init, shadowed);
        }
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        if (node.declare) return;
        const names = new Set();
        if (node.type === "FunctionExpression" && node.id?.type === "Identifier") {
          names.add(node.id.name);
        }
        for (const param of node.params) collectPatternNames(param, names);
        const fnScope = extendScope(shadowed, names);
        for (const param of node.params) visitPattern(param, fnScope);
        visit(node.body, fnScope);
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        if (node.declare) return;
        for (const dec of node.decorators ?? []) visit(dec, shadowed);
        const classScope =
          node.type === "ClassExpression" && node.id?.type === "Identifier"
            ? extendScope(shadowed, new Set([node.id.name]))
            : shadowed;
        visit(node.superClass, classScope);
        for (const member of node.body.body) visit(member, classScope);
        return;
      }
      case "MethodDefinition":
      case "PropertyDefinition":
      case "AccessorProperty":
        if (node.declare) return;
        for (const dec of node.decorators ?? []) visit(dec, shadowed);
        if (node.computed) visit(node.key, shadowed);
        visit(node.value, shadowed);
        return;
      case "ObjectExpression":
      case "ObjectPattern":
        for (const prop of node.properties) {
          if (prop.type === "SpreadElement" || prop.type === "RestElement") {
            visit(prop.argument, shadowed);
          } else {
            if (prop.computed) visit(prop.key, shadowed);
            visit(prop.value, shadowed);
          }
        }
        return;
      case "LabeledStatement":
        visit(node.body, shadowed);
        return;
      case "ExportNamedDeclaration":
        if (node.exportKind === "type") return;
        if (node.declaration) visit(node.declaration, shadowed);
        else if (!node.source) {
          for (const spec of node.specifiers ?? []) {
            if (spec.exportKind !== "type") visit(spec.local, shadowed);
          }
        }
        return;
      case "ExportDefaultDeclaration":
        if (node.exportKind !== "type") visit(node.declaration, shadowed);
        return;
      case "JSXOpeningElement": {
        const tag = node.name;
        if (tag?.type === "JSXIdentifier") {
          if (/^[A-Z_$]/.test(tag.name) && bindings.has(tag.name) && !shadowed.has(tag.name)) {
            reportUnsupportedRef(tag.name, tag.start);
          }
        } else if (tag?.type === "JSXMemberExpression") {
          let root = tag.object;
          while (root?.type === "JSXMemberExpression") root = root.object;
          if (
            root?.type === "JSXIdentifier" &&
            bindings.has(root.name) &&
            !shadowed.has(root.name)
          ) {
            reportUnsupportedRef(root.name, root.start);
          }
        }
        for (const attr of node.attributes) visit(attr, shadowed);
        return;
      }
      case "JSXAttribute":
        visit(node.value, shadowed);
        return;
      case "TSEnumDeclaration": {
        if (node.declare || !node.body?.members) return;
        const names = new Set();
        for (const m of node.body.members) {
          if (!m.computed && m.id?.type === "Identifier") names.add(m.id.name);
        }
        const scope = extendScope(shadowed, names);
        for (const m of node.body.members) {
          if (m.computed) visit(m.id, scope);
          visit(m.initializer, scope);
        }
        return;
      }
      case "TSModuleDeclaration":
        if (node.declare || !node.body) return;
        if (node.body.type === "TSModuleBlock") {
          const scope = extendScope(shadowed, collectBlockBindings(node.body.body));
          for (const stmt of node.body.body) visit(stmt, scope);
        } else {
          visit(node.body, shadowed);
        }
        return;
      default:
        if (node.type.startsWith("TS")) return;
        for (const [key, value] of Object.entries(node)) {
          if (SKIP_CHILD_KEYS.has(key) || !value || typeof value !== "object") continue;
          if (Array.isArray(value)) {
            for (const item of value) {
              if (item && typeof item === "object" && typeof item.type === "string") {
                visit(item, shadowed);
              }
            }
          } else if (typeof value.type === "string") {
            visit(value, shadowed);
          }
        }
    }
  }

  const topShadowed = new Set();
  for (const stmt of program.body) visit(stmt, topShadowed);
}

export function checkCssModules(rootDir) {
  const srcDir = path.join(rootDir, "src");
  const rel = (abs) => path.relative(rootDir, abs).replace(/\\/g, "/");
  const cssFiles = walkFiles(srcDir, (f) => f.endsWith(".module.css")).sort((a, b) =>
    a.localeCompare(b),
  );
  const tsFiles = walkFiles(srcDir, (f) => /\.(?:ts|tsx)$/.test(f) && !f.endsWith(".d.ts")).sort(
    (a, b) => a.localeCompare(b),
  );

  const modules = new Map();
  const errors = [];

  for (const cssFile of cssFiles) {
    const parsed = parseCssModule(cssFile);
    modules.set(cssFile, {
      defined: parsed.defined,
      keyframes: parsed.keyframes,
      composes: parsed.composes,
      composedBy: new Set(),
      used: new Set(),
      refs: [],
      dynamic: false,
    });
  }

  for (const [cssFile, mod] of modules) {
    for (const edge of mod.composes) {
      const target = modules.get(edge.targetFile);
      if (!target) {
        errors.push({
          kind: "missing-composes-module",
          file: rel(cssFile),
          line: edge.line,
          message: `composes target "${rel(edge.targetFile)}" does not exist`,
        });
        continue;
      }
      if (edge.targetFile !== cssFile) target.composedBy.add(rel(cssFile));
      for (const name of edge.classNames) {
        if (!target.defined.has(name)) {
          errors.push({
            kind: "missing-composes-class",
            file: rel(cssFile),
            line: edge.line,
            name,
            target: rel(edge.targetFile),
            message: `composed class ".${name}" is not defined in ${rel(edge.targetFile)}`,
          });
        } else {
          target.used.add(name);
        }
      }
    }
  }

  for (const tsFile of tsFiles) {
    const file = rel(tsFile);
    parseSourceFile(
      tsFile,
      (targetFile, line) => {
        const mod = modules.get(targetFile);
        if (!mod) {
          errors.push({
            kind: "missing-module",
            file,
            line,
            message: `CSS module "${rel(targetFile)}" does not exist`,
          });
          return { recordStatic() {}, markDynamic() {} };
        }
        const composers = [...mod.composedBy];
        if (composers.length > 0) {
          const others = composers.length > 1 ? ` and ${composers.length - 1} more` : "";
          errors.push({
            kind: "composed-and-imported",
            file,
            line,
            target: rel(targetFile),
            message: `${rel(targetFile)} is composed by ${composers[0]}${others}, so importing it here can move its rules after the ones that compose it and override them. Compose the class in this component's own CSS module, or replace every composes of it with an import`,
          });
        }
        return {
          recordStatic(name, refLine) {
            mod.refs.push({ file, line: refLine, name });
            mod.used.add(name);
          },
          markDynamic() {
            mod.dynamic = true;
          },
        };
      },
      (line, problem) =>
        errors.push({
          kind: "unsupported-form",
          file,
          line,
          message: `${problem}. Use import styles from "./X.module.css" and read classes as styles.name, styles["name"], or styles[key]`,
        }),
    );
  }

  for (const [cssFile, mod] of modules) {
    for (const ref of mod.refs) {
      if (!mod.defined.has(ref.name) && !mod.keyframes.has(ref.name)) {
        errors.push({
          kind: "missing-class",
          file: ref.file,
          line: ref.line,
          name: ref.name,
          target: rel(cssFile),
          message: `class ".${ref.name}" is not defined in ${rel(cssFile)}`,
        });
      }
    }
    if (!mod.dynamic) {
      for (const [name, defLine] of mod.defined) {
        if (!mod.used.has(name)) {
          errors.push({
            kind: "unused-class",
            file: rel(cssFile),
            line: defLine,
            name,
            message: `unused CSS Module class ".${name}"`,
          });
        }
      }
    }
  }

  errors.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.message.localeCompare(b.message),
  );
  return { moduleCount: modules.size, errors };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const rootDir = path.resolve(process.argv[2] ?? process.cwd());
  const { moduleCount, errors } = checkCssModules(rootDir);
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`${err.file}:${err.line} [${err.kind}] ${err.message}`);
    }
    console.error(
      `\ncheck-css-modules: ${errors.length} problem(s) across ${moduleCount} CSS modules`,
    );
    process.exit(1);
  }
  console.log(`check-css-modules: 0 problems across ${moduleCount} CSS modules`);
}
