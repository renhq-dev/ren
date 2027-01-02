import { createRoot, createSignal, untrack } from "solid-js";
import { createHighlightRuntime, isLanguage, type Language } from "./highlightEngine";
import type { CodeToken } from "./highlightSpans";

export type { CodeToken, Language };

function aliases<T extends string>(groups: [T, ...string[]][]): Map<string, T> {
  const names = new Map<string, T>();
  for (const [value, ...keys] of groups) {
    for (const key of keys) names.set(key, value);
  }
  return names;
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

const [loaded, setLoaded] = createRoot(() => createSignal<ReadonlySet<Language>>(new Set()));
const runtime = createHighlightRuntime((registered) => setLoaded(new Set(registered)));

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

export function loadLanguage(language: Language): Promise<void> {
  if (untrack(loaded).has(language)) return Promise.resolve();
  return runtime.loadLanguage(language);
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
  if (!language || !untrack(loaded).has(language)) return [{ kind: null, text: code }];
  return runtime.tokenize(language, code);
}
