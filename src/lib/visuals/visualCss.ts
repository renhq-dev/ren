type Token =
  | { t: "ws" }
  | { t: "ident"; v: string }
  | { t: "fn"; v: string }
  | { t: "at"; v: string }
  | { t: "hash"; v: string }
  | { t: "str"; v: string }
  | { t: "url"; v: string }
  | { t: "bad" }
  | { t: "delim"; v: string }
  | { t: "num"; r: string }
  | { t: "pct"; r: string }
  | { t: "dim"; r: string; u: string }
  | { t: ":" | ";" | "," | "[" | "]" | "(" | ")" | "{" | "}" | "cdo" | "cdc" };

type CssNode =
  | Token
  | { t: "block"; open: "{" | "[" | "("; kids: CssNode[] }
  | { t: "func"; v: string; kids: CssNode[] };

type UrlKind = "image" | "font" | "fragment";

const CLOSERS = { "{": "}", "[": "]", "(": ")" } as const;
const BLOCKED_FUNCTIONS = new Set([
  "src",
  "image",
  "image-set",
  "-webkit-image-set",
  "cross-fade",
  "-webkit-cross-fade",
  "element",
  "-moz-element",
  "expression",
]);
const BLOCKED_PROPERTIES = new Set(["behavior", "-moz-binding"]);
const GROUPING_RULES = new Set(["media", "supports", "container", "layer"]);
const KEYFRAMES_RULES = new Set(["keyframes", "-webkit-keyframes"]);
const SELECTOR_LISTS = new Set(["is", "where", "not", "has", "matches", "-webkit-any"]);
const WIDTH_FEATURES = new Set(["width", "min-width", "max-width"]);
const IMAGE_DATA = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)[;,]/i;
const FONT_DATA =
  /^data:(?:font\/|application\/(?:font-|x-font-|vnd\.ms-fontobject|octet-stream))/i;

export const VISUAL_ROOT_CLASS = "ren-visual-root";

const isDigit = (c: string) => c >= "0" && c <= "9";
const isHex = (c: string) => isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
const isWs = (c: string) => c === " " || c === "\t" || c === "\n";
const isNameStart = (c: string) =>
  (c >= "a" && c <= "z") ||
  (c >= "A" && c <= "Z") ||
  c === "_" ||
  (c !== "" && c.charCodeAt(0) >= 0x80);
const isName = (c: string) => isNameStart(c) || isDigit(c) || c === "-";
const isNonPrintable = (c: string) => {
  const code = c.charCodeAt(0);
  return code <= 0x08 || code === 0x0b || (code >= 0x0e && code <= 0x1f) || code === 0x7f;
};
const validEscape = (a: string, b: string) => a === "\\" && b !== "\n";

function startsIdent(a: string, b: string, c: string): boolean {
  if (a === "-") return isNameStart(b) || b === "-" || validEscape(b, c);
  if (isNameStart(a)) return true;
  return validEscape(a, b);
}

function startsNumber(a: string, b: string, c: string): boolean {
  if (a === "+" || a === "-") return isDigit(b) || (b === "." && isDigit(c));
  if (a === ".") return isDigit(b);
  return isDigit(a);
}

