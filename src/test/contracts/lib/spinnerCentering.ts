import path from "node:path";
import { splitSelectorList, type Rule } from "../../../styles/cssInvariants/parse";
import {
  isNode,
  jsxAttributes,
  lineAt,
  parseTsModule,
  unwrapParens,
  walk,
  type AstNode,
} from "../../ast";

const SPINNER_WRAPPER_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);
const SPINNER_COMPONENT_TAGS = new Set(["Spinner", "DelayedSpinner"]);
const LOADING_CONTAINER_TAGS = new Set(["LoadingPane", "InlineLoading"]);

function collectCssModuleImports(file: string, program: AstNode): Map<string, string> {
  const imports = new Map<string, string>();
  const body = Array.isArray(program.body) ? program.body : [];
  const dir = path.posix.dirname(file);
  for (const stmt of body) {
    if (!isNode(stmt) || stmt.type !== "ImportDeclaration") continue;
    const source =
      isNode(stmt.source) && typeof stmt.source.value === "string" ? stmt.source.value : null;
    if (!source?.endsWith(".module.css")) continue;
    const specifiers = Array.isArray(stmt.specifiers) ? stmt.specifiers : [];
    const def = specifiers.find((s) => isNode(s) && s.type === "ImportDefaultSpecifier");
    if (!isNode(def) || !isNode(def.local) || typeof def.local.name !== "string") continue;
    imports.set(def.local.name, path.posix.normalize(path.posix.join(dir, source)));
  }
  return imports;
}

function collectClassRefsFromExpr(
  expr: AstNode,
  cssImports: ReadonlyMap<string, string>,
  out: { file: string; className: string }[],
): void {
  const node = unwrapParens(expr);
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    isNode(node.object) &&
    node.object.type === "Identifier" &&
    typeof node.object.name === "string" &&
    isNode(node.property) &&
    node.property.type === "Identifier" &&
    typeof node.property.name === "string"
  ) {
    const cssFile = cssImports.get(node.object.name);
    if (cssFile) out.push({ file: cssFile, className: node.property.name });
    return;
  }
  if (node.type === "TemplateLiteral" && Array.isArray(node.expressions)) {
    for (const sub of node.expressions) {
      if (isNode(sub)) collectClassRefsFromExpr(sub, cssImports, out);
    }
    return;
  }
  if (node.type === "ConditionalExpression") {
    if (isNode(node.consequent)) collectClassRefsFromExpr(node.consequent, cssImports, out);
    if (isNode(node.alternate)) collectClassRefsFromExpr(node.alternate, cssImports, out);
    return;
  }
  if (node.type === "LogicalExpression") {
    if (isNode(node.left)) collectClassRefsFromExpr(node.left, cssImports, out);
    if (isNode(node.right)) collectClassRefsFromExpr(node.right, cssImports, out);
  }
}

function collectAttrClassRefs(
  attr: AstNode | undefined,
  cssImports: ReadonlyMap<string, string>,
): { file: string; className: string }[] {
  const value = attr?.value;
  if (!isNode(value) || value.type !== "JSXExpressionContainer" || !isNode(value.expression)) {
    return [];
  }
  const out: { file: string; className: string }[] = [];
  collectClassRefsFromExpr(value.expression, cssImports, out);
  return out;
}

function baseClassDecls(
  rulesByFile: ReadonlyMap<string, readonly Rule[]>,
  cssFile: string,
  className: string,
  seen: Set<string> = new Set(),
): Map<string, string> {
  const visitKey = `${cssFile}#${className}`;
  if (seen.has(visitKey)) return new Map();
  seen.add(visitKey);
  const rules = rulesByFile.get(cssFile) ?? [];
  const target = `.${className}`;
  const decls = new Map<string, string>();
  const dir = path.posix.dirname(cssFile);
  for (const r of rules) {
    if (r.context.some((c) => c.startsWith("@media"))) continue;
    if (!splitSelectorList(r.selector).includes(target)) continue;
    for (const [prop, val] of r.entries) {
      if (prop === "composes") {
        const match = /^(.+?)(?:\s+from\s+["']([^"']+)["'])?$/.exec(val.trim());
        if (!match?.[1]) continue;
        const targetFile = match[2]
          ? path.posix.normalize(path.posix.join(dir, match[2]))
          : cssFile;
        for (const name of match[1].trim().split(/\s+/)) {
          if (!name) continue;
          for (const [k, v] of baseClassDecls(rulesByFile, targetFile, name, seen)) {
            if (!decls.has(k)) decls.set(k, v);
          }
        }
        continue;
      }
      decls.set(prop, val);
    }
  }
  return decls;
}

