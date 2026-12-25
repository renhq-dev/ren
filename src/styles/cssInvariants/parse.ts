import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseSync } from "vite";
import { isNode, walk, type AstNode } from "../../test/ast";

export interface Rule {
  file: string;
  line: number;
  selector: string;
  context: readonly string[];
  entries: readonly (readonly [property: string, value: string])[];
  decls: Map<string, string>;
}

interface PostCssPosition {
  line?: number;
}

interface PostCssNode {
  type: string;
  parent?: PostCssNode;
  source?: { start?: PostCssPosition };
  nodes?: readonly PostCssNode[];
}

interface PostCssRule extends PostCssNode {
  type: "rule";
  selector: string;
}

interface PostCssAtRule extends PostCssNode {
  type: "atrule";
  name: string;
  params: string;
}

interface PostCssDecl extends PostCssNode {
  type: "decl";
  prop: string;
  value: string;
}

interface PostCssRoot extends PostCssNode {
  walk(callback: (node: PostCssNode) => void): void;
}

interface PostCssApi {
  parse(css: string, opts?: { from?: string }): PostCssRoot;
}

export interface SelectorPartNode {
  type: string;
  value?: string;
  attribute?: string;
  nodes?: readonly SelectorNode[];
  toString(): string;
}

export interface SelectorNode {
  type: "selector";
  nodes: readonly SelectorPartNode[];
  toString(): string;
}

interface SelectorRootNode {
  nodes: readonly SelectorNode[];
}

type SelectorParserFactory = () => {
  astSync(selector: string): SelectorRootNode;
};

const stylelintRequire = createRequire(import.meta.resolve("stylelint/package.json"));
const postcss = stylelintRequire("postcss") as PostCssApi;
const createSelectorParser = stylelintRequire("postcss-selector-parser") as SelectorParserFactory;
const selectorParser = createSelectorParser();

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SRC = path.join(ROOT, "src");
export const TOKENS = "src/styles/tokens.css";
export const MATERIAL = "src/styles/material.module.css";
export const REDUCED_TRANSPARENCY = "@media (prefers-reduced-transparency: reduce)";
export const HIGH_CONTRAST = "@media (prefers-contrast: more)";

const normalizeSpace = (text: string) => text.trim().replace(/\s+/g, " ");

function formatAtRule(node: PostCssAtRule): string {
  const params = normalizeSpace(node.params);
  return params ? `@${node.name} ${params}` : `@${node.name}`;
}

function ancestorContexts(node: PostCssNode): string[] {
  const context: string[] = [];
  let current = node.parent;
  while (current && current.type !== "root") {
    if (current.type === "atrule") {
      context.push(formatAtRule(current as PostCssAtRule));
    } else if (current.type === "rule") {
      context.push(normalizeSpace((current as PostCssRule).selector));
    }
    current = current.parent;
  }
  return context.reverse();
}

function collectDirectDecls(node: PostCssNode): [string, string][] {
  const entries: [string, string][] = [];
  for (const child of node.nodes ?? []) {
    if (child.type !== "decl") continue;
    const declNode = child as PostCssDecl;
    const property = declNode.prop.trim().toLowerCase();
    const value = normalizeSpace(declNode.value);
    if (property) entries.push([property, value]);
  }
  return entries;
}

export function parseRules(file: string, css: string): Rule[] {
  const root = postcss.parse(css, { from: file });
  const rules: Rule[] = [];
  root.walk((node) => {
    if (node.type !== "rule" && node.type !== "atrule") return;
    const entries = collectDirectDecls(node);
    if (entries.length === 0) return;
    const selector =
      node.type === "rule"
        ? normalizeSpace((node as PostCssRule).selector)
        : formatAtRule(node as PostCssAtRule);
    rules.push({
      file,
      line: node.source?.start?.line ?? 1,
      selector,
      context: ancestorContexts(node),
      entries,
      decls: new Map(entries),
    });
  });
  return rules;
}

