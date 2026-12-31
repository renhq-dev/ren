type CssToken =
  | { t: "ws" }
  | { t: "ident"; v: string }
  | { t: "fn"; v: string }
  | { t: "at"; v: string }
  | { t: "hash"; v: string }
  | { t: "str"; v: string }
  | { t: "url"; v: string }
  | { t: "bad"; kind?: "url" | "str" }
  | { t: "delim"; v: string }
  | { t: "num"; r: string }
  | { t: "pct"; r: string }
  | { t: "dim"; r: string; u: string }
  | { t: ":" | ";" | "," | "[" | "]" | "(" | ")" | "{" | "}" | "cdo" | "cdc" };

export type CssNode =
  | CssToken
  | { t: "block"; open: "{" | "[" | "("; kids: CssNode[] }
  | { t: "func"; v: string; kids: CssNode[] };

const CSS_CLOSERS = { "{": "}", "[": "]", "(": ")" } as const;
const MAX_CSS_NESTING_DEPTH = 64;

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

export function tokenizeCss(input: string): CssToken[] {
  const s = input.replace(/\r\n?|\f/g, "\n").replace(/\0/g, "\uFFFD");
  const tokens: CssToken[] = [];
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

  const numeric = (): CssToken => {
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

  const url = (): CssToken => {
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
        return { t: "bad", kind: "url" };
      }
      if (c === '"' || c === "'" || c === "(" || isNonPrintable(c)) {
        badUrlRemnants();
        return { t: "bad", kind: "url" };
      }
      if (c === "\\") {
        if (!validEscape(c, at(1))) {
          badUrlRemnants();
          return { t: "bad", kind: "url" };
        }
        i++;
        value += escape();
        continue;
      }
      value += c;
      i++;
    }
  };

  const identLike = (): CssToken => {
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

  const string = (quote: string): CssToken => {
    let value = "";
    for (;;) {
      const c = at();
      if (c === "") return { t: "str", v: value };
      i++;
      if (c === quote) return { t: "str", v: value };
      if (c === "\n") {
        i--;
        return { t: "bad", kind: "str" };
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

export function parseComponents(tokens: CssToken[]): CssNode[] {
  let i = 0;

  const skipOverDeep = (close: string) => {
    const stack: string[] = [close];
    while (i < tokens.length && stack.length > 0) {
      const tok = tokens.at(i++);
      if (!tok) break;
      if (tok.t === "{" || tok.t === "[" || tok.t === "(") {
        stack.push(CSS_CLOSERS[tok.t]);
      } else if (tok.t === "fn") {
        stack.push(")");
      } else if (tok.t === stack.at(-1)) {
        stack.pop();
      }
    }
  };

  const consume = (close: string | null, depth: number): CssNode[] => {
    const out: CssNode[] = [];
    while (i < tokens.length) {
      const tok = tokens.at(i++);
      if (!tok) break;
      if (close !== null && tok.t === close) return out;
      if (tok.t === "{" || tok.t === "[" || tok.t === "(") {
        if (depth >= MAX_CSS_NESTING_DEPTH) {
          skipOverDeep(CSS_CLOSERS[tok.t]);
          out.push({ t: "bad" });
        } else {
          out.push({ t: "block", open: tok.t, kids: consume(CSS_CLOSERS[tok.t], depth + 1) });
        }
      } else if (tok.t === "fn") {
        if (depth >= MAX_CSS_NESTING_DEPTH) {
          skipOverDeep(")");
          out.push({ t: "bad" });
        } else {
          out.push({ t: "func", v: tok.v, kids: consume(")", depth + 1) });
        }
      } else {
        out.push(tok);
      }
    }
    return out;
  };
  return consume(null, 0);
}

function escapeCode(c: string): string {
  const cp = c.codePointAt(0);
  return cp === undefined ? "" : `\\${cp.toString(16)} `;
}

function serializeName(value: string, ident: boolean): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value.charAt(i);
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

export const serializeIdent = (value: string) => serializeName(value, true);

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
  if (/^[eE](?:[0-9]|[+-][0-9])/.test(text)) {
    return `${escapeCode(text.charAt(0))}${text.slice(1)}`;
  }
  return text;
}

function firstEdge(node: CssNode): string {
  if (node.t === "block") return node.open;
  if (node.t === "func" || node.t === "url") return "fn";
  if (node.t === "delim") return node.v;
  return node.t;
}

function lastEdge(node: CssNode): string {
  if (node.t === "block") return CSS_CLOSERS[node.open];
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
      return `${node.open}${serializeNodes(node.kids)}${CSS_CLOSERS[node.open]}`;
    case "func":
      return `${serializeIdent(node.v)}(${serializeNodes(node.kids)})`;
    case "bad":
      return "";
    case ":":
    case ";":
    case ",":
    case "[":
    case "]":
    case "(":
    case ")":
    case "{":
    case "}":
    default:
      return node.t;
  }
}

export function serializeNodes(nodes: readonly CssNode[]): string {
  let out = "";
  let prev: CssNode | null = null;
  for (const node of nodes) {
    if (prev && NEEDS_COMMENT[lastEdge(prev)]?.includes(firstEdge(node))) out += "/**/";
    out += serializeNode(node);
    prev = node;
  }
  return out;
}

export function significantNodes(nodes: readonly CssNode[]): CssNode[] {
  return nodes.filter((node) => node.t !== "ws");
}

export function trimCssWs(nodes: CssNode[]): CssNode[] {
  let start = 0;
  let end = nodes.length;
  while (start < end && nodes[start]?.t === "ws") start++;
  while (end > start && nodes[end - 1]?.t === "ws") end--;
  return nodes.slice(start, end);
}

export function isCssNodeType(node: CssNode | undefined, ...types: string[]): boolean {
  return node !== undefined && types.includes(node.t);
}

export function cssIdentIs(node: CssNode | undefined, value: string): boolean {
  return node?.t === "ident" && node.v.toLowerCase() === value;
}