export function findSpinnerCenteringContractOffenders(
  sourceByFile: ReadonlyMap<string, string>,
  rulesByFile: ReadonlyMap<string, readonly Rule[]>,
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sourceByFile) {
    if (file.startsWith("src/components/design/")) continue;
    if (!code) continue;
    const { program } = parseTsModule(file, code);
    const cssImports = collectCssModuleImports(file, program);
    if (cssImports.size === 0) continue;

    walk(program, (node) => {
      if (
        node.type === "JSXOpeningElement" &&
        isNode(node.name) &&
        node.name.type === "JSXIdentifier" &&
        typeof node.name.name === "string"
      ) {
        const tag = node.name.name;
        if (!LOADING_CONTAINER_TAGS.has(tag)) return;
        const attrs = jsxAttributes(node);
        const refs = collectAttrClassRefs(attrs.get("class"), cssImports);
        for (const ref of refs) {
          const decls = baseClassDecls(rulesByFile, ref.file, ref.className);
          const justify = decls.get("justify-content");
          if (justify !== undefined && justify !== "center") {
            offenders.push(
              `${file}:${lineAt(code, node.start)} <${tag}> class ${ref.className} overrides justify-content: ${justify}`,
            );
          }
          const align = decls.get("align-items");
          if (align !== undefined && align !== "center") {
            offenders.push(
              `${file}:${lineAt(code, node.start)} <${tag}> class ${ref.className} overrides align-items: ${align}`,
            );
          }
          if (tag === "LoadingPane" && decls.get("position") === "absolute") {
            const minH = decls.get("min-height");
            if (minH !== "0" && minH !== "0px") {
              offenders.push(
                `${file}:${lineAt(code, node.start)} <LoadingPane> absolute class ${ref.className} missing min-height: 0`,
              );
            }
          }
        }
        return;
      }

      if (
        node.type === "JSXElement" &&
        isNode(node.openingElement) &&
        isNode(node.openingElement.name) &&
        node.openingElement.name.type === "JSXIdentifier" &&
        (node.openingElement.name.name === "span" || node.openingElement.name.name === "div")
      ) {
        const children = (Array.isArray(node.children) ? node.children : []).filter((child) => {
          if (!isNode(child)) return false;
          if (child.type === "JSXText" && typeof child.value === "string") {
            return child.value.trim().length > 0;
          }
          return true;
        });
        if (children.length !== 1) return;
        const only = children[0];
        if (
          !isNode(only) ||
          only.type !== "JSXElement" ||
          !isNode(only.openingElement) ||
          !isNode(only.openingElement.name) ||
          only.openingElement.name.type !== "JSXIdentifier" ||
          typeof only.openingElement.name.name !== "string" ||
          !SPINNER_COMPONENT_TAGS.has(only.openingElement.name.name)
        ) {
          return;
        }
        const wrapperTag = node.openingElement.name.name;
        const spinnerTag = only.openingElement.name.name;
        const attrs = jsxAttributes(node.openingElement);
        const refs = collectAttrClassRefs(attrs.get("class"), cssImports);
        if (refs.length === 0) return;
        const merged = new Map<string, string>();
        for (const ref of refs) {
          for (const [k, v] of baseClassDecls(rulesByFile, ref.file, ref.className)) {
            merged.set(k, v);
          }
        }
        const display = merged.get("display");
        const aligned =
          merged.get("align-items") === "center" || merged.get("place-items") === "center";
        if (!display || !SPINNER_WRAPPER_DISPLAYS.has(display) || !aligned) {
          offenders.push(
            `${file}:${lineAt(code, node.start)} <${wrapperTag}> wrapping <${spinnerTag}> must use flex/grid centering (display=${display ?? "missing"}, align-items=${merged.get("align-items") ?? "missing"})`,
          );
        }
      }
    });
  }
  return offenders;
}