export const label = (r: Rule) => `${r.file}:${r.line} ${r.selector}`;
export const ruleKey = (r: Rule) => `${r.file} ${r.selector}`;

export function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      if (ch === "\\" && i + 1 < value.length) {
        current += ch + value[i + 1];
        i++;
        continue;
      }
      if (ch === quote) quote = "";
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function splitTopLevelTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s/]/.test(ch)) {
      if (current) tokens.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

export function parseSelectors(selector: string): readonly SelectorNode[] {
  const trimmed = selector.trim();
  if (!trimmed || trimmed.startsWith("@")) return [];
  return selectorParser.astSync(trimmed).nodes;
}

export function splitSelectorList(selector: string): string[] {
  return parseSelectors(selector)
    .map((node) => normalizeSpace(node.toString()))
    .filter(Boolean);
}

export function selectorCompounds(selectorNode: SelectorNode): SelectorPartNode[][] {
  const compounds: SelectorPartNode[][] = [];
  let current: SelectorPartNode[] = [];
  for (const part of selectorNode.nodes) {
    if (part.type === "combinator") {
      if (current.length > 0) {
        compounds.push(current);
        current = [];
      }
    } else {
      current.push(part);
    }
  }
  if (current.length > 0) compounds.push(current);
  return compounds;
}

export function subjectCompound(selectorNode: SelectorNode): SelectorPartNode[] {
  return selectorCompounds(selectorNode).at(-1) ?? [];
}

export function subjectClasses(selectorNode: SelectorNode): string[] {
  return subjectCompound(selectorNode).flatMap((part) =>
    part.type === "class" && typeof part.value === "string" ? [`.${part.value}`] : [],
  );
}

export function hasPseudoElement(parts: readonly SelectorPartNode[]): boolean {
  return parts.some(
    (part) =>
      part.type === "pseudo" && typeof part.value === "string" && part.value.startsWith("::"),
  );
}

export function parseSelectorTarget(selectorNode: SelectorNode): {
  target: string;
  host: string | null;
} {
  const subject = subjectCompound(selectorNode);
  const last = subject.at(-1);
  const pseudo =
    last?.type === "pseudo" && typeof last.value === "string" && last.value.startsWith("::")
      ? last.value
      : "";
  const primaryNode = subject.find(
    (part): part is SelectorPartNode & { value: string } =>
      (part.type === "class" || part.type === "tag" || part.type === "id") &&
      typeof part.value === "string",
  );
  const primary =
    primaryNode?.type === "class"
      ? `.${primaryNode.value}`
      : primaryNode?.type === "id"
        ? `#${primaryNode.value}`
        : (primaryNode?.value ?? "");
  return { target: `${primary}${pseudo}`, host: pseudo ? primary : null };
}

export function walkSelectorPart(
  part: SelectorPartNode,
  visit: (node: SelectorPartNode) => void,
): void {
  visit(part);
  for (const innerSelector of part.nodes ?? []) {
    for (const innerPart of innerSelector.nodes) {
      walkSelectorPart(innerPart, visit);
    }
  }
}

export function walkSelector(
  selectorNode: SelectorNode,
  visit: (node: SelectorPartNode) => void,
): void {
  for (const part of selectorNode.nodes) walkSelectorPart(part, visit);
}

export function hasSelectorAttribute(
  selectorNode: SelectorNode,
  attribute: string,
  value?: string,
): boolean {
  let matched = false;
  walkSelector(selectorNode, (part) => {
    if (matched || part.type !== "attribute" || part.attribute !== attribute) return;
    if (value === undefined || part.value === value) matched = true;
  });
  return matched;
}

function listSrcFiles(ext: RegExp): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => ext.test(f))
    .map((f) => `src/${f}`)
    .slice()
    .sort((a, b) => a.localeCompare(b));
}

