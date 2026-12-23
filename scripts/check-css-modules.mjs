import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const stylelintReq = createRequire(import.meta.resolve("stylelint/package.json"));
const postcss = stylelintReq("postcss");
const selectorParser = stylelintReq("postcss-selector-parser");

const rootReq = createRequire(import.meta.url);
const solidReq = createRequire(rootReq.resolve("vite-plugin-solid"));
const babelCoreReq = createRequire(solidReq.resolve("@babel/core"));
const babelParser = babelCoreReq("@babel/parser");
const traverseMod = babelCoreReq("@babel/traverse");
const traverse = traverseMod.default?.default ?? traverseMod.default ?? traverseMod;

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

function staticKeyName(node, computed) {
  if (!computed) return node.name;
  if (node.type === "StringLiteral") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
  return null;
}

function parseSourceFile(absPath, onImport, onUnsupported) {
  const code = fs.readFileSync(absPath, "utf8");
  if (!code.includes(".module.css")) return;
  const ast = babelParser.parse(code, {
    sourceType: "module",
    plugins: absPath.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
  });
  const isCssModule = (node) =>
    Boolean(node.source?.value.startsWith(".") && node.source.value.endsWith(".module.css"));
  const lineOf = (node) => node.loc.start.line;
  const rejectExport = ({ node }) => {
    if (node.exportKind !== "type" && isCssModule(node))
      onUnsupported(lineOf(node), "re-exports a CSS module");
  };

  traverse(ast, {
    ImportDeclaration(importPath) {
      const { node } = importPath;
      if (node.importKind === "type" || !isCssModule(node)) return;
      const [specifier] = node.specifiers;
      if (node.specifiers.length !== 1 || specifier.type !== "ImportDefaultSpecifier") {
        onUnsupported(lineOf(node), "imports a CSS module without a single default import");
        return;
      }
      const info = onImport(path.resolve(path.dirname(absPath), node.source.value), lineOf(node));
      for (const { node: ref, parent } of importPath.scope.getBinding(specifier.local.name)
        .referencePaths) {
        if (parent.type === "TSTypeQuery") continue;
        if (!/^(?:Optional)?MemberExpression$/.test(parent.type) || parent.object !== ref) {
          onUnsupported(lineOf(ref), `uses "${ref.name}" without reading a class from it`);
          continue;
        }
        const key = staticKeyName(parent.property, parent.computed);
        if (key === null) info.markDynamic();
        else info.recordStatic(key, lineOf(parent.property));
      }
    },
    ExportNamedDeclaration: rejectExport,
    ExportAllDeclaration: rejectExport,
  });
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
