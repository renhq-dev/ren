import type { TimelineItem } from "../timeline/timeline";
import { isImeComposing } from "../interaction/ime";
import { isPrWakeMessage } from "../prWatch/prWatchCore";

export interface RecallKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode?: number;
}

interface RecallInput {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

interface RecallEntry {
  text: string;
}

interface RecallStep<T extends RecallEntry> {
  entry: T | null;
  index: number | null;
}

interface PromptRecall<T extends RecallEntry> {
  handleKey: (
    event: RecallKey,
    input: RecallInput,
    readAt: (index: number) => T | undefined,
  ) => RecallStep<T> | null;
  apply: (write: () => void) => void;
  beginApply: () => void;
  endApply: () => void;
  noteEdit: () => void;
  reset: () => void;
}

function isCaretOnFirstLine(text: string, caret: number): boolean {
  return !text.slice(0, caret).includes("\n");
}

function isCaretOnLastLine(text: string, caret: number): boolean {
  return !text.slice(caret).includes("\n");
}

export function createPromptRecall<T extends RecallEntry>(): PromptRecall<T> {
  let recalled: { index: number; text: string } | null = null;
  let applying = false;

  const isShowing = (text: string) => recalled?.text === text;

  const show = (readAt: (index: number) => T | undefined, index: number): RecallStep<T> | null => {
    const entry = readAt(index);
    if (entry === undefined) return null;
    recalled = { index, text: entry.text };
    return { entry, index };
  };

  return {
    handleKey(event, input, readAt) {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return null;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
      if (isImeComposing(event)) return null;
      const { text, selectionStart: caret, selectionEnd } = input;
      if (caret !== selectionEnd) return null;

      const current = isShowing(text) ? recalled : null;
      if (!current) {
        recalled = null;
        if (event.key !== "ArrowUp" || text.length > 0) return null;
        return show(readAt, 0);
      }

      if (event.key === "ArrowUp") {
        if (!isCaretOnFirstLine(text, caret)) return null;
        return show(readAt, current.index + 1);
      }
      if (!isCaretOnLastLine(text, caret)) return null;
      if (current.index === 0) {
        recalled = null;
        return { entry: null, index: null };
      }
      return show(readAt, current.index - 1);
    },
    apply(write) {
      applying = true;
      try {
        write();
      } finally {
        applying = false;
      }
    },
    beginApply() {
      applying = true;
    },
    endApply() {
      applying = false;
    },
    noteEdit() {
      if (!applying) recalled = null;
    },
    reset() {
      recalled = null;
    },
  };
}

export function collectSentPrompts(
  items: readonly Pick<TimelineItem, "type" | "text" | "messageId">[],
): string[] {
  const prompts: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type !== "user_message" || isPrWakeMessage(item)) continue;
    const text = item.text;
    if (!text?.trim() || text === prompts.at(-1)) continue;
    prompts.push(text);
  }
  return prompts;
}