export const CSS_FILES = listSrcFiles(/\.css$/);
export const CSS_SOURCES: Readonly<Record<string, string>> = Object.fromEntries(
  CSS_FILES.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
);
export const RULES: readonly Rule[] = CSS_FILES.flatMap((file) =>
  parseRules(file, CSS_SOURCES[file] ?? ""),
);
export const NON_TEST_SOURCES: Readonly<Record<string, string>> = Object.fromEntries(
  listSrcFiles(/\.(?:ts|tsx)$/)
    .filter(
      (file) =>
        !/\.test\.tsx?$/.test(file) &&
        !file.startsWith("src/styles/cssInvariants/") &&
        !file.startsWith("src/test/"),
    )
    .map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
);

export const decl = (file: string, selector: string, property: string) =>
  RULES.filter((r) => r.file === file && r.selector === selector)
    .map((r) => r.decls.get(property))
    .filter((value) => value !== undefined)
    .at(-1);

export function collectMaterialDecls(
  rules: readonly Rule[],
  matcher: (selectorPart: string) => boolean,
): Map<string, string> | null {
  const matched = rules.filter(
    (r) => r.file === MATERIAL && splitSelectorList(r.selector).some(matcher),
  );
  if (matched.length === 0) return null;
  const decls = new Map<string, string>();
  for (const r of matched) {
    for (const [prop, val] of r.entries) decls.set(prop, val);
  }
  return decls;
}

export function stripCssComments(file: string, css: string): string {
  const root = postcss.parse(css, { from: file });
  const chunks: string[] = [];
  root.walk((node) => {
    if (node.type === "rule") {
      chunks.push((node as PostCssRule).selector);
    } else if (node.type === "atrule") {
      chunks.push(formatAtRule(node as PostCssAtRule));
    } else if (node.type === "decl") {
      const declNode = node as PostCssDecl;
      chunks.push(`${declNode.prop}: ${declNode.value}`);
    }
  });
  return chunks.join("\n");
}

function isAnyHoverMedia(context: string): boolean {
  if (!context.startsWith("@media ")) return false;
  const branches = splitTopLevel(context.slice("@media ".length));
  return branches.length > 0 && branches.every((branch) => /\(any-hover:\s*hover\)/.test(branch));
}

export function findUngatedHoverOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    const hasHover = parseSelectors(r.selector).some((sel) => {
      let matched = false;
      walkSelector(sel, (part) => {
        if (!matched && part.type === "pseudo" && part.value?.toLowerCase() === ":hover") {
          matched = true;
        }
      });
      return matched;
    });
    if (!hasHover) continue;
    if (!r.context.some(isAnyHoverMedia)) {
      offenders.push(label(r));
    }
  }
  return offenders;
}

function jsxAttributes(node: AstNode): Map<string, AstNode> {
  const map = new Map<string, AstNode>();
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (const attr of attrs) {
    if (!isNode(attr) || attr.type !== "JSXAttribute") continue;
    const nameNode = attr.name;
    if (
      isNode(nameNode) &&
      nameNode.type === "JSXIdentifier" &&
      typeof nameNode.name === "string"
    ) {
      map.set(nameNode.name, attr);
    }
  }
  return map;
}

export function parseTsModule(file: string, code: string) {
  const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
  if (result.errors.length > 0) throw new Error(`${file} does not parse`);
  return { program: result.program as unknown as AstNode, module: result.module };
}

export function collectCssModuleDefaultImports(
  file: string,
  code: string,
): { program: AstNode; modules: Map<string, string> } {
  const { program, module } = parseTsModule(file, code);
  const modules = new Map<string, string>();
  for (const imp of module.staticImports) {
    const spec = imp.moduleRequest.value;
    if (!spec.startsWith(".") || !spec.endsWith(".module.css")) continue;
    for (const entry of imp.entries) {
      if (entry.isType || entry.importName.kind !== "Default") continue;
      modules.set(
        entry.localName.value,
        path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)),
      );
    }
  }
  return { program, modules };
}

