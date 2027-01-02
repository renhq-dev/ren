import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  postcss,
  createSelectorParser,
  type PostCssAtRule,
  type PostCssNode,
  type SelectorNode,
  type SelectorPartNode,
} from "../../../scripts/lib/postcss.mjs";
import { isNode, jsxAttributes, parseTsModule, walk, type AstNode } from "../../test/ast";

export type { SelectorNode, SelectorPartNode };

export interface Rule {
  file: string;
  line: number;
  selector: string;
  context: readonly string[];
  entries: readonly (readonly [property: string, value: string])[];
  decls: Map<string, string>;
}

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
      context.push(formatAtRule(current));
    } else if (current.type === "rule") {
      context.push(normalizeSpace(current.selector));
    }
    current = current.parent;
  }
  return context.reverse();
}

function collectDirectDecls(node: PostCssNode): [string, string][] {
  const entries: [string, string][] = [];
  for (const child of node.nodes ?? []) {
    if (child.type !== "decl") continue;
    const property = child.prop.trim().toLowerCase();
    const value = normalizeSpace(child.value);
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
    const selector = node.type === "rule" ? normalizeSpace(node.selector) : formatAtRule(node);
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

function walkSelectorPart(part: SelectorPartNode, visit: (node: SelectorPartNode) => void): void {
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

const STATEFUL_PSEUDOS = new Set([
  ":hover",
  ":focus",
  ":focus-visible",
  ":focus-within",
  ":active",
  ":checked",
  ":has",
]);

export function isFeaturelessCompound(parts: readonly SelectorPartNode[]): boolean {
  for (const part of parts) {
    if (
      part.type === "class" ||
      part.type === "id" ||
      part.type === "tag" ||
      part.type === "attribute"
    ) {
      return false;
    }
    const pseudo = part.type === "pseudo" ? part.value?.toLowerCase() : undefined;
    if (pseudo === ":is" || pseudo === ":where" || pseudo === ":global") {
      const inner = part.nodes ?? [];
      if (inner.length > 0 && inner.every((s) => !isFeaturelessCompound(subjectCompound(s)))) {
        return false;
      }
    }
  }
  return true;
}

export function hasStatefulFeature(parts: readonly SelectorPartNode[]): boolean {
  for (const part of parts) {
    if (part.type === "attribute") return true;
    if (part.type === "pseudo") {
      if (STATEFUL_PSEUDOS.has(part.value?.toLowerCase() ?? "")) return true;
      for (const inner of part.nodes ?? []) {
        if (selectorCompounds(inner).some(hasStatefulFeature)) return true;
      }
    }
  }
  return false;
}

function countNestingParts(selectorNode: SelectorNode): number {
  let count = 0;
  walkSelector(selectorNode, (part) => {
    if (part.type === "nesting") count++;
  });
  return count;
}

function splitParentLastCompound(parent: SelectorNode): { prefix: string; subject: string } {
  let lastCombinator = -1;
  for (let i = 0; i < parent.nodes.length; i++) {
    if (parent.nodes[i]?.type === "combinator") lastCombinator = i;
  }
  if (lastCombinator === -1) {
    return { prefix: "", subject: normalizeSpace(parent.toString()) };
  }
  const prefix = parent.nodes
    .slice(0, lastCombinator + 1)
    .map((part) => part.toString())
    .join("");
  const subject = normalizeSpace(
    parent.nodes
      .slice(lastCombinator + 1)
      .map((part) => part.toString())
      .join(""),
  );
  return { prefix, subject };
}

function serializeWithNesting(node: SelectorNode, parentReplacement: string): string {
  return node.nodes
    .map((part) => {
      if (part.type === "nesting") return parentReplacement;
      if (part.type === "pseudo" && part.nodes && part.nodes.length > 0) {
        const inner = part.nodes
          .map((sel) => serializeWithNesting(sel, parentReplacement))
          .join(", ");
        return `${part.value ?? ""}(${inner})`;
      }
      return part.toString();
    })
    .join("");
}

function formatNestingParent(parentSelectors: readonly SelectorNode[]): string {
  const joined = parentSelectors.map((sel) => normalizeSpace(sel.toString())).join(", ");
  const single = parentSelectors.length === 1 ? parentSelectors[0] : undefined;
  if (
    single &&
    selectorCompounds(single).length === 1 &&
    !single.nodes.some((part) => part.type === "tag")
  ) {
    return joined;
  }
  return `:is(${joined})`;
}

function expandNestedChild(
  parents: readonly SelectorNode[],
  child: SelectorNode,
): readonly SelectorNode[] {
  const nestingCount = countNestingParts(child);
  if (nestingCount === 0) {
    const childText = normalizeSpace(child.toString());
    return parents.flatMap((parent) =>
      parseSelectors(`${normalizeSpace(parent.toString())} ${childText}`),
    );
  }
  const firstNonComment = child.nodes.findIndex((part) => part.type !== "comment");
  if (
    nestingCount === 1 &&
    firstNonComment >= 0 &&
    child.nodes[firstNonComment]?.type === "nesting"
  ) {
    const tail = child.nodes
      .slice(firstNonComment + 1)
      .map((part) => part.toString())
      .join("");
    return parents.flatMap((parent) =>
      parseSelectors(normalizeSpace(`${normalizeSpace(parent.toString())}${tail}`)),
    );
  }
  const firstCombinator = child.nodes.findIndex((part) => part.type === "combinator");
  const firstCompoundNesting =
    nestingCount === 1
      ? child.nodes.findIndex(
          (part, idx) =>
            part.type === "nesting" && (firstCombinator === -1 || idx < firstCombinator),
        )
      : -1;
  if (firstCompoundNesting >= 0) {
    const before = child.nodes
      .slice(0, firstCompoundNesting)
      .map((part) => part.toString())
      .join("");
    const after = child.nodes
      .slice(firstCompoundNesting + 1)
      .map((part) => part.toString())
      .join("");
    return parents.flatMap((parent) => {
      const { prefix, subject } = splitParentLastCompound(parent);
      return parseSelectors(normalizeSpace(`${prefix}${before}:is(${subject})${after}`));
    });
  }
  return parseSelectors(serializeWithNesting(child, formatNestingParent(parents)));
}

export function resolveRuleSelectors(rule: Rule): readonly SelectorNode[] {
  if (rule.context.some((entry) => entry.startsWith("@keyframes"))) return [];
  const chain = rule.context.filter((entry) => !entry.startsWith("@"));
  if (!rule.selector.startsWith("@")) chain.push(rule.selector);
  if (chain.length === 0) return [];
  const [first, ...rest] = chain;
  if (!first) return [];
  let current = parseSelectors(first);
  for (const nextRaw of rest) {
    if (current.length === 0) return [];
    const expanded: SelectorNode[] = [];
    for (const child of parseSelectors(nextRaw)) {
      expanded.push(...expandNestedChild(current, child));
    }
    current = expanded;
  }
  return current;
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
      chunks.push(node.selector);
    } else if (node.type === "atrule") {
      chunks.push(formatAtRule(node));
    } else if (node.type === "decl") {
      chunks.push(`${node.prop}: ${node.value}`);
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
