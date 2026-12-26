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

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function isInsideKeyframes(node) {
  let current = node.parent;
  while (current) {
    if (current.type === "atrule" && KEYFRAMES_AT_RULE.test(current.name)) return true;
    current = current.parent;
  }
  return false;
}

function extractLocalClasses(selector) {
  const classes = [];
  const processor = selectorParser((root) => {
    for (const sel of root.nodes) {
      const visit = (container, isGlobal) => {
        let localGlobal = isGlobal;
        for (const node of container.nodes) {
          if (node.type === "pseudo") {
            const name = node.value.toLowerCase();
            if (name === ":global") {
              if (node.nodes.length > 0) {
                for (const inner of node.nodes) visit(inner, true);
              } else {
                localGlobal = true;
              }
              continue;
            }
            if (name === ":local") {
              if (node.nodes.length > 0) {
                for (const inner of node.nodes) visit(inner, false);
              } else {
                localGlobal = false;
              }
              continue;
            }
            for (const inner of node.nodes) visit(inner, localGlobal);
            continue;
          }
          if (node.type === "class" && !localGlobal) {
            classes.push(node.value);
          }
        }
      };
      visit(sel, false);
    }
  });
  processor.processSync(selector);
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
    if (!rule.nodes) return;
    for (const child of rule.nodes) {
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

const SKIP_CHILD_KEYS = new Set([
  "typeAnnotation",
  "typeParameters",
  "typeArguments",
  "returnType",
  "implements",
  "superTypeArguments",
]);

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
  let current = node;
  while (current?.type === "ParenthesizedExpression") current = current.expression;
  return current;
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
  if (names.size === 0) return shadowed;
  const next = new Set(shadowed);
  for (const name of names) next.add(name);
  return next;
}

function collectPatternNames(node, out = new Set()) {
  if (!node) return out;
  switch (node.type) {
    case "Identifier":
      out.add(node.name);
      return out;
    case "AssignmentPattern":
      return collectPatternNames(node.left, out);
    case "RestElement":
      return collectPatternNames(node.argument, out);
    case "ArrayPattern":
      for (const el of node.elements) collectPatternNames(el, out);
      return out;
    case "ObjectPattern":
      for (const prop of node.properties) {
        if (prop.type === "RestElement") collectPatternNames(prop.argument, out);
        else collectPatternNames(prop.value, out);
      }
      return out;
    case "TSParameterProperty":
      return collectPatternNames(node.parameter, out);
    default:
      return out;
  }
}

function collectBlockBindings(statements, out = new Set()) {
  for (const stmt of statements) {
    if (!stmt || stmt.declare) continue;
    switch (stmt.type) {
      case "VariableDeclaration":
        if (stmt.kind !== "var") {
          for (const decl of stmt.declarations) collectPatternNames(decl.id, out);
        }
        break;
      case "FunctionDeclaration":
      case "ClassDeclaration":
      case "TSEnumDeclaration":
        if (stmt.id?.type === "Identifier") out.add(stmt.id.name);
        break;
      case "TSModuleDeclaration":
        if (stmt.id?.type === "Identifier") out.add(stmt.id.name);
        break;
      case "ExportNamedDeclaration":
        if (stmt.exportKind !== "type" && stmt.declaration) {
          collectBlockBindings([stmt.declaration], out);
        }
        break;
      case "ExportDefaultDeclaration":
        if (
          stmt.exportKind !== "type" &&
          (stmt.declaration?.type === "FunctionDeclaration" ||
            stmt.declaration?.type === "ClassDeclaration") &&
          !stmt.declaration.declare &&
          stmt.declaration.id?.type === "Identifier"
        ) {
          out.add(stmt.declaration.id.name);
        }
        break;
    }
  }
  return out;
}

function collectVarBindings(node, out = new Set()) {
  if (!node || typeof node !== "object") return out;
  switch (node.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "StaticBlock":
    case "TSModuleDeclaration":
      return out;
    case "VariableDeclaration":
      if (node.kind === "var" && !node.declare) {
        for (const decl of node.declarations) collectPatternNames(decl.id, out);
      }
      return out;
    case "BlockStatement":
      for (const stmt of node.body) collectVarBindings(stmt, out);
      return out;
    case "IfStatement":
      collectVarBindings(node.consequent, out);
      collectVarBindings(node.alternate, out);
      return out;
    case "ForStatement":
      collectVarBindings(node.init, out);
      collectVarBindings(node.body, out);
      return out;
    case "ForInStatement":
    case "ForOfStatement":
      collectVarBindings(node.left, out);
      collectVarBindings(node.body, out);
      return out;
    case "WhileStatement":
    case "DoWhileStatement":
    case "WithStatement":
    case "LabeledStatement":
      collectVarBindings(node.body, out);
      return out;
    case "SwitchStatement":
      for (const item of node.cases) {
        for (const stmt of item.consequent) collectVarBindings(stmt, out);
      }
      return out;
    case "TryStatement":
      collectVarBindings(node.block, out);
      if (node.handler) collectVarBindings(node.handler.body, out);
      collectVarBindings(node.finalizer, out);
      return out;
    case "ExportNamedDeclaration":
      collectVarBindings(node.declaration, out);
      return out;
    default:
      return out;
  }
}

function collectVarBindingsFromStatements(statements, out = new Set()) {
  for (const stmt of statements) collectVarBindings(stmt, out);
  return out;
}

function parseSourceFile(absPath, onImport, onUnsupported) {
  const code = fs.readFileSync(absPath, "utf8");
  if (!code.includes(".module.css")) return;
  const { program, errors } = parseSync(absPath, code, { sourceType: "module" });
  if (errors.length > 0) {
    throw new Error(`Failed to parse ${absPath}: ${errors[0].message}`);
  }

  const lineOf = createLineCounter(code);
  const isCssModule = (node) =>
    Boolean(
      node.source &&
      typeof node.source.value === "string" &&
      node.source.value.startsWith(".") &&
      node.source.value.endsWith(".module.css"),
    );

  const bindings = new Map();

  for (const stmt of program.body) {
    if (stmt.type === "ImportDeclaration") {
      if (stmt.importKind === "type" || !isCssModule(stmt)) continue;
      const [specifier] = stmt.specifiers;
      if (stmt.specifiers.length !== 1 || specifier.type !== "ImportDefaultSpecifier") {
        onUnsupported(lineOf(stmt.start), "imports a CSS module without a single default import");
        continue;
      }
      const info = onImport(
        path.resolve(path.dirname(absPath), stmt.source.value),
        lineOf(stmt.start),
      );
      bindings.set(specifier.local.name, info);
    } else if (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportAllDeclaration") {
      if (stmt.exportKind !== "type" && isCssModule(stmt)) {
        onUnsupported(lineOf(stmt.start), "re-exports a CSS module");
      }
    }
  }

  if (bindings.size === 0) return;

  function reportUnsupportedRef(name, offset) {
    onUnsupported(lineOf(offset), `uses "${name}" without reading a class from it`);
  }

  function visitBindingPattern(node, shadowed) {
    if (!node) return;
    switch (node.type) {
      case "Identifier":
        return;
      case "AssignmentPattern":
        visitBindingPattern(node.left, shadowed);
        visit(node.right, shadowed);
        return;
      case "RestElement":
        visitBindingPattern(node.argument, shadowed);
        return;
      case "ArrayPattern":
        for (const el of node.elements) visitBindingPattern(el, shadowed);
        return;
      case "ObjectPattern":
        for (const prop of node.properties) {
          if (prop.type === "RestElement") {
            visitBindingPattern(prop.argument, shadowed);
          } else {
            if (prop.computed) visit(prop.key, shadowed);
            visitBindingPattern(prop.value, shadowed);
          }
        }
        return;
      case "TSParameterProperty":
        if (node.decorators) {
          for (const dec of node.decorators) visit(dec, shadowed);
        }
        visitBindingPattern(node.parameter, shadowed);
        return;
    }
  }

  function visit(node, shadowed) {
    if (!node || typeof node !== "object") return;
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
      case "ChainExpression":
      case "ParenthesizedExpression":
        visit(node.expression, shadowed);
        return;
      case "BlockStatement": {
        const inner = extendScope(shadowed, collectBlockBindings(node.body));
        for (const stmt of node.body) visit(stmt, inner);
        return;
      }
      case "SwitchStatement": {
        visit(node.discriminant, shadowed);
        const switchBindings = new Set();
        for (const item of node.cases) collectBlockBindings(item.consequent, switchBindings);
        const inner = extendScope(shadowed, switchBindings);
        for (const item of node.cases) {
          visit(item.test, inner);
          for (const stmt of item.consequent) visit(stmt, inner);
        }
        return;
      }
      case "ForStatement": {
        let loopScope = shadowed;
        if (node.init?.type === "VariableDeclaration" && node.init.kind !== "var") {
          const names = new Set();
          for (const decl of node.init.declarations) collectPatternNames(decl.id, names);
          loopScope = extendScope(shadowed, names);
        }
        visit(node.init, loopScope);
        visit(node.test, loopScope);
        visit(node.update, loopScope);
        visit(node.body, loopScope);
        return;
      }
      case "ForInStatement":
      case "ForOfStatement": {
        let loopScope = shadowed;
        if (node.left?.type === "VariableDeclaration" && node.left.kind !== "var") {
          const names = new Set();
          for (const decl of node.left.declarations) collectPatternNames(decl.id, names);
          loopScope = extendScope(shadowed, names);
        }
        visit(node.left, loopScope);
        visit(node.right, loopScope);
        visit(node.body, loopScope);
        return;
      }
      case "CatchClause": {
        const catchScope = node.param
          ? extendScope(shadowed, collectPatternNames(node.param))
          : shadowed;
        if (node.param) visitBindingPattern(node.param, catchScope);
        visit(node.body, catchScope);
        return;
      }
      case "VariableDeclaration":
        if (node.declare) return;
        for (const decl of node.declarations) {
          visitBindingPattern(decl.id, shadowed);
          visit(decl.init, shadowed);
        }
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        if (node.declare) return;
        const paramNames = new Set();
        if (node.type === "FunctionExpression" && node.id?.type === "Identifier") {
          paramNames.add(node.id.name);
        }
        for (const param of node.params) collectPatternNames(param, paramNames);
        const paramScope = extendScope(shadowed, paramNames);
        for (const param of node.params) visitBindingPattern(param, paramScope);
        const bodyScope =
          node.body?.type === "BlockStatement"
            ? extendScope(paramScope, collectVarBindingsFromStatements(node.body.body))
            : paramScope;
        visit(node.body, bodyScope);
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        if (node.declare) return;
        if (node.decorators) {
          for (const dec of node.decorators) visit(dec, shadowed);
        }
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
        if (node.decorators) {
          for (const dec of node.decorators) visit(dec, shadowed);
        }
        if (node.computed) visit(node.key, shadowed);
        visit(node.value, shadowed);
        return;
      case "StaticBlock": {
        const staticBindings = collectBlockBindings(node.body);
        collectVarBindingsFromStatements(node.body, staticBindings);
        const staticScope = extendScope(shadowed, staticBindings);
        for (const stmt of node.body) visit(stmt, staticScope);
        return;
      }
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
      case "ArrayPattern":
        for (const el of node.elements) visit(el, shadowed);
        return;
      case "AssignmentPattern":
        visit(node.left, shadowed);
        visit(node.right, shadowed);
        return;
      case "RestElement":
        visit(node.argument, shadowed);
        return;
      case "LabeledStatement":
        visit(node.body, shadowed);
        return;
      case "BreakStatement":
      case "ContinueStatement":
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "MetaProperty":
      case "PrivateIdentifier":
      case "Literal":
      case "ThisExpression":
      case "Super":
      case "DebuggerStatement":
      case "EmptyStatement":
      case "TemplateElement":
      case "JSXText":
      case "JSXEmptyExpression":
      case "JSXClosingElement":
      case "JSXOpeningFragment":
      case "JSXClosingFragment":
        return;
      case "ExportNamedDeclaration":
        if (node.exportKind === "type") return;
        if (node.declaration) {
          visit(node.declaration, shadowed);
        } else if (!node.source && node.specifiers) {
          for (const spec of node.specifiers) {
            if (spec.exportKind !== "type") visit(spec.local, shadowed);
          }
        }
        return;
      case "ExportDefaultDeclaration":
        if (node.exportKind === "type") return;
        visit(node.declaration, shadowed);
        return;
      case "JSXElement":
        visit(node.openingElement, shadowed);
        for (const child of node.children) visit(child, shadowed);
        return;
      case "JSXFragment":
        for (const child of node.children) visit(child, shadowed);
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
      case "JSXSpreadAttribute":
        visit(node.argument, shadowed);
        return;
      case "JSXExpressionContainer":
      case "JSXSpreadChild":
        visit(node.expression, shadowed);
        return;
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "TSTypeAssertion":
      case "TSInstantiationExpression":
      case "TSExportAssignment":
        visit(node.expression, shadowed);
        return;
      case "TSEnumDeclaration": {
        if (node.declare || !node.body?.members) return;
        const memberNames = new Set();
        for (const member of node.body.members) {
          if (!member.computed && member.id?.type === "Identifier") {
            memberNames.add(member.id.name);
          }
        }
        const enumScope = extendScope(shadowed, memberNames);
        for (const member of node.body.members) {
          if (member.computed) visit(member.id, enumScope);
          visit(member.initializer, enumScope);
        }
        return;
      }
      case "TSModuleDeclaration":
        if (node.declare || !node.body) return;
        if (node.body.type === "TSModuleBlock") {
          const nsBindings = collectBlockBindings(node.body.body);
          collectVarBindingsFromStatements(node.body.body, nsBindings);
          const nsScope = extendScope(shadowed, nsBindings);
          for (const stmt of node.body.body) visit(stmt, nsScope);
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
  return {
    moduleCount: modules.size,
    errors,
  };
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