export function collectJsxOpeningElements(
  program: AstNode,
  tagNames: ReadonlySet<string>,
): Array<{ tag: string; node: AstNode; attrs: Map<string, AstNode> }> {
  const found: Array<{ tag: string; node: AstNode; attrs: Map<string, AstNode> }> = [];
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || typeof node.name.name !== "string") return;
    if (!tagNames.has(node.name.name)) return;
    found.push({ tag: node.name.name, node, attrs: jsxAttributes(node) });
  });
  return found;
}

export function collectJsxTagNames(file: string, code: string): Set<string> {
  const tags = new Set<string>();
  const { program } = parseTsModule(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type === "JSXIdentifier" && typeof node.name.name === "string") {
      tags.add(node.name.name);
    }
  });
  return tags;
}

export function readExportedNumberConstant(
  file: string,
  name: string,
  sources: Readonly<Record<string, string>> = NON_TEST_SOURCES,
): number {
  const code = sources[file];
  if (!code) throw new Error(`Missing source file ${file} for constant ${name}`);
  const { program } = parseTsModule(file, code);
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    if (!isNode(stmt) || stmt.type !== "ExportNamedDeclaration" || !isNode(stmt.declaration)) {
      continue;
    }
    if (stmt.declaration.type !== "VariableDeclaration") continue;
    const decls = Array.isArray(stmt.declaration.declarations) ? stmt.declaration.declarations : [];
    for (const declNode of decls) {
      if (!isNode(declNode) || !isNode(declNode.id) || !isNode(declNode.init)) continue;
      if (declNode.id.type !== "Identifier" || declNode.id.name !== name) continue;
      if (declNode.init.type === "Literal" && typeof declNode.init.value === "number") {
        return declNode.init.value;
      }
      if (
        declNode.init.type === "UnaryExpression" &&
        declNode.init.operator === "-" &&
        isNode(declNode.init.argument) &&
        declNode.init.argument.type === "Literal" &&
        typeof declNode.init.argument.value === "number"
      ) {
        return -declNode.init.argument.value;
      }
    }
  }
  throw new Error(`Expected exported numeric constant ${name} in ${file}`);
}

interface ModuleBindingContext {
  file: string;
  source: string;
  program: AstNode;
  cssModules: Map<string, string>;
  constBindings: Map<string, AstNode | null>;
  exports: Map<string, AstNode>;
  imports: Map<string, { file: string; name: string }>;
}

function resolveRelativeSourcePath(
  fromFile: string,
  spec: string,
  sources: Readonly<Record<string, string>>,
): string | null {
  if (!spec.startsWith(".")) return null;
  const clean = spec.split("?")[0] ?? "";
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), clean));
  for (const candidate of [
    `${base}.tsx`,
    `${base}.ts`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    base,
  ]) {
    if (Object.hasOwn(sources, candidate)) return candidate;
  }
  return null;
}

function unwrapTsExpr(node: AstNode): AstNode {
  let current = node;
  while (
    (current.type === "ParenthesizedExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSTypeAssertion") &&
    isNode(current.expression)
  ) {
    current = current.expression;
  }
  return current;
}

