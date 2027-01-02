import {
  BLOCKED_CSS_PROPERTIES,
  cssNodesAreSafe,
  GROUPING_AT_RULES,
  KEYFRAMES_AT_RULES,
  SELECTOR_LIST_FUNCTIONS,
  VISUAL_ROOT_CLASS,
  WIDTH_MEDIA_FEATURES,
  type CssUrlKind,
} from "./visualCssPolicy";
import {
  cssIdentIs,
  isCssNodeType,
  parseComponents,
  serializeIdent,
  serializeNodes,
  significantNodes,
  tokenizeCss,
  trimCssWs,
  type CssNode,
} from "@ren/protocol/ren/visual-css-syntax";

function compoundEnd(nodes: readonly CssNode[], from: number): number {
  let i = from;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    if (node.t === "ws" || node.t === ",") break;
    if (node.t === "delim" && (node.v === ">" || node.v === "+" || node.v === "~")) break;
    i++;
  }
  return i;
}

function hostSelector(tail: CssNode[]): CssNode[] {
  let split = tail.length;
  for (let i = 0; i + 1 < tail.length; i++) {
    if (tail[i]?.t === ":" && tail[i + 1]?.t === ":") {
      split = i;
      break;
    }
  }
  const inner = tail.slice(0, split);
  const host: CssNode[] = inner.length
    ? [{ t: ":" }, { t: "func", v: "host", kids: inner }]
    : [{ t: ":" }, { t: "ident", v: "host" }];
  return [...host, ...tail.slice(split)];
}

function scopeSelector(nodes: readonly CssNode[]): CssNode[] {
  const out: CssNode[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    const prev = i > 0 ? nodes[i - 1] : undefined;
    const typePosition =
      prev === undefined ||
      prev.t === "ws" ||
      prev.t === "," ||
      (prev.t === "delim" && (prev.v === ">" || prev.v === "+" || prev.v === "~"));
    if (node.t === ":" && cssIdentIs(nodes[i + 1], "root") && prev?.t !== ":") {
      const end = compoundEnd(nodes, i + 2);
      out.push(...hostSelector(nodes.slice(i + 2, end)));
      i = end;
      continue;
    }
    if (typePosition && cssIdentIs(node, "html")) {
      const end = compoundEnd(nodes, i + 1);
      out.push(...hostSelector(nodes.slice(i + 1, end)));
      i = end;
      continue;
    }
    if (typePosition && cssIdentIs(node, "body")) {
      out.push({ t: "delim", v: "." }, { t: "ident", v: VISUAL_ROOT_CLASS });
      i++;
      continue;
    }
    if (node.t === "func" && SELECTOR_LIST_FUNCTIONS.has(node.v.toLowerCase()) && prev?.t === ":") {
      out.push({ t: "func", v: node.v, kids: scopeSelector(node.kids) });
      i++;
      continue;
    }
    out.push(node);
    i++;
  }
  return out;
}

function widthQuery(block: CssNode): boolean {
  if (block.t !== "block" || block.open !== "(") return false;
  let sawFeature = false;
  for (const node of block.kids) {
    if (node.t === "ident") {
      if (!WIDTH_MEDIA_FEATURES.has(node.v.toLowerCase())) return false;
      sawFeature = true;
    } else if (!isCssNodeType(node, "ws", ":", "num", "dim", "pct", "delim")) {
      return false;
    }
  }
  return sawFeature;
}

function containerPrelude(prelude: readonly CssNode[]): CssNode[] | null {
  const parts = significantNodes(prelude);
  let i = 0;
  if (cssIdentIs(parts[i], "only")) i++;
  if (cssIdentIs(parts[i], "screen") || cssIdentIs(parts[i], "all")) {
    if (!cssIdentIs(parts[i + 1], "and")) return null;
    i += 2;
  }
  const blocks: CssNode[] = [];
  for (;;) {
    const part = parts.at(i);
    if (!part || !widthQuery(part)) return null;
    blocks.push(part);
    i++;
    if (i === parts.length) break;
    if (!cssIdentIs(parts[i], "and")) return null;
    i++;
  }
  const out: CssNode[] = [{ t: "ws" }];
  blocks.forEach((block, index) => {
    if (index > 0) out.push({ t: "ws" }, { t: "ident", v: "and" }, { t: "ws" });
    out.push(block);
  });
  return out;
}

interface SheetContext {
  scope: boolean;
}

