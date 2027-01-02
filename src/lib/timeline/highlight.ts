import type { Emitter, HLJSApi, LanguageFn } from "highlight.js";
import { createRoot, createSignal, untrack } from "solid-js";
import { isRecord, asRecord } from "@ren/protocol/ren/records";

type TokenKind =
  | "comment"
  | "keyword"
  | "string"
  | "constant"
  | "type"
  | "function"
  | "punctuation"
  | "addition"
  | "deletion";

export interface CodeToken {
  kind: TokenKind | null;
  text: string;
}

interface ScopeNode {
  scope?: string;
  children: (ScopeNode | string)[];
}

type GrammarModule = Promise<{ default: LanguageFn }>;

const GRAMMARS = {
  bash: () => import("highlight.js/lib/languages/bash"),
  c: () => import("highlight.js/lib/languages/c"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  css: () => import("highlight.js/lib/languages/css"),
  diff: () => import("highlight.js/lib/languages/diff"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  go: () => import("highlight.js/lib/languages/go"),
  graphql: () => import("highlight.js/lib/languages/graphql"),
  ini: () => import("highlight.js/lib/languages/ini"),
  java: () => import("highlight.js/lib/languages/java"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  json: () => import("highlight.js/lib/languages/json"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  python: () => import("highlight.js/lib/languages/python"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  rust: () => import("highlight.js/lib/languages/rust"),
  scss: () => import("highlight.js/lib/languages/scss"),
  sql: () => import("highlight.js/lib/languages/sql"),
  swift: () => import("highlight.js/lib/languages/swift"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  xml: () => import("highlight.js/lib/languages/xml"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
} satisfies Record<string, () => GrammarModule>;

export type Language = keyof typeof GRAMMARS;

const EMBEDDED: Partial<Record<Language, readonly Language[]>> = {
  dockerfile: ["bash"],
  javascript: ["css", "graphql", "xml"],
  markdown: ["css", "graphql", "javascript", "xml"],
  typescript: ["css", "graphql", "javascript", "xml"],
  xml: ["css", "graphql", "javascript"],
  yaml: ["ruby"],
};

function aliases<T extends string>(groups: [T, ...string[]][]): Map<string, T> {
  const names = new Map<string, T>();
  for (const [value, ...keys] of groups) {
    for (const key of keys) names.set(key, value);
  }
  return names;
}

function isLanguage(name: string): name is Language {
  return Object.hasOwn(GRAMMARS, name);
}

const LANGUAGE_BY_NAME = aliases<Language>([
  ["bash", "sh", "shell", "zsh", "console"],
  ["c", "h"],
  ["cpp", "c++", "cc", "cxx", "hpp"],
  ["diff", "patch"],
  ["dockerfile", "docker"],
  ["go", "golang"],
  ["graphql", "gql"],
  ["ini", "toml"],
  ["javascript", "js", "mjs", "cjs", "jsx"],
  ["json", "jsonc"],
  ["markdown", "md"],
  ["python", "py"],
  ["ruby", "rb"],
  ["rust", "rs"],
  ["typescript", "ts", "mts", "cts", "tsx"],
  ["xml", "html", "svg"],
  ["yaml", "yml"],
]);

const KIND_BY_SCOPE = aliases<TokenKind>([
  ["comment", "comment", "quote", "doctag"],
  ["keyword", "keyword", "meta", "variable.language"],
  ["string", "string", "regexp", "code", "link"],
  ["constant", "number", "literal", "symbol", "char.escape", "variable.constant"],
  [
    "type",
    "type",
    "title.class",
    "name",
    "variable",
    "template-variable",
    "selector-tag",
    "selector-class",
    "selector-id",
    "selector-attr",
    "selector-pseudo",
  ],
  ["function", "title", "built_in", "section", "attr", "attribute"],
  ["punctuation", "operator", "punctuation", "tag", "bullet", "meta.prompt"],
  ["addition", "addition"],
  ["deletion", "deletion"],
]);

const BUILT_IN_TYPES: Partial<Record<Language, readonly string[]>> = {
  python:
    "bool bytearray bytes complex dict float frozenset int list object set str tuple type".split(
      " ",
    ),
  typescript: "any bigint boolean never number object string symbol unknown void".split(" "),
};

const SCOPE_KIND_CACHE = new Map<string, TokenKind | null>();

class NoHtmlTokenEmitter implements Emitter {
  rootNode: ScopeNode = { children: [] };
  private stack: ScopeNode[] = [this.rootNode];

  get root(): ScopeNode {
    return this.rootNode;
  }

  addText(text: string): void {
    if (text === "") return;
    this.stack[this.stack.length - 1]?.children.push(text);
  }

  openNode(scope: string): void {
    const node: ScopeNode = { scope, children: [] };
    this.stack[this.stack.length - 1]?.children.push(node);
    this.stack.push(node);
  }

  closeNode(): void {
    if (this.stack.length > 1) this.stack.pop();
  }

  startScope(scope: string): void {
    this.openNode(scope);
  }

  endScope(): void {
    this.closeNode();
  }

  __addSublanguage(emitter: Emitter, name: string): void {
    const rec = asRecord(emitter);
    const node =
      rec && (isScopeNode(rec.root) ? rec.root : isScopeNode(rec.rootNode) ? rec.rootNode : null);
    if (!node) return;
    if (name) node.scope = `language:${name}`;
    this.stack[this.stack.length - 1]?.children.push(node);
  }

  toHTML(): string {
    return "";
  }

  finalize(): void {
    this.stack.length = 1;
  }
}

const loads = new Map<Language, Promise<void>>();
const [loaded, setLoaded] = createRoot(() => createSignal<ReadonlySet<Language>>(new Set()));
let highlighter: HLJSApi | undefined;

export function normalizeLanguage(info: string): Language | null {
  const name =
    info
      .trim()
      .toLowerCase()
      .split(/[\s{,:]/)[0] ?? "";
  return isLanguage(name) ? name : (LANGUAGE_BY_NAME.get(name) ?? null);
}

export function isLanguageLoaded(language: Language): boolean {
  return loaded().has(language);
}

async function fetchLanguage(language: Language): Promise<void> {
  const names = [language, ...(EMBEDDED[language] ?? [])];
  const [core, ...grammars] = await Promise.all([
    import("highlight.js/lib/core"),
    ...names.map((name) => GRAMMARS[name]()),
  ]);
  setLoaded((registered) => {
    if (registered.has(language)) return registered;
    if (highlighter !== core.default) {
      highlighter = core.default;
      core.default.configure({ __emitter: NoHtmlTokenEmitter });
    }
    names.forEach((name, i) => {
      const grammar = grammars[i];
      if (grammar && !registered.has(name)) core.default.registerLanguage(name, grammar.default);
    });
    return new Set([...registered, ...names]);
  });
}

export function loadLanguage(language: Language): Promise<void> {
  if (untrack(loaded).has(language)) return Promise.resolve();
  let load = loads.get(language);
  if (!load) {
    load = fetchLanguage(language).catch(() => void loads.delete(language));
    loads.set(language, load);
  }
  return load;
}

export function settleWithin(work: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    void work.then(done).catch(done);
  });
}

export function raceGrammar(language: Language | null, timeoutMs: number): Promise<void> {
  if (!language || untrack(loaded).has(language)) return Promise.resolve();
  return settleWithin(loadLanguage(language), timeoutMs);
}

function lookupScopeKind(scope: string): TokenKind | null {
  const cached = SCOPE_KIND_CACHE.get(scope);
  if (cached !== undefined) return cached;
  const firstDot = scope.indexOf(".");
  let kind: TokenKind | null = null;
  if (firstDot === -1) {
    kind = KIND_BY_SCOPE.get(scope) ?? null;
  } else {
    const secondDot = scope.indexOf(".", firstDot + 1);
    const twoPart = secondDot === -1 ? scope : scope.slice(0, secondDot);
    kind = KIND_BY_SCOPE.get(twoPart) ?? KIND_BY_SCOPE.get(scope.slice(0, firstDot)) ?? null;
  }
  SCOPE_KIND_CACHE.set(scope, kind);
  return kind;
}

function kindOf(node: ScopeNode, language: Language, parentScope?: string): TokenKind | null {
  const { scope, children } = node;
  if (!scope) return null;
  if (parentScope === "literal") return "constant";
  if (scope === "title" && parentScope === "class") return "type";
  if (
    scope === "built_in" &&
    typeof children[0] === "string" &&
    BUILT_IN_TYPES[language]?.includes(children[0])
  )
    return "type";
  return lookupScopeKind(scope);
}

function isScopeNode(value: unknown): value is ScopeNode {
  return isRecord(value) && Array.isArray(value.children);
}

function flatten(root: ScopeNode, language: Language, code: string): CodeToken[] | null {
  const tokens: CodeToken[] = [];
  let cursor = 0;
  const visit = (node: ScopeNode, parentScope?: string): boolean => {
    const kind = kindOf(node, language, parentScope);
    for (const child of node.children) {
      if (typeof child !== "string") {
        if (isScopeNode(child) && !visit(child, node.scope)) return false;
        continue;
      }
      if (!code.startsWith(child, cursor)) return false;
      cursor += child.length;
      const last = tokens.at(-1);
      if (last?.kind === kind) last.text += child;
      else tokens.push({ kind, text: child });
    }
    return true;
  };
  return visit(root) && cursor === code.length ? tokens : null;
}

const MAX_HIGHLIGHT_CHARS = 200_000;
const MAX_LINE_CHARS = 4096;

function exceedsHighlightBudget(code: string): boolean {
  if (code.length > MAX_HIGHLIGHT_CHARS) return true;
  let start = 0;
  while (code.length - start > MAX_LINE_CHARS) {
    const end = code.indexOf("\n", start);
    if (end === -1 || end - start > MAX_LINE_CHARS) return true;
    start = end + 1;
  }
  return false;
}

export function tokenize(language: Language | null, code: string): CodeToken[] {
  const plain: CodeToken[] = [{ kind: null, text: code }];
  if (!highlighter || !language || !untrack(loaded).has(language) || exceedsHighlightBudget(code))
    return plain;
  const result = highlighter.highlight(code, { language, ignoreIllegals: true });
  const emitter = asRecord(result._emitter);
  if (!emitter || !isScopeNode(emitter.rootNode)) return plain;
  return flatten(emitter.rootNode, language, code) ?? plain;
}