function staticPropertyKey(node: AstNode, computed: boolean): string | null {
  if (!computed && node.type === "Identifier" && typeof node.name === "string") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

function buildModuleBindingContext(
  file: string,
  sources: Readonly<Record<string, string>>,
  cache: Map<string, ModuleBindingContext>,
): ModuleBindingContext | null {
  const cached = cache.get(file);
  if (cached) return cached;
  const source = sources[file];
  if (typeof source !== "string") return null;
  const { program, module } = parseTsModule(file, source);
  const cssModules = new Map<string, string>();
  const imports = new Map<string, { file: string; name: string }>();

  for (const imp of module.staticImports) {
    const spec = imp.moduleRequest.value;
    if (!spec.startsWith(".")) continue;
    if (spec.endsWith(".module.css")) {
      for (const entry of imp.entries) {
        if (entry.isType || entry.importName.kind !== "Default") continue;
        cssModules.set(
          entry.localName.value,
          path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)),
        );
      }
      continue;
    }
    const target = resolveRelativeSourcePath(file, spec, sources);
    if (!target) continue;
    for (const entry of imp.entries) {
      if (entry.isType) continue;
      if (entry.importName.kind === "Default") {
        imports.set(entry.localName.value, { file: target, name: "default" });
      } else if (entry.importName.kind === "Name" && typeof entry.importName.name === "string") {
        imports.set(entry.localName.value, { file: target, name: entry.importName.name });
      }
    }
  }

  const constBindings = new Map<string, AstNode | null>();
  const registerConst = (name: string, init: AstNode | null) => {
    constBindings.set(name, constBindings.has(name) ? null : init);
  };
  walk(program, (node) => {
    if (node.type !== "VariableDeclaration") return;
    const isConst = node.kind === "const";
    const decls = Array.isArray(node.declarations) ? node.declarations : [];
    for (const declNode of decls) {
      if (!isNode(declNode) || !isNode(declNode.id) || declNode.id.type !== "Identifier") continue;
      if (typeof declNode.id.name !== "string") continue;
      registerConst(declNode.id.name, isConst && isNode(declNode.init) ? declNode.init : null);
    }
  });

  const exports = new Map<string, AstNode>();
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    if (!isNode(stmt)) continue;
    if (stmt.type === "ExportNamedDeclaration") {
      if (isNode(stmt.declaration) && stmt.declaration.type === "VariableDeclaration") {
        const isConst = stmt.declaration.kind === "const";
        const decls = Array.isArray(stmt.declaration.declarations)
          ? stmt.declaration.declarations
          : [];
        for (const declNode of decls) {
          if (
            isConst &&
            isNode(declNode) &&
            isNode(declNode.id) &&
            declNode.id.type === "Identifier" &&
            typeof declNode.id.name === "string" &&
            isNode(declNode.init)
          ) {
            exports.set(declNode.id.name, declNode.init);
          }
        }
      } else if (Array.isArray(stmt.specifiers)) {
        for (const spec of stmt.specifiers) {
          if (
            !isNode(spec) ||
            !isNode(spec.local) ||
            !isNode(spec.exported) ||
            spec.local.type !== "Identifier" ||
            spec.exported.type !== "Identifier"
          ) {
            continue;
          }
          const localName = typeof spec.local.name === "string" ? spec.local.name : null;
          const exportedName = typeof spec.exported.name === "string" ? spec.exported.name : null;
          if (!localName || !exportedName) continue;
          const target = constBindings.get(localName);
          if (target) exports.set(exportedName, target);
        }
      }
    } else if (stmt.type === "ExportDefaultDeclaration" && isNode(stmt.declaration)) {
      exports.set("default", stmt.declaration);
    }
  }

  const ctx: ModuleBindingContext = {
    file,
    source,
    program,
    cssModules,
    constBindings,
    exports,
    imports,
  };
  cache.set(file, ctx);
  return ctx;
}

function resolveIdentifierTarget(
  ctx: ModuleBindingContext,
  name: string,
  sources: Readonly<Record<string, string>>,
  cache: Map<string, ModuleBindingContext>,
  seen: ReadonlySet<string>,
): { ctx: ModuleBindingContext; node: AstNode; key: string } | null {
  const key = `${ctx.file}#${name}`;
  if (seen.has(key)) return null;
  if (ctx.constBindings.has(name)) {
    const local = ctx.constBindings.get(name);
    return local ? { ctx, node: local, key } : null;
  }
  const imported = ctx.imports.get(name);
  if (!imported) return null;
  const targetCtx = buildModuleBindingContext(imported.file, sources, cache);
  if (!targetCtx) return null;
  const exported = targetCtx.exports.get(imported.name);
  if (!exported) return null;
  const targetKey = `${targetCtx.file}#${imported.name}`;
  if (seen.has(targetKey)) return null;
  return { ctx: targetCtx, node: exported, key: targetKey };
}