function tokenizeCss(input: string): Token[] {
  const s = input.replace(/\r\n?|\f/g, "\n").replace(/\0/g, "\uFFFD");
  const tokens: Token[] = [];
  let i = 0;
  const at = (n = 0) => s[i + n] ?? "";

  const escape = (): string => {
    const c = at();
    if (c === "") return "\uFFFD";
    if (isHex(c)) {
      let hex = "";
      while (hex.length < 6 && isHex(at())) hex += s[i++];
      if (isWs(at())) i++;
      const code = Number.parseInt(hex, 16);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\uFFFD";
      return String.fromCodePoint(code);
    }
    i++;
    return c;
  };

  const name = (): string => {
    let out = "";
    for (;;) {
      const c = at();
      if (isName(c)) {
        out += c;
        i++;
      } else if (validEscape(c, at(1))) {
        i++;
        out += escape();
      } else {
        return out;
      }
    }
  };

  const number = (): string => {
    const start = i;
    if (at() === "+" || at() === "-") i++;
    while (isDigit(at())) i++;
    if (at() === "." && isDigit(at(1))) {
      i++;
      while (isDigit(at())) i++;
    }
    if (
      (at() === "e" || at() === "E") &&
      (isDigit(at(1)) || ((at(1) === "+" || at(1) === "-") && isDigit(at(2))))
    ) {
      i += 2;
      while (isDigit(at())) i++;
    }
    return s.slice(start, i);
  };

  const numeric = (): Token => {
    const r = number();
    if (startsIdent(at(), at(1), at(2))) return { t: "dim", r, u: name() };
    if (at() === "%") {
      i++;
      return { t: "pct", r };
    }
    return { t: "num", r };
  };

  const badUrlRemnants = () => {
    while (i < s.length) {
      const c = at();
      if (c === ")") {
        i++;
        return;
      }
      if (validEscape(c, at(1))) {
        i++;
        escape();
      } else {
        i++;
      }
    }
  };

  const url = (): Token => {
    let value = "";
    while (isWs(at())) i++;
    for (;;) {
      const c = at();
      if (c === "") return { t: "url", v: value };
      if (c === ")") {
        i++;
        return { t: "url", v: value };
      }
      if (isWs(c)) {
        while (isWs(at())) i++;
        if (at() === ")" || at() === "") {
          if (at() === ")") i++;
          return { t: "url", v: value };
        }
        badUrlRemnants();
        return { t: "bad" };
      }
      if (c === '"' || c === "'" || c === "(" || isNonPrintable(c)) {
        badUrlRemnants();
        return { t: "bad" };
      }
      if (c === "\\") {
        if (!validEscape(c, at(1))) {
          badUrlRemnants();
          return { t: "bad" };
        }
        i++;
        value += escape();
        continue;
      }
      value += c;
      i++;
    }
  };

  const identLike = (): Token => {
    const value = name();
    if (value.toLowerCase() === "url" && at() === "(") {
      i++;
      while (isWs(at()) && isWs(at(1))) i++;
      const next = isWs(at()) ? at(1) : at();
      if (next === '"' || next === "'") return { t: "fn", v: value };
      return url();
    }
    if (at() === "(") {
      i++;
      return { t: "fn", v: value };
    }
    return { t: "ident", v: value };
  };

  const string = (quote: string): Token => {
    let value = "";
    for (;;) {
      const c = at();
      if (c === "") return { t: "str", v: value };
      i++;
      if (c === quote) return { t: "str", v: value };
      if (c === "\n") {
        i--;
        return { t: "bad" };
      }
      if (c === "\\") {
        if (at() === "") continue;
        if (at() === "\n") {
          i++;
          continue;
        }
        value += escape();
        continue;
      }
      value += c;
    }
  };

  while (i < s.length) {
    const c = at();
    if (c === "/" && at(1) === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end < 0 ? s.length : end + 2;
      continue;
    }
    if (isWs(c)) {
      while (isWs(at())) i++;
      tokens.push({ t: "ws" });
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      tokens.push(string(c));
      continue;
    }
    if (c === "#") {
      if (isName(at(1)) || validEscape(at(1), at(2))) {
        i++;
        tokens.push({ t: "hash", v: name() });
      } else {
        i++;
        tokens.push({ t: "delim", v: c });
      }
      continue;
    }
    if (
      c === "(" ||
      c === ")" ||
      c === "[" ||
      c === "]" ||
      c === "{" ||
      c === "}" ||
      c === ":" ||
      c === ";" ||
      c === ","
    ) {
      i++;
      tokens.push({ t: c });
      continue;
    }
    if (c === "+" || c === ".") {
      if (startsNumber(c, at(1), at(2))) tokens.push(numeric());
      else {
        i++;
        tokens.push({ t: "delim", v: c });
      }
      continue;
    }
    if (c === "-") {
      if (startsNumber(c, at(1), at(2))) tokens.push(numeric());
      else if (at(1) === "-" && at(2) === ">") {
        i += 3;
        tokens.push({ t: "cdc" });
      } else if (startsIdent(c, at(1), at(2))) tokens.push(identLike());
      else {
        i++;
        tokens.push({ t: "delim", v: c });
      }
      continue;
    }
    if (c === "<" && s.startsWith("<!--", i)) {
      i += 4;
      tokens.push({ t: "cdo" });
      continue;
    }
    if (c === "@") {
      i++;
      if (startsIdent(at(), at(1), at(2))) tokens.push({ t: "at", v: name() });
      else tokens.push({ t: "delim", v: c });
      continue;
    }
    if (c === "\\") {
      if (validEscape(c, at(1))) tokens.push(identLike());
      else {
        i++;
        tokens.push({ t: "delim", v: c });
      }
      continue;
    }
    if (isDigit(c)) {
      tokens.push(numeric());
      continue;
    }
    if (isNameStart(c)) {
      tokens.push(identLike());
      continue;
    }
    i++;
    tokens.push({ t: "delim", v: c });
  }
  return tokens;
}

