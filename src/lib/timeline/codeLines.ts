import { createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { isLanguageLoaded, tokenize, type CodeToken, type Language } from "./highlight";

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

function sameCodeLine(a: readonly CodeToken[], b: readonly CodeToken[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || left.kind !== right.kind || left.text !== right.text) return false;
  }
  return true;
}

export function reconcileCodeTokenLines(
  prev: readonly CodeToken[][],
  next: CodeToken[][],
): CodeToken[][] {
  if (prev.length === 0) return next;
  let changed = prev.length !== next.length;
  const out = next.map((line, i) => {
    const prior = prev.at(i);
    if (prior && sameCodeLine(prior, line)) return prior;
    changed = true;
    return line;
  });
  return changed ? out : (prev as CodeToken[][]);
}

function splitPlainCodeLines(code: string): CodeToken[][] {
  if (!code) return [];
  const lines: CodeToken[][] = [];
  let start = 0;
  while (start < code.length) {
    const nl = code.indexOf("\n", start);
    if (nl === -1) {
      lines.push([{ kind: null, text: code.slice(start) }]);
      break;
    }
    lines.push([{ kind: null, text: code.slice(start, nl + 1) }]);
    start = nl + 1;
  }
  return lines;
}

export function computeCodeLines(
  prev: CodeLinesState | undefined,
  language: Language | null,
  code: string,
): CodeLinesState {
  if (prev?.language === language && prev.code === code) return prev;
  if (language === null && prev?.language === null && prev.code && code.startsWith(prev.code)) {
    const lastNewline = prev.code.lastIndexOf("\n");
    if (lastNewline !== -1) {
      const completeCount = countCodeLines(prev.code.slice(0, lastNewline + 1));
      const tailLines = splitPlainCodeLines(code.slice(lastNewline + 1));
      return {
        language,
        code,
        lines: [...prev.lines.slice(0, completeCount), ...tailLines],
      };
    }
  }
  const nextLines =
    language === null ? splitPlainCodeLines(code) : splitCodeTokenLines(tokenize(language, code));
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