function resolveObjectExpression(
  ctx: ModuleBindingContext,
  node: AstNode,
  sources: Readonly<Record<string, string>>,
  cache: Map<string, ModuleBindingContext>,
  seen: ReadonlySet<string>,
): { ctx: ModuleBindingContext; node: AstNode; seen: Set<string> } | null {
  const expr = unwrapTsExpr(node);
  if (expr.type === "ObjectExpression") {
    return { ctx, node: expr, seen: new Set(seen) };
  }
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    const resolved = resolveIdentifierTarget(ctx, expr.name, sources, cache, seen);
    if (!resolved) return null;
    const nextSeen = new Set(seen);
    nextSeen.add(resolved.key);
    return resolveObjectExpression(resolved.ctx, resolved.node, sources, cache, nextSeen);
  }
  return null;
}

function collectObjectMapEntries(
  ctx: ModuleBindingContext,
  objNode: AstNode,
  sources: Readonly<Record<string, string>>,
  cache: Map<string, ModuleBindingContext>,
  seen: ReadonlySet<string>,
): {
  entries: Map<string, { ctx: ModuleBindingContext; node: AstNode; seen: Set<string> }>;
  complete: boolean;
} {
  const entries = new Map<
    string,
    { ctx: ModuleBindingContext; node: AstNode; seen: Set<string> }
  >();
  const props = Array.isArray(objNode.properties) ? objNode.properties : [];
  let complete = props.length > 0;
  for (const prop of props) {
    if (!isNode(prop)) {
      complete = false;
      continue;
    }
    if (prop.type === "SpreadElement" && isNode(prop.argument)) {
      const spreadObj = resolveObjectExpression(ctx, prop.argument, sources, cache, seen);
      if (!spreadObj) {
        complete = false;
        continue;
      }
      const sub = collectObjectMapEntries(
        spreadObj.ctx,
        spreadObj.node,
        sources,
        cache,
        spreadObj.seen,
      );
      if (!sub.complete) complete = false;
      for (const [k, v] of sub.entries) entries.set(k, v);
      continue;
    }
    if (
      (prop.type === "Property" || prop.type === "ObjectProperty") &&
      isNode(prop.key) &&
      isNode(prop.value)
    ) {
      const keyName = staticPropertyKey(prop.key, Boolean(prop.computed));
      if (!keyName) {
        complete = false;
        continue;
      }
      entries.set(keyName, { ctx, node: prop.value, seen: new Set(seen) });
      continue;
    }
    complete = false;
  }
  return { entries, complete };
}

function extractJoinArrayElements(node: AstNode): AstNode[] | null {
  if (
    node.type !== "CallExpression" ||
    !isNode(node.callee) ||
    node.callee.type !== "MemberExpression"
  ) {
    return null;
  }
  if (
    node.callee.computed ||
    !isNode(node.callee.property) ||
    node.callee.property.type !== "Identifier" ||
    node.callee.property.name !== "join" ||
    !isNode(node.callee.object)
  ) {
    return null;
  }
  let target = unwrapTsExpr(node.callee.object);
  if (
    target.type === "CallExpression" &&
    isNode(target.callee) &&
    target.callee.type === "MemberExpression" &&
    !target.callee.computed &&
    isNode(target.callee.property) &&
    target.callee.property.type === "Identifier" &&
    target.callee.property.name === "filter" &&
    isNode(target.callee.object)
  ) {
    target = unwrapTsExpr(target.callee.object);
  }
  if (target.type !== "ArrayExpression" || !Array.isArray(target.elements)) return null;
  const elements: AstNode[] = [];
  for (const el of target.elements) {
    if (!isNode(el) || el.type === "SpreadElement") return null;
    elements.push(el);
  }
  return elements;
}

