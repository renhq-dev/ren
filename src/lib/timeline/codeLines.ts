import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { createListReconciler } from "../sameValue";
import {
  isLanguageLoaded,
  loadLanguage,
  tokenize,
  type CodeToken,
  type Language,
} from "./highlight";
import {
  allocateHighlightSlot,
  cancelHighlightJob,
  scheduleHighlightJob,
  shouldUseHighlightWorker,
} from "./highlightOffload";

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
  readonly language: Language | null;
  readonly code: string;
  readonly lines: CodeToken[][];
  readonly complete: boolean;
}

export const reconcileCodeTokenLines = createListReconciler<CodeToken[]>(
  (a, b) =>
    a.length === b.length &&
    a.every(({ kind, text }, i) => kind === b[i]?.kind && text === b[i].text),
);

function appendPlainTail(
  prev: CodeLinesState,
  code: string,
  complete: boolean,
): CodeLinesState | null {
  if (!prev.code || !code.startsWith(prev.code)) return null;
  const lastNewline = prev.code.lastIndexOf("\n");
  if (lastNewline === -1) return null;
  const kept = prev.code.endsWith("\n") ? prev.lines : prev.lines.slice(0, -1);
  const tailLines = splitCodeTokenLines([{ kind: null, text: code.slice(lastNewline + 1) }]);
  return {
    language: prev.language,
    code,
    lines: [...kept, ...tailLines],
    complete,
  };
}

export function computeCodeLines(
  prev: CodeLinesState | undefined,
  language: Language | null,
  code: string,
): CodeLinesState {
  if (prev?.complete && prev.language === language && prev.code === code) return prev;
  if (language === null && prev?.language === null) {
    const appended = appendPlainTail(prev, code, true);
    if (appended) return appended;
  }
  const nextLines = splitCodeTokenLines(tokenize(language, code));
  return {
    language,
    code,
    lines: prev ? reconcileCodeTokenLines(prev.lines, nextLines) : nextLines,
    complete: true,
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

type WorkerLinesResult =
  | { readonly kind: "idle" }
  | {
      readonly kind: "ready";
      readonly language: Language;
      readonly code: string;
      readonly lines: CodeToken[][];
    };

interface CodeBlockLinesOptions {
  code: Accessor<string>;
  language: Accessor<Language | null>;
  streaming: Accessor<boolean>;
  hydrating: Accessor<boolean>;
  arrive: boolean;
}

export function createCodeBlockLines(options: CodeBlockLinesOptions) {
  const [workerFallback, setWorkerFallback] = createSignal(false);
  const useWorker = createMemo(() => {
    if (workerFallback()) return false;
    return options.language() !== null && shouldUseHighlightWorker(options.code());
  });
  const loadedLanguage = createMemo(() => {
    const wanted = options.language();
    return wanted && isLanguageLoaded(wanted) ? wanted : null;
  });
  createEffect(
    () => (useWorker() || loadedLanguage() ? null : options.language()),
    (wanted) => {
      if (wanted) void loadLanguage(wanted);
    },
  );

  const [workerResult, setWorkerResult] = createSignal<WorkerLinesResult>({ kind: "idle" });
  let slotId: number | null = null;
  onCleanup(() => {
    if (slotId !== null) cancelHighlightJob(slotId);
  });

  createEffect(
    () => (useWorker() ? { language: options.language(), code: options.code() } : null),
    (job) => {
      if (!job?.language) {
        if (slotId !== null) cancelHighlightJob(slotId);
        return;
      }
      const current = untrack(workerResult);
      if (
        current.kind === "ready" &&
        current.language === job.language &&
        current.code === job.code
      ) {
        return;
      }
      slotId ??= allocateHighlightSlot();
      const targetLang = job.language;
      const targetCode = job.code;
      const scheduled = scheduleHighlightJob(slotId, targetLang, targetCode, "code", {
        onLines: (decoded) => {
          if (untrack(options.language) !== targetLang || untrack(options.code) !== targetCode) {
            return;
          }
          if (!decoded) return;
          setWorkerResult({
            kind: "ready",
            language: targetLang,
            code: targetCode,
            lines: decoded,
          });
        },
        onFallback: () => {
          setWorkerFallback(true);
        },
      });
      if (!scheduled) setWorkerFallback(true);
    },
  );

  const lineState = createMemo<CodeLinesState>((prev) => {
    const code = options.code();
    if (!useWorker()) return computeCodeLines(prev, loadedLanguage(), code);
    const wanted = options.language();
    const result = workerResult();
    if (result.kind === "ready" && result.language === wanted && result.code === code) {
      return {
        language: wanted,
        code,
        lines: prev ? reconcileCodeTokenLines(prev.lines, result.lines) : result.lines,
        complete: true,
      };
    }
    if (prev && (prev.language === wanted || prev.language === null)) {
      if (prev.code === code) return prev;
      const appended = appendPlainTail(prev, code, false);
      if (appended) return appended;
    }
    const nextLines = splitCodeTokenLines([{ kind: null, text: code }]);
    return {
      language: null,
      code,
      lines: prev ? reconcileCodeTokenLines(prev.lines, nextLines) : nextLines,
      complete: false,
    };
  });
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