function declaration(nodes: CssNode[], kind: CssUrlKind): string | null {
  const parts = trimCssWs(nodes);
  const nameNode = parts.at(0);
  if (nameNode?.t !== "ident") return null;
  let i = 1;
  while (parts[i]?.t === "ws") i++;
  if (parts[i]?.t !== ":") return null;
  const name = nameNode.v;
  if (BLOCKED_CSS_PROPERTIES.has(name.toLowerCase())) return null;
  let value = trimCssWs(parts.slice(i + 1));
  let important = false;
  const sig = value.map((node, index) => ({ node, index })).filter(({ node }) => node.t !== "ws");
  const last = sig.at(-1);
  const bang = sig.at(-2);
  if (
    last &&
    bang &&
    cssIdentIs(last.node, "important") &&
    bang.node.t === "delim" &&
    bang.node.v === "!"
  ) {
    important = true;
    value = trimCssWs(value.slice(0, bang.index));
  }
  if (!name.startsWith("--") && value.length === 0) return null;
  if (!cssNodesAreSafe(value, kind)) return null;
  return `${serializeIdent(name)}:${serializeNodes(value)}${important ? "!important" : ""}`;
}

function atRuleEnd(nodes: readonly CssNode[], from: number): number {
  let i = from + 1;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    if (node.t === ";") return i + 1;
    if (node.t === "block" && node.open === "{") return i + 1;
    i++;
  }
  return i;
}

function sanitizeBlockContents(
  nodes: CssNode[],
  ctx: SheetContext,
  kind: CssUrlKind,
  nested: boolean,
): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    if (node.t === "ws" || node.t === ";") {
      i++;
      continue;
    }
    if (node.t === "at") {
      const end = atRuleEnd(nodes, i);
      if (nested) {
        const rule = groupingRule(nodes.slice(i, end), ctx, true);
        if (rule) out.push(rule);
      }
      i = end;
      continue;
    }
    const custom = node.t === "ident" && node.v.startsWith("--");
    let j = i;
    let blockAt = -1;
    while (j < nodes.length) {
      const current = nodes[j];
      if (!current || current.t === ";") break;
      if (!custom && current.t === "block" && current.open === "{") {
        blockAt = j;
        break;
      }
      j++;
    }
    if (blockAt >= 0) {
      const block = nodes[blockAt];
      if (nested && block) {
        const rule = styleRule(nodes.slice(i, blockAt), block, ctx);
        if (rule) out.push(rule);
      }
      i = blockAt + 1;
      continue;
    }
    const decl = declaration(nodes.slice(i, j), kind);
    if (decl) out.push(decl);
    i = j + 1;
  }
  return out;
}

function styleRule(prelude: CssNode[], block: CssNode, ctx: SheetContext): string | null {
  if (block.t !== "block") return null;
  const selector = trimCssWs(prelude);
  if (selector.length === 0 || !cssNodesAreSafe(selector, "fragment", true)) return null;
  if (selector.some((node) => isCssNodeType(node, "url", "str", "at", "{", "}", ";"))) return null;
  const scoped = ctx.scope ? scopeSelector(selector) : selector;
  const body = sanitizeBlockContents(block.kids, ctx, "image", true);
  return `${serializeNodes(scoped)}{${body.join(";")}}`;
}

function keyframesBody(nodes: CssNode[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    if (node.t === "ws" || node.t === ";") {
      i++;
      continue;
    }
    let j = i;
    while (j < nodes.length) {
      const cur = nodes[j];
      if (cur?.t === "block" && cur.open === "{") break;
      j++;
    }
    if (j >= nodes.length) break;
    const selector = trimCssWs(nodes.slice(i, j));
    const block = nodes[j];
    if (
      selector.length > 0 &&
      block?.t === "block" &&
      selector.every((part) => isCssNodeType(part, "ident", "pct", "ws", ","))
    ) {
      const body = sanitizeBlockContents(block.kids, { scope: false }, "image", false);
      out.push(`${serializeNodes(selector)}{${body.join(";")}}`);
    }
    i = j + 1;
  }
  return out;
}

function countDeclarations(nodes: readonly CssNode[]): number {
  let count = 0;
  let pending = false;
  for (const node of nodes) {
    if (node.t === ";") {
      if (pending) count++;
      pending = false;
    } else if (node.t !== "ws") {
      pending = true;
    }
  }
  return pending ? count + 1 : count;
}

