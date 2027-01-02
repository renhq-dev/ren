import type { Emitter, HLJSApi, LanguageFn } from "highlight.js";
import { asRecord, isRecord } from "@ren/protocol/ren/records";
import type { CodeToken, TokenKind } from "./highlightSpans";

export interface ScopeNode {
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

export function isLanguage(name: string): name is Language {
  return Object.hasOwn(GRAMMARS, name);
}

function aliases<T extends string>(groups: [T, ...string[]][]): Map<string, T> {
  const names = new Map<string, T>();
  for (const [value, ...keys] of groups) {
    for (const key of keys) names.set(key, value);
  }
  return names;
}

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

const BUILT_IN_TYPES: Partial<Record<Language, ReadonlySet<string>>> = {
  python: new Set([
    "bool",
    "bytearray",
    "bytes",
    "complex",
    "dict",
    "float",
    "frozenset",
    "int",
    "list",
    "object",
    "set",
    "str",
    "tuple",
    "type",
  ]),
  typescript: new Set([
    "any",
    "bigint",
    "boolean",
    "never",
    "number",
    "object",
    "string",
    "symbol",
    "unknown",
    "void",
  ]),
};

const SCOPE_KIND_CACHE = new Map<string, TokenKind | null>();

export function isScopeNode(value: unknown): value is ScopeNode {
  return isRecord(value) && Array.isArray(value.children);
}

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

export function kindOfScope(
  node: ScopeNode,
  language: Language,
  parentScope?: string,
): TokenKind | null {
  const { scope, children } = node;
  if (!scope) return null;
  if (parentScope === "literal") return "constant";
  if (scope === "title" && parentScope === "class") return "type";
  if (
    scope === "built_in" &&
    typeof children[0] === "string" &&
    BUILT_IN_TYPES[language]?.has(children[0])
  ) {
    return "type";
  }
  return lookupScopeKind(scope);
}

function flattenToTokens(root: ScopeNode, language: Language, code: string): CodeToken[] | null {
  const tokens: CodeToken[] = [];
  let cursor = 0;
  const visit = (node: ScopeNode, parentScope?: string): boolean => {
    const kind = kindOfScope(node, language, parentScope);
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

export function exceedsHighlightBudget(code: string): boolean {
  if (code.length > MAX_HIGHLIGHT_CHARS) return true;
  let start = 0;
  while (code.length - start > MAX_LINE_CHARS) {
    const end = code.indexOf("\n", start);
    if (end === -1 || end - start > MAX_LINE_CHARS) return true;
    start = end + 1;
  }
  return false;
}

export interface HighlightWorkerRequest {
  readonly id: number;
  readonly language: Language;
  readonly code: string;
}

export function createHighlightRuntime(onLoaded?: (registered: ReadonlySet<Language>) => void) {
  const loads = new Map<Language, Promise<void>>();
  const registered = new Set<Language>();
  let highlighter: HLJSApi | undefined;

  async function fetchLanguage(language: Language): Promise<void> {
    const names = [language, ...(EMBEDDED[language] ?? [])];
    const [core, ...grammars] = await Promise.all([
      import("highlight.js/lib/core"),
      ...names.map((name) => GRAMMARS[name]()),
    ]);
    if (registered.has(language)) return;
    if (highlighter !== core.default) {
      highlighter = core.default;
      core.default.configure({ __emitter: NoHtmlTokenEmitter });
    }
    names.forEach((name, i) => {
      const grammar = grammars[i];
      if (grammar && !registered.has(name)) {
        core.default.registerLanguage(name, grammar.default);
        registered.add(name);
      }
    });
    onLoaded?.(registered);
  }

  function loadLanguage(language: Language): Promise<void> {
    if (registered.has(language)) return Promise.resolve();
    let load = loads.get(language);
    if (!load) {
      load = fetchLanguage(language).catch(() => void loads.delete(language));
      loads.set(language, load);
    }
    return load;
  }

  function highlightRoot(language: Language, code: string): ScopeNode | null {
    if (!highlighter || !registered.has(language) || exceedsHighlightBudget(code)) return null;
    const result = highlighter.highlight(code, { language, ignoreIllegals: true });
    const emitter = asRecord(result._emitter);
    return emitter && isScopeNode(emitter.rootNode) ? emitter.rootNode : null;
  }

  function tokenize(language: Language | null, code: string): CodeToken[] {
    const plain: CodeToken[] = [{ kind: null, text: code }];
    if (!language) return plain;
    const root = highlightRoot(language, code);
    if (!root) return plain;
    return flattenToTokens(root, language, code) ?? plain;
  }

  return {
    loadLanguage,
    highlightRoot,
    tokenize,
  };
}