function parseComponents(tokens: Token[]): CssNode[] {
  let i = 0;
  const consume = (close: string | null): CssNode[] => {
    const out: CssNode[] = [];
    while (i < tokens.length) {
      const tok = tokens[i++];
      if (!tok) break;
      if (close !== null && tok.t === close) return out;
      if (tok.t === "{" || tok.t === "[" || tok.t === "(") {
        out.push({ t: "block", open: tok.t, kids: consume(CLOSERS[tok.t]) });
      } else if (tok.t === "fn") {
        out.push({ t: "func", v: tok.v, kids: consume(")") });
      } else {
        out.push(tok);
      }
    }
    return out;
  };
  return consume(null);
}

function escapeCode(c: string): string {
  const cp = c.codePointAt(0);
  return cp === undefined ? "" : `\\${cp.toString(16)} `;
}

function serializeName(value: string, ident: boolean): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === undefined) continue;
    const code = c.charCodeAt(0);
    if (code === 0) out += "\uFFFD";
    else if (code <= 0x1f || code === 0x7f) out += escapeCode(c);
    else if (ident && i === 0 && isDigit(c)) out += escapeCode(c);
    else if (ident && i === 1 && isDigit(c) && value[0] === "-") out += escapeCode(c);
    else if (ident && i === 0 && c === "-" && value.length === 1) out += "\\-";
    else if (code >= 0x80 || isName(c)) out += c;
    else out += `\\${c}`;
  }
  return out;
}

const serializeIdent = (value: string) => serializeName(value, true);

function serializeString(value: string): string {
  let out = '"';
  for (const c of value) {
    const code = c.charCodeAt(0);
    if (code === 0) out += "\uFFFD";
    else if (code <= 0x1f || code === 0x7f) out += escapeCode(c);
    else if (c === '"' || c === "\\") out += `\\${c}`;
    else out += c;
  }
  return `${out}"`;
}

function serializeUnit(unit: string): string {
  const text = serializeIdent(unit);
  const first = text[0];
  if (first !== undefined && /^[eE](?:[0-9]|[+-][0-9])/.test(text))
    return `${escapeCode(first)}${text.slice(1)}`;
  return text;
}

type Edge = string;

function firstEdge(node: CssNode): Edge {
  if (node.t === "block") return node.open;
  if (node.t === "func" || node.t === "url") return "fn";
  if (node.t === "delim") return node.v;
  return node.t;
}

function lastEdge(node: CssNode): Edge {
  if (node.t === "block") return CLOSERS[node.open];
  if (node.t === "func" || node.t === "url") return ")";
  if (node.t === "delim") return node.v;
  return node.t;
}

const WORDISH = ["ident", "fn", "-", "num", "pct", "dim", "cdc"];
const NEEDS_COMMENT: Partial<Record<string, string[]>> = {
  ident: [...WORDISH, "("],
  at: WORDISH,
  hash: WORDISH,
  dim: WORDISH,
  "#": ["ident", "fn", "-", "num", "pct", "dim"],
  "-": ["ident", "fn", "-", "num", "pct", "dim"],
  num: ["ident", "fn", "num", "pct", "dim", "%"],
  "@": ["ident", "fn", "-"],
  ".": ["num", "pct", "dim"],
  "+": ["num", "pct", "dim"],
  "/": ["*"],
};

