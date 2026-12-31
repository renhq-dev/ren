import type { HLJSApi, LanguageFn } from "highlight.js";
import { createSignal, untrack } from "solid-js";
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

const ALIASES: Partial<Record<Language, readonly string[]>> = {
  bash: ["sh", "shell", "zsh", "console"],
  c: ["h"],
  cpp: ["c++", "cc", "cxx", "hpp"],
  diff: ["patch"],
  dockerfile: ["docker"],
  go: ["golang"],
  graphql: ["gql"],
  ini: ["toml"],
  javascript: ["js", "mjs", "cjs", "jsx"],
  json: ["jsonc"],
  markdown: ["md"],
  python: ["py"],
  ruby: ["rb"],
  rust: ["rs"],
  typescript: ["ts", "mts", "cts", "tsx"],
  xml: ["html", "svg"],
  yaml: ["yml"],
};

const LANGUAGE_BY_NAME = new Map<string, Language>(
  (Object.keys(GRAMMARS) as Language[]).flatMap((language) =>
    [language, ...(ALIASES[language] ?? [])].map((name): [string, Language] => [name, language]),
  ),
);

const KIND_BY_SCOPE = new Map<string, TokenKind>([
  ["comment", "comment"],
  ["quote", "comment"],
  ["doctag", "comment"],
  ["keyword", "keyword"],
  ["meta", "keyword"],
  ["variable.language", "keyword"],
  ["string", "string"],
  ["regexp", "string"],
  ["code", "string"],
  ["link", "string"],
  ["number", "constant"],
  ["literal", "constant"],
  ["symbol", "constant"],
  ["char.escape", "constant"],
  ["variable.constant", "constant"],
  ["type", "type"],
  ["title.class", "type"],
  ["name", "type"],
  ["variable", "type"],
  ["template-variable", "type"],
  ["selector-tag", "type"],
  ["selector-class", "type"],
  ["selector-id", "type"],
  ["selector-attr", "type"],
  ["selector-pseudo", "type"],
  ["title", "function"],
  ["built_in", "function"],
  ["section", "function"],
  ["attr", "function"],
  ["attribute", "function"],
  ["operator", "punctuation"],
  ["punctuation", "punctuation"],
  ["tag", "punctuation"],
  ["bullet", "punctuation"],
  ["meta.prompt", "punctuation"],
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

const loads = new Map<Language, Promise<void>>();
const [loaded, setLoaded] = createSignal<ReadonlySet<Language>>(new Set());
let highlighter: HLJSApi | undefined;

export function normalizeLanguage(info: string): Language | null {
  const name =
    info
      .trim()
      .toLowerCase()
      .split(/[\s{,:]/)[0] ?? "";
  return LANGUAGE_BY_NAME.get(name) ?? null;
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
    highlighter = core.default;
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
  const parts = scope.split(".");
  return (
    KIND_BY_SCOPE.get(parts.slice(0, 2).join(".")) ?? KIND_BY_SCOPE.get(parts[0] ?? "") ?? null
  );
}

function isScopeNode(value: unknown): value is ScopeNode {
  return isRecord(value) && Array.isArray(value.children);
}

function flatten(root: ScopeNode, language: Language): CodeToken[] {
  const tokens: CodeToken[] = [];
  const visit = (node: ScopeNode, parentScope?: string) => {
    const kind = kindOf(node, language, parentScope);
    for (const child of node.children) {
      if (typeof child !== "string") {
        if (isScopeNode(child)) visit(child, node.scope);
        continue;
      }
      const last = tokens.at(-1);
      if (last?.kind === kind) last.text += child;
      else tokens.push({ kind, text: child });
    }
  };
  visit(root);
  return tokens;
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
  const tokens = flatten(emitter.rootNode, language);
  return tokens.map((token) => token.text).join("") === code ? tokens : plain;
}