export function resolveCssModuleClassRefs(
  file: string,
  rootExpr: AstNode,
  sources: Readonly<Record<string, string>>,
  cache: Map<string, ModuleBindingContext> = new Map(),
): { refs: Array<[moduleFile: string, cls: string]>; unresolved: string[] } {
  const rootCtx = buildModuleBindingContext(file, sources, cache);
  if (!rootCtx) return { refs: [], unresolved: [file] };
  const refs: Array<[string, string]> = [];
  const unresolved: string[] = [];

  const snippet = (ctx: ModuleBindingContext, node: AstNode) =>
    ctx.source.slice(node.start, node.end).trim().replace(/\s+/g, " ");

  const visit = (ctx: ModuleBindingContext, rawNode: AstNode, seen: ReadonlySet<string>) => {
    const node = unwrapTsExpr(rawNode);
    if (node.type === "Literal") {
      if (node.value === "" || node.value === null || node.value === false) return;
      if (typeof node.value === "string" && node.value.trim() === "") return;
      unresolved.push(snippet(ctx, node));
      return;
    }
    if (node.type === "TemplateLiteral") {
      const quasis = Array.isArray(node.quasis) ? node.quasis : [];
      for (const quasi of quasis) {
        if (!isNode(quasi)) continue;
        const cooked = (quasi.value as { cooked?: unknown } | undefined)?.cooked;
        if (typeof cooked === "string" && cooked.trim() !== "") {
          unresolved.push(snippet(ctx, node));
          return;
        }
      }
      const expressions = Array.isArray(node.expressions) ? node.expressions : [];
      for (const expr of expressions) {
        if (isNode(expr)) visit(ctx, expr, seen);
      }
      return;
    }
    if (node.type === "BinaryExpression" && node.operator === "+") {
      if (isNode(node.left)) visit(ctx, node.left, seen);
      if (isNode(node.right)) visit(ctx, node.right, seen);
      return;
    }
    if (node.type === "ConditionalExpression") {
      if (isNode(node.consequent)) visit(ctx, node.consequent, seen);
      if (isNode(node.alternate)) visit(ctx, node.alternate, seen);
      return;
    }
    if (node.type === "LogicalExpression") {
      if (node.operator === "&&") {
        if (isNode(node.right)) visit(ctx, node.right, seen);
        return;
      }
      if (node.operator === "||" || node.operator === "??") {
        if (isNode(node.left)) visit(ctx, node.left, seen);
        if (isNode(node.right)) visit(ctx, node.right, seen);
        return;
      }
    }
    const joinElements = extractJoinArrayElements(node);
    if (joinElements) {
      for (const el of joinElements) visit(ctx, el, seen);
      return;
    }
    if (node.type === "MemberExpression" && isNode(node.object) && isNode(node.property)) {
      const propKey = staticPropertyKey(node.property, Boolean(node.computed));
      if (node.object.type === "Identifier" && typeof node.object.name === "string") {
        const moduleFile = ctx.cssModules.get(node.object.name);
        if (moduleFile) {
          if (propKey) refs.push([moduleFile, propKey]);
          else unresolved.push(snippet(ctx, node));
          return;
        }
      }
      const resolvedObj = resolveObjectExpression(ctx, node.object, sources, cache, seen);
      if (resolvedObj) {
        const { entries, complete } = collectObjectMapEntries(
          resolvedObj.ctx,
          resolvedObj.node,
          sources,
          cache,
          resolvedObj.seen,
        );
        if (propKey) {
          const hit = entries.get(propKey);
          if (hit) {
            visit(hit.ctx, hit.node, hit.seen);
            return;
          }
          unresolved.push(snippet(ctx, node));
          return;
        }
        if (complete && entries.size > 0) {
          for (const entry of entries.values()) visit(entry.ctx, entry.node, entry.seen);
          return;
        }
      }
      unresolved.push(snippet(ctx, node));
      return;
    }
    if (node.type === "Identifier" && typeof node.name === "string") {
      if (node.name === "undefined") return;
      const resolved = resolveIdentifierTarget(ctx, node.name, sources, cache, seen);
      if (resolved) {
        const nextSeen = new Set(seen);
        nextSeen.add(resolved.key);
        visit(resolved.ctx, resolved.node, nextSeen);
        return;
      }
      unresolved.push(snippet(ctx, node));
      return;
    }
    unresolved.push(snippet(ctx, node));
  };

  visit(rootCtx, rootExpr, new Set());
  return { refs, unresolved };
}