function serializeNode(node: CssNode): string {
  switch (node.t) {
    case "ws":
      return " ";
    case "ident":
      return serializeIdent(node.v);
    case "fn":
      return `${serializeIdent(node.v)}(`;
    case "at":
      return `@${serializeIdent(node.v)}`;
    case "hash":
      return `#${serializeName(node.v, false)}`;
    case "str":
      return serializeString(node.v);
    case "url":
      return `url(${serializeString(node.v)})`;
    case "delim":
      return node.v;
    case "num":
      return node.r;
    case "pct":
      return `${node.r}%`;
    case "dim":
      return `${node.r}${serializeUnit(node.u)}`;
    case "cdo":
      return "<!--";
    case "cdc":
      return "-->";
    case "block":
      return `${node.open}${serializeNodes(node.kids)}${CLOSERS[node.open]}`;
    case "func":
      return `${serializeIdent(node.v)}(${serializeNodes(node.kids)})`;
    case "bad":
      return "";
    default:
      return node.t;
  }
}

function serializeNodes(nodes: readonly CssNode[]): string {
  let out = "";
  let prev: CssNode | null = null;
  for (const node of nodes) {
    if (prev && NEEDS_COMMENT[lastEdge(prev)]?.includes(firstEdge(node))) out += "/**/";
    out += serializeNode(node);
    prev = node;
  }
  return out;
}

function trimUrl(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) <= 0x20) start++;
  while (end > start && raw.charCodeAt(end - 1) <= 0x20) end--;
  return raw.slice(start, end);
}

export function isSafeCssUrl(raw: string, kind: UrlKind): boolean {
  const value = trimUrl(raw);
  if (value.startsWith("#")) return true;
  if (kind === "fragment") return false;
  if (IMAGE_DATA.test(value)) return true;
  return kind === "font" && FONT_DATA.test(value);
}

function significant(nodes: readonly CssNode[]): CssNode[] {
  return nodes.filter((node) => node.t !== "ws");
}

function nodesAreSafe(nodes: readonly CssNode[], kind: UrlKind): boolean {
  for (const node of nodes) {
    if (node.t === "bad") return false;
    if (node.t === "delim" && node.v === "\\") return false;
    if (node.t === "url" && !isSafeCssUrl(node.v, kind)) return false;
    if (node.t === "block" && !nodesAreSafe(node.kids, kind)) return false;
    if (node.t === "func") {
      const fn = node.v.toLowerCase();
      if (BLOCKED_FUNCTIONS.has(fn)) return false;
      if (fn === "url") {
        const args = significant(node.kids);
        const arg = args[0];
        if (args.length !== 1 || arg?.t !== "str" || !isSafeCssUrl(arg.v, kind)) return false;
        continue;
      }
      if (!nodesAreSafe(node.kids, kind)) return false;
    }
  }
  return true;
}

function trimWs(nodes: CssNode[]): CssNode[] {
  let start = 0;
  let end = nodes.length;
  while (start < end && nodes[start]?.t === "ws") start++;
  while (end > start && nodes[end - 1]?.t === "ws") end--;
  return nodes.slice(start, end);
}

function isType(node: CssNode | undefined, ...types: string[]): boolean {
  return node !== undefined && types.includes(node.t);
}

function identIs(node: CssNode | undefined, value: string): boolean {
  return node?.t === "ident" && node.v.toLowerCase() === value;
}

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
    if (node.t === ":" && identIs(nodes[i + 1], "root") && prev?.t !== ":") {
      const end = compoundEnd(nodes, i + 2);
      out.push(...hostSelector(nodes.slice(i + 2, end)));
      i = end;
      continue;
    }
    if (typePosition && identIs(node, "html")) {
      const end = compoundEnd(nodes, i + 1);
      out.push(...hostSelector(nodes.slice(i + 1, end)));
      i = end;
      continue;
    }
    if (typePosition && identIs(node, "body")) {
      out.push({ t: "delim", v: "." }, { t: "ident", v: VISUAL_ROOT_CLASS });
      i++;
      continue;
    }
    if (node.t === "func" && SELECTOR_LISTS.has(node.v.toLowerCase()) && prev?.t === ":") {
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
      if (!WIDTH_FEATURES.has(node.v.toLowerCase())) return false;
      sawFeature = true;
    } else if (!isType(node, "ws", ":", "num", "dim", "pct", "delim")) {
      return false;
    }
  }
  return sawFeature;
}

