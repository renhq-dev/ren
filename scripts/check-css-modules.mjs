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
      const target = fromMatch?.[2];
      if (target && !target.startsWith(".")) continue;
      const classNames = extractLocalComposesNames(fromMatch ? fromMatch[1] : value);
      if (classNames.length > 0) {
        composes.push({
          fromFile: absPath,
          targetFile: target ? path.resolve(path.dirname(absPath), target) : absPath,
          classNames,
          line: declLine,
        });
      }
    }
  });

  return { defined, keyframes, composes };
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

function addPatternNames(node, out) {
  if (!node) return;
  if (node.type === "Identifier") out.add(node.name);
  else if (node.type === "AssignmentPattern") addPatternNames(node.left, out);
  else if (node.type === "RestElement") addPatternNames(node.argument, out);
  else if (node.type === "ArrayPattern") {
    for (const el of node.elements) addPatternNames(el, out);
  } else if (node.type === "ObjectPattern") {
    for (const prop of node.properties) {
      addPatternNames(prop.type === "RestElement" ? prop.argument : prop.value, out);
    }
  }
}

function collectBlockBindings(statements, out) {
  for (const stmt of statements) {
    if (!stmt || stmt.declare) continue;
    if (stmt.type === "VariableDeclaration") {
      for (const decl of stmt.declarations) addPatternNames(decl.id, out);
    } else if (
      (stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") &&
      stmt.id?.type === "Identifier"
    ) {
      out.add(stmt.id.name);
    }
  }
}

function extendScope(shadowed, names) {
  return names.size === 0 ? shadowed : new Set([...shadowed, ...names]);
}

function createLineCounter(code) {
  const starts = [0];
  for (let i = 0; i < code.length; i++) {
    const ch = code.charCodeAt(i);
    if (ch === 13) {
      if (code.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (ch === 10 || ch === 0x2028 || ch === 0x2029) {
      starts.push(i + 1);
    }
  }
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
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

  const isActive = (name, shadowed) => bindings.has(name) && !shadowed.has(name);
  const reportRef = (name, offset) =>
    onUnsupported(lineOf(offset), `uses "${name}" without reading a class from it`);

  const visitChildren = (node, shadowed) => {
    for (const key in node) {
      if (!Object.hasOwn(node, key) || SKIP_CHILD_KEYS.has(key)) continue;
      const value = node[key];
      if (!value || typeof value !== "object") continue;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const item = value[i];
          if (item && typeof item === "object" && typeof item.type === "string") {
            visit(item, shadowed);
          }
        }
      } else if (typeof value.type === "string") {
        visit(value, shadowed);
      }
    }
  };

  const visitPattern = (node, shadowed) => {
    if (!node || node.type === "Identifier") return;
    if (node.type === "AssignmentPattern") {
      visitPattern(node.left, shadowed);
      visit(node.right, shadowed);
    } else if (node.type === "RestElement") visitPattern(node.argument, shadowed);
    else if (node.type === "ArrayPattern") {
      for (const el of node.elements) visitPattern(el, shadowed);
    } else if (node.type === "ObjectPattern") {
      for (const prop of node.properties) {
        if (prop.type === "RestElement") visitPattern(prop.argument, shadowed);
        else {
          if (prop.computed) visit(prop.key, shadowed);
          visitPattern(prop.value, shadowed);
        }
      }
    }
  };

  function visit(node, shadowed) {
    if (!node || typeof node !== "object") return;
    if (EXPRESSION_WRAPPERS.has(node.type)) {
      visit(node.expression, shadowed);
      return;
    }
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "BreakStatement":
      case "ContinueStatement":
      case "Literal":
      case "JSXText":
      case "JSXClosingElement":
        return;
      case "Identifier":
        if (isActive(node.name, shadowed)) reportRef(node.name, node.start);
        return;
      case "MemberExpression": {
        const obj = unwrapParens(node.object);
        if (obj?.type === "Identifier" && isActive(obj.name, shadowed)) {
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
      case "BlockStatement": {
        const names = new Set();
        collectBlockBindings(node.body, names);
        const inner = extendScope(shadowed, names);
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
          for (const decl of head.declarations) addPatternNames(decl.id, names);
        }
        visitChildren(node, extendScope(shadowed, names));
        return;
      }
      case "CatchClause": {
        const names = new Set();
        addPatternNames(node.param, names);
        visit(node.body, extendScope(shadowed, names));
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
        for (const param of node.params) addPatternNames(param, names);
        const fnScope = extendScope(shadowed, names);
        for (const param of node.params) visitPattern(param, fnScope);
        visit(node.body, fnScope);
        return;
      }
      case "MethodDefinition":
      case "PropertyDefinition":
        if (node.declare) return;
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
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
        if (node.exportKind === "type") return;
        if (node.declaration) visit(node.declaration, shadowed);
        else if (!node.source) {
          for (const spec of node.specifiers ?? []) {
            if (spec.exportKind !== "type") visit(spec.local, shadowed);
          }
        }
        return;
      case "JSXOpeningElement": {
        let root = node.name;
        const isMember = root?.type === "JSXMemberExpression";
        while (root?.type === "JSXMemberExpression") root = root.object;
        if (
          root?.type === "JSXIdentifier" &&
          (isMember || /^[A-Z_$]/.test(root.name)) &&
          isActive(root.name, shadowed)
        ) {
          reportRef(root.name, root.start);
        }
        for (const attr of node.attributes) visit(attr, shadowed);
        return;
      }
      case "JSXAttribute":
        visit(node.value, shadowed);
        return;
      default:
        if (!node.type.startsWith("TS")) visitChildren(node, shadowed);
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
