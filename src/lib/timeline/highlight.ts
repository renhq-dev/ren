import { createRoot, createSignal, untrack } from "solid-js";
import type { HighlightRuntime, Language } from "./highlightEngine";
import type { CodeToken } from "./highlightSpans";

export type { CodeToken, Language };

const CANONICAL_LANGUAGES: ReadonlySet<string> = new Set([
  "bash",
  "c",
  "cpp",
  "css",
  "diff",
  "dockerfile",
  "go",
  "graphql",
  "ini",
  "java",
  "javascript",
  "json",
  "markdown",
  "python",
  "ruby",
  "rust",
  "scss",
  "sql",
  "swift",
  "typescript",
  "xml",
  "yaml",
]);

function isCanonicalLanguage(name: string): name is Language {
  return CANONICAL_LANGUAGES.has(name);
}

const LANGUAGE_BY_NAME: ReadonlyMap<string, Language> = new Map([
  ["sh", "bash"],
  ["shell", "bash"],
  ["zsh", "bash"],
  ["console", "bash"],
  ["h", "c"],
  ["c++", "cpp"],
  ["cc", "cpp"],
  ["cxx", "cpp"],
  ["hpp", "cpp"],
  ["patch", "diff"],
  ["docker", "dockerfile"],
  ["golang", "go"],
  ["gql", "graphql"],
  ["toml", "ini"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "javascript"],
  ["jsonc", "json"],
  ["md", "markdown"],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["tsx", "typescript"],
  ["html", "xml"],
  ["svg", "xml"],
  ["yml", "yaml"],
]);

const [loaded, setLoaded] = createRoot(() => createSignal<ReadonlySet<Language>>(new Set()));
let runtime: HighlightRuntime | null = null;
let runtimePromise: Promise<HighlightRuntime> | null = null;

function loadRuntime(): Promise<HighlightRuntime> {
  if (runtime) return Promise.resolve(runtime);
  runtimePromise ??= import("./highlightEngine").then(
    (mod) => {
      runtime = mod.createHighlightRuntime((registered) => setLoaded(new Set(registered)));
      return runtime;
    },
    (err: unknown) => {
      runtimePromise = null;
      throw err;
    },
  );
  return runtimePromise;
}

export function normalizeLanguage(info: string): Language | null {
  const name =
    info
      .trim()
      .toLowerCase()
      .split(/[\s{,:]/)[0] ?? "";
  return isCanonicalLanguage(name) ? name : (LANGUAGE_BY_NAME.get(name) ?? null);
}

export function isLanguageLoaded(language: Language): boolean {
  return loaded().has(language);
}

export function loadLanguage(language: Language): Promise<void> {
  if (untrack(loaded).has(language)) return Promise.resolve();
  return loadRuntime()
    .then((engine) => engine.loadLanguage(language))
    .then(
      () => {},
      () => {},
    );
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

export function tokenize(language: Language | null, code: string): CodeToken[] {
  if (!runtime || !language || !untrack(loaded).has(language)) {
    return [{ kind: null, text: code }];
  }
  return runtime.tokenize(language, code);
}