function containerPrelude(prelude: readonly CssNode[]): CssNode[] | null {
  const parts = significant(prelude);
  let i = 0;
  if (identIs(parts[i], "only")) i++;
  if (identIs(parts[i], "screen") || identIs(parts[i], "all")) {
    if (!identIs(parts[i + 1], "and")) return null;
    i += 2;
  }
  const blocks: CssNode[] = [];
  for (;;) {
    const part = parts.at(i);
    if (!part || !widthQuery(part)) return null;
    blocks.push(part);
    i++;
    if (i === parts.length) break;
    if (!identIs(parts[i], "and")) return null;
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

function declaration(nodes: CssNode[], kind: UrlKind): string | null {
  const parts = trimWs(nodes);
  const nameNode = parts.at(0);
  if (nameNode?.t !== "ident") return null;
  let i = 1;
  while (parts[i]?.t === "ws") i++;
  if (parts[i]?.t !== ":") return null;
  const name = nameNode.v;
  if (BLOCKED_PROPERTIES.has(name.toLowerCase())) return null;
  let value = trimWs(parts.slice(i + 1));
  let important = false;
  const sig = value.map((node, index) => ({ node, index })).filter(({ node }) => node.t !== "ws");
  const last = sig.at(-1);
  const bang = sig.at(-2);
  if (
    last &&
    bang &&
    identIs(last.node, "important") &&
    bang.node.t === "delim" &&
    bang.node.v === "!"
  ) {
    important = true;
    value = trimWs(value.slice(0, bang.index));
  }
  if (!name.startsWith("--") && value.length === 0) return null;
  if (!nodesAreSafe(value, kind)) return null;
  return `${serializeIdent(name)}:${serializeNodes(value)}${important ? "!important" : ""}`;
}

function sanitizeBlockContents(
  nodes: CssNode[],
  ctx: SheetContext,
  kind: UrlKind,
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

function styleRule(prelude: CssNode[], block: CssNode, ctx: SheetContext): string | null {
  if (block.t !== "block") return null;
  const selector = trimWs(prelude);
  if (selector.length === 0 || !nodesAreSafe(selector, "fragment")) return null;
  if (selector.some((node) => isType(node, "url", "str", "at", "{", "}", ";"))) return null;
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
    const selector = trimWs(nodes.slice(i, j));
    const block = nodes[j];
    if (
      selector.length > 0 &&
      block?.t === "block" &&
      selector.every((part) => isType(part, "ident", "pct", "ws", ","))
    ) {
      const body = sanitizeBlockContents(block.kids, { scope: false }, "image", false);
      out.push(`${serializeNodes(selector)}{${body.join(";")}}`);
    }
    i = j + 1;
  }
  return out;
}

function groupingRule(nodes: CssNode[], ctx: SheetContext, nested: boolean): string | null {
  const head = nodes.at(0);
  if (head?.t !== "at") return null;
  const name = head.v.toLowerCase();
  const last = nodes.at(-1);
  const block = last?.t === "block" && last.open === "{" ? last : null;
  const prelude = trimWs(nodes.slice(1, block ? -1 : nodes.at(-1)?.t === ";" ? -1 : undefined));
  if (!nodesAreSafe(prelude, "fragment")) return null;
  if (prelude.some((node) => isType(node, "url", "str", "{", "}", ";"))) return null;

  if (name === "layer" && !block) {
    return prelude.length ? `@layer ${serializeNodes(prelude)};` : null;
  }
  if (!block) return null;

  if (GROUPING_RULES.has(name)) {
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
  if (KEYFRAMES_RULES.has(name)) {
    const ident = significant(prelude);
    if (ident.length !== 1 || !isType(ident[0], "ident", "str")) return null;
    return `@${name} ${serializeNodes(ident)}{${keyframesBody(block.kids).join("")}}`;
  }
  if (name === "font-face") {
    const declarations = sanitizeBlockContents(block.kids, ctx, "font", false);
    if (declarations.length !== countDeclarations(block.kids)) return null;
    return `@font-face{${declarations.join(";")}}`;
  }
  return null;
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
  return nodesAreSafe(parseComponents(tokenizeCss(value)), "fragment");
}