function groupingRule(nodes: CssNode[], ctx: SheetContext, nested: boolean): string | null {
  const head = nodes.at(0);
  if (head?.t !== "at") return null;
  const name = head.v.toLowerCase();
  const last = nodes.at(-1);
  const block = last?.t === "block" && last.open === "{" ? last : null;
  const prelude = trimCssWs(nodes.slice(1, block ? -1 : nodes.at(-1)?.t === ";" ? -1 : undefined));
  if (!cssNodesAreSafe(prelude, "fragment")) return null;
  if (prelude.some((node) => isCssNodeType(node, "url", "str", "{", "}", ";"))) return null;

  if (name === "layer" && !block) {
    return prelude.length ? `@layer ${serializeNodes(prelude)};` : null;
  }
  if (!block) return null;

  if (GROUPING_AT_RULES.has(name)) {
    let atName = name;
    let atPrelude: CssNode[] = prelude.length ? [{ t: "ws" }, ...prelude] : [];
    if (name === "media" && ctx.scope) {
      const container = containerPrelude(prelude);
      if (container) {
        atName = "container";
        atPrelude = container;
      }
    }
    const inner = nested
      ? sanitizeBlockContents(block.kids, ctx, "image", true).join(";")
      : sanitizeRules(block.kids, ctx).join("");
    return `@${atName}${serializeNodes(atPrelude)}{${inner}}`;
  }
  if (nested) return null;
  if (KEYFRAMES_AT_RULES.has(name)) {
    const ident = significantNodes(prelude);
    if (ident.length !== 1 || !isCssNodeType(ident[0], "ident", "str")) return null;
    return `@${name} ${serializeNodes(ident)}{${keyframesBody(block.kids).join("")}}`;
  }
  if (name === "font-face") {
    const declarations = sanitizeBlockContents(block.kids, ctx, "font", false);
    if (declarations.length !== countDeclarations(block.kids)) return null;
    return `@font-face{${declarations.join(";")}}`;
  }
  return null;
}

function sanitizeRules(nodes: CssNode[], ctx: SheetContext): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    if (node.t === "ws" || node.t === "cdo" || node.t === "cdc" || node.t === ";") {
      i++;
      continue;
    }
    if (node.t === "at") {
      const end = atRuleEnd(nodes, i);
      const rule = groupingRule(nodes.slice(i, end), ctx, false);
      if (rule) out.push(rule);
      i = end;
      continue;
    }
    let j = i;
    while (j < nodes.length) {
      const cur = nodes[j];
      if (cur?.t === "block" && cur.open === "{") break;
      j++;
    }
    const block = nodes[j];
    if (!block) break;
    const rule = styleRule(nodes.slice(i, j), block, ctx);
    if (rule) out.push(rule);
    i = j + 1;
  }
  return out;
}

export function sanitizeStylesheet(css: string, scope = true): string {
  return sanitizeRules(parseComponents(tokenizeCss(css)), { scope }).join("\n");
}

export function sanitizeInlineStyle(css: string): string {
  return sanitizeBlockContents(
    parseComponents(tokenizeCss(css)),
    { scope: false },
    "image",
    false,
  ).join(";");
}

export function cssValueIsSafe(value: string): boolean {
  return cssNodesAreSafe(parseComponents(tokenizeCss(value)), "fragment");
}

const OVERFLOW_PROPERTIES = new Set([
  "overflow",
  "overflow-x",
  "overflow-y",
  "overflow-inline",
  "overflow-block",
  "all",
]);
const CONDITION_AT_RULES = new Set(["container", "media"]);
const HOST_ONLY_SELECTOR = /^:host(?:\([^)]*\))?$/i;

export interface ConditionalOverflowRules {
  readonly selectors: readonly string[];
  readonly hasConditionalOverflow: boolean;
  readonly hasConditionalVar: boolean;
}

const EMPTY_CONDITIONAL_OVERFLOW: ConditionalOverflowRules = {
  selectors: [],
  hasConditionalOverflow: false,
  hasConditionalVar: false,
};

function combineNestedSelector(parent: string | null, raw: string): string {
  if (!parent) return raw;
  if (HOST_ONLY_SELECTOR.test(parent.trim())) {
    return raw.includes("&") ? raw.replaceAll("&", "").trim() : raw;
  }
  const wrappedParent = `:is(${parent})`;
  return raw.includes("&") ? raw.replaceAll("&", wrappedParent) : `${wrappedParent} ${raw}`;
}

