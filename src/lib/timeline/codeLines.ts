import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { createListReconciler } from "../sameValue";
import {
  loadLanguage,
  isLanguageLoaded,
  tokenize,
  type CodeToken,
  type Language,
} from "./highlight";

interface CodeLineFadeState {
  code: string;
  count: number;
  fadeFrom: number;
}

export function countCodeLines(code: string): number {
  if (!code) return 0;
  let count = 1;
  for (let i = 0; i < code.length - 1; i++) {
    if (code.charCodeAt(i) === 10) count++;
  }
  return count;
}

export function splitCodeTokenLines(tokens: readonly CodeToken[]): CodeToken[][] {
  const lines: CodeToken[][] = [[]];
  for (const token of tokens) {
    if (!token.text) continue;
    let start = 0;
    while (start < token.text.length) {
      const nl = token.text.indexOf("\n", start);
      if (nl === -1) {
        lines[lines.length - 1]?.push({ kind: token.kind, text: token.text.slice(start) });
        break;
      }
      lines[lines.length - 1]?.push({ kind: token.kind, text: token.text.slice(start, nl + 1) });
      lines.push([]);
      start = nl + 1;
    }
  }
  if (lines[lines.length - 1]?.length === 0) lines.pop();
  return lines;
}

interface CodeLinesState {
  language: Language | null;
  code: string;
  lines: CodeToken[][];
}

export const reconcileCodeTokenLines = createListReconciler<CodeToken[]>(
  (a, b) =>
    a.length === b.length &&
    a.every(({ kind, text }, i) => kind === b[i]?.kind && text === b[i].text),
);

export function computeCodeLines(
  prev: CodeLinesState | undefined,
  language: Language | null,
  code: string,
): CodeLinesState {
  if (prev?.language === language && prev.code === code) return prev;
  if (language === null && prev?.language === null && prev.code && code.startsWith(prev.code)) {
    const lastNewline = prev.code.lastIndexOf("\n");
    if (lastNewline !== -1) {
      const complete = prev.code.endsWith("\n") ? prev.lines : prev.lines.slice(0, -1);
      const tailLines = splitCodeTokenLines(tokenize(null, code.slice(lastNewline + 1)));
      return {
        language,
        code,
        lines: [...complete, ...tailLines],
      };
    }
  }
  const nextLines = splitCodeTokenLines(tokenize(language, code));
  return {
    language,
    code,
    lines: prev ? reconcileCodeTokenLines(prev.lines, nextLines) : nextLines,
  };
}

export function planCodeLineFade(
  prev: CodeLineFadeState | undefined,
  code: string,
  canFade: boolean,
): CodeLineFadeState {
  const count = countCodeLines(code);
  if (!prev) return { code, count, fadeFrom: count };
  const appended = canFade && count > prev.count && code.startsWith(prev.code);
  return {
    code,
    count,
    fadeFrom: appended ? prev.count : count,
  };
}

interface CodeBlockLinesOptions {
  code: Accessor<string>;
  language: Accessor<Language | null>;
  streaming: Accessor<boolean>;
  hydrating: Accessor<boolean>;
  arrive: boolean;
}

export function createCodeBlockLines(options: CodeBlockLinesOptions) {
  const loadedLanguage = createMemo(() => {
    const wanted = options.language();
    return wanted && isLanguageLoaded(wanted) ? wanted : null;
  });
  createEffect(
    () => (loadedLanguage() ? null : options.language()),
    (wanted) => {
      if (wanted) void loadLanguage(wanted);
    },
  );

  const lineState = createMemo<CodeLinesState>((prev) =>
    computeCodeLines(prev, loadedLanguage(), options.code()),
  );
  const lines = createMemo(() => lineState().lines);
  const arrival = options.arrive
    ? (() => {
        const [arriving, setArriving] = createSignal(true);
        const settle = (e: Pick<AnimationEvent, "target" | "currentTarget">) => {
          if (e.target === e.currentTarget) setArriving(false);
        };
        return { arriving, settle };
      })()
    : null;
  const arriving: Accessor<boolean> = arrival ? arrival.arriving : () => false;
  const settle = arrival?.settle;
  const lineFade = createMemo<CodeLineFadeState>((prev) =>
    planCodeLineFade(
      prev,
      options.code(),
      untrack(() => !options.hydrating() && (options.streaming() || arriving())),
    ),
  );
  const shouldFadeLine = (index: number) => untrack(() => index >= lineFade().fadeFrom);
  return { loadedLanguage, lines, arriving, settle, shouldFadeLine };
}