export function resolveStaticStringValues(
  file: string,
  rootExpr: AstNode,
  sources: Readonly<Record<string, string>>,
  cache: Map<string, ModuleBindingContext> = new Map(),
): { values: string[]; unresolved: string[] } {
  const rootCtx = buildModuleBindingContext(file, sources, cache);
  if (!rootCtx) return { values: [], unresolved: [file] };
  const values: string[] = [];
  const unresolved: string[] = [];

  const snippet = (ctx: ModuleBindingContext, node: AstNode) =>
    ctx.source.slice(node.start, node.end).trim().replace(/\s+/g, " ");

  const visit = (ctx: ModuleBindingContext, rawNode: AstNode, seen: ReadonlySet<string>) => {
    const node = unwrapTsExpr(rawNode);
    if (node.type === "Literal") {
      if (typeof node.value === "string") values.push(node.value);
      else if (node.value !== null && node.value !== false) unresolved.push(snippet(ctx, node));
      return;
    }
    if (node.type === "TemplateLiteral") {
      const expressions = Array.isArray(node.expressions) ? node.expressions : [];
      const quasis = Array.isArray(node.quasis) ? node.quasis : [];
      if (expressions.length === 0 && quasis.length === 1 && isNode(quasis[0])) {
        const cooked = (quasis[0].value as { cooked?: unknown } | undefined)?.cooked;
        if (typeof cooked === "string") {
          values.push(cooked);
          return;
        }
      }
      unresolved.push(snippet(ctx, node));
      return;
    }
    if (node.type === "ConditionalExpression") {
      if (isNode(node.consequent)) visit(ctx, node.consequent, seen);
      if (isNode(node.alternate)) visit(ctx, node.alternate, seen);
      return;
    }
    if (node.type === "LogicalExpression") {
      if (node.operator === "&&") {
        if (isNode(node.right)) visit(ctx, node.right, seen);
        return;
      }
      if (node.operator === "||" || node.operator === "??") {
        if (isNode(node.left)) visit(ctx, node.left, seen);
        if (isNode(node.right)) visit(ctx, node.right, seen);
        return;
      }
    }
    if (node.type === "MemberExpression" && isNode(node.object) && isNode(node.property)) {
      const propKey = staticPropertyKey(node.property, Boolean(node.computed));
      const resolvedObj = resolveObjectExpression(ctx, node.object, sources, cache, seen);
      if (resolvedObj) {
        const { entries, complete } = collectObjectMapEntries(
          resolvedObj.ctx,
          resolvedObj.node,
          sources,
          cache,
          resolvedObj.seen,
        );
        if (propKey) {
          const hit = entries.get(propKey);
          if (hit) {
            visit(hit.ctx, hit.node, hit.seen);
            return;
          }
          unresolved.push(snippet(ctx, node));
          return;
        }
        if (complete && entries.size > 0) {
          for (const entry of entries.values()) visit(entry.ctx, entry.node, entry.seen);
          return;
        }
      }
      unresolved.push(snippet(ctx, node));
      return;
    }
    if (node.type === "Identifier" && typeof node.name === "string") {
      if (node.name === "undefined") return;
      const resolved = resolveIdentifierTarget(ctx, node.name, sources, cache, seen);
      if (resolved) {
        const nextSeen = new Set(seen);
        nextSeen.add(resolved.key);
        visit(resolved.ctx, resolved.node, nextSeen);
        return;
      }
      unresolved.push(snippet(ctx, node));
      return;
    }
    unresolved.push(snippet(ctx, node));
  };

  visit(rootCtx, rootExpr, new Set());
  return { values, unresolved };
}