function hasVarFunction(nodes: readonly CssNode[]): boolean {
  for (const node of nodes) {
    if (node.t === "func") {
      if (node.v.toLowerCase() === "var" || hasVarFunction(node.kids)) return true;
    } else if (node.t === "block" && hasVarFunction(node.kids)) {
      return true;
    }
  }
  return false;
}

function hasInheritIdent(nodes: readonly CssNode[]): boolean {
  for (const node of nodes) {
    if (node.t === "ident" && node.v.toLowerCase() === "inherit") return true;
    if ((node.t === "func" || node.t === "block") && hasInheritIdent(node.kids)) return true;
  }
  return false;
}

interface OverflowScanState {
  selectors: Set<string>;
  varOverflowSelectors: Set<string>;
  inheritOverflowSelectors: Set<string>;
  hasConditionalOverflow: boolean;
  hasConditionalVar: boolean;
}

function recordOverflowDeclaration(
  parts: CssNode[],
  parentSelector: string | null,
  inCondition: boolean,
  state: OverflowScanState,
): void {
  const prop = parts[0];
  if (prop?.t !== "ident") return;
  if (inCondition && prop.v.startsWith("--")) {
    state.hasConditionalVar = true;
    return;
  }
  if (!parentSelector || !OVERFLOW_PROPERTIES.has(prop.v.toLowerCase())) return;
  if (inCondition) {
    state.hasConditionalOverflow = true;
    state.selectors.add(parentSelector);
    return;
  }
  const valueNodes = parts.slice(1);
  if (hasVarFunction(valueNodes)) state.varOverflowSelectors.add(parentSelector);
  if (hasInheritIdent(valueNodes)) state.inheritOverflowSelectors.add(parentSelector);
}

function scanOverflowBlock(
  nodes: CssNode[],
  parentSelector: string | null,
  inCondition: boolean,
  state: OverflowScanState,
): void {
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (!node) break;
    if (node.t === "ws" || node.t === "cdo" || node.t === "cdc" || node.t === ";") {
      i++;
      continue;
    }
    if (node.t === "at") {
      const end = atRuleEnd(nodes, i);
      const name = node.v.toLowerCase();
      const last = nodes[end - 1];
      if (last?.t === "block" && last.open === "{" && GROUPING_AT_RULES.has(name)) {
        scanOverflowBlock(
          last.kids,
          parentSelector,
          inCondition || CONDITION_AT_RULES.has(name),
          state,
        );
      }
      i = end;
      continue;
    }
    const custom = node.t === "ident" && node.v.startsWith("--");
    let j = i;
    let blockAt = -1;
    while (j < nodes.length) {
      const cur = nodes[j];
      if (!cur || cur.t === ";") break;
      if (!custom && cur.t === "block" && cur.open === "{") {
        blockAt = j;
        break;
      }
      j++;
    }
    if (blockAt >= 0) {
      const block = nodes[blockAt];
      if (block?.t === "block") {
        const rawSelector = serializeNodes(trimCssWs(nodes.slice(i, blockAt)));
        if (rawSelector) {
          scanOverflowBlock(
            block.kids,
            combineNestedSelector(parentSelector, rawSelector),
            inCondition,
            state,
          );
        }
      }
      i = blockAt + 1;
      continue;
    }
    recordOverflowDeclaration(trimCssWs(nodes.slice(i, j)), parentSelector, inCondition, state);
    i = j + 1;
  }
}

export function collectConditionalOverflowRules(css: string): ConditionalOverflowRules {
  if (!/@(?:container|media)\b/i.test(css)) return EMPTY_CONDITIONAL_OVERFLOW;
  const state: OverflowScanState = {
    selectors: new Set<string>(),
    varOverflowSelectors: new Set<string>(),
    inheritOverflowSelectors: new Set<string>(),
    hasConditionalOverflow: false,
    hasConditionalVar: false,
  };
  scanOverflowBlock(parseComponents(tokenizeCss(css)), null, false, state);
  if (state.hasConditionalVar) {
    for (const selector of state.varOverflowSelectors) {
      state.selectors.add(selector);
      state.hasConditionalOverflow = true;
    }
  }
  const hasConditionalOverflow = state.hasConditionalOverflow || state.hasConditionalVar;
  if (hasConditionalOverflow) {
    for (const selector of state.inheritOverflowSelectors) state.selectors.add(selector);
  }
  return {
    selectors: Array.from(state.selectors),
    hasConditionalOverflow,
    hasConditionalVar: state.hasConditionalVar,
  };
}
