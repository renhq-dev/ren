import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, omit, onSettled, untrack } from "solid-js";
import { observeSize } from "../../lib/motion/observeSize";
import styles from "./MiddleTruncate.module.css";

const TAIL_MIN_WIDTH = 4;
const TAIL_LONG_MIN_WIDTH = 6;
const TAIL_MAX_WIDTH = 10;
const PATH_LEAF_MAX_WIDTH = 14;
const FALLBACK_TAIL_WIDTH = 8;
const SEPARATORS = new Set(["/", "-", "_", "."]);
const WIDE_GRAPHEME_RE =
  /[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function splitGraphemes(text: string): string[] {
  if (!graphemeSegmenter) return Array.from(text);
  const out: string[] = [];
  for (const { segment } of graphemeSegmenter.segment(text)) out.push(segment);
  return out;
}

function graphemeWidth(grapheme: string): number {
  return WIDE_GRAPHEME_RE.test(grapheme) ? 2 : 1;
}

export function splitMiddleText(text: string): { start: string; end: string } {
  const graphemes = splitGraphemes(text);
  const len = graphemes.length;
  if (len <= 6) return { start: text, end: "" };

  const widths = graphemes.map(graphemeWidth);
  const suffixWidth = Array.from({ length: len + 1 }, () => 0);
  for (let i = len - 1; i >= 0; i--) {
    suffixWidth[i] = (suffixWidth[i + 1] ?? 0) + (widths[i] ?? 0);
  }
  const totalWidth = suffixWidth[0] ?? 0;
  const maxShare = Math.floor(totalWidth * 0.45);
  if (maxShare < 2) return { start: text, end: "" };

  let lastSlash = -1;
  for (let i = len - 1; i > 0; i--) {
    if (graphemes[i] === "/") {
      lastSlash = i;
      break;
    }
  }
  if (lastSlash > 0) {
    const leafWidth = suffixWidth[lastSlash] ?? 0;
    if (leafWidth >= 2 && leafWidth <= Math.min(PATH_LEAF_MAX_WIDTH, maxShare)) {
      return {
        start: graphemes.slice(0, lastSlash).join(""),
        end: graphemes.slice(lastSlash).join(""),
      };
    }
  }

  const maxTail = Math.min(TAIL_MAX_WIDTH, maxShare);
  const minTail = Math.min(totalWidth >= 20 ? TAIL_LONG_MIN_WIDTH : TAIL_MIN_WIDTH, maxTail);
  for (let i = len - 1; i > 0; i--) {
    const w = suffixWidth[i] ?? 0;
    if (w < minTail) continue;
    if (w > maxTail) break;
    const grapheme = graphemes[i];
    if (grapheme !== undefined && SEPARATORS.has(grapheme)) {
      return {
        start: graphemes.slice(0, i).join(""),
        end: graphemes.slice(i).join(""),
      };
    }
  }

  const targetTail = Math.min(FALLBACK_TAIL_WIDTH, maxShare);
  let cut = len - 1;
  while (cut > 1 && (suffixWidth[cut - 1] ?? 0) <= targetTail) cut--;
  return {
    start: graphemes.slice(0, cut).join(""),
    end: graphemes.slice(cut).join(""),
  };
}

export function fitMiddleText(
  parts: ReturnType<typeof splitMiddleText>,
  budget: number,
  measure: (part: "start" | "end", from: number, to: number) => number,
) {
  const length = parts.end.length;
  let tail = parts.end;
  for (const grapheme of splitGraphemes(tail)) {
    if (measure("end", length - tail.length, length) <= budget) break;
    tail = tail.slice(grapheme.length);
  }
  const remaining = budget - measure("end", length - tail.length, length);
  const ends = [0];
  let offset = 0;
  for (const grapheme of splitGraphemes(parts.start)) {
    offset += grapheme.length;
    ends.push(offset);
  }
  let low = 0;
  let high = ends.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure("start", 0, ends[mid] ?? 0) <= remaining) low = mid;
    else high = mid - 1;
  }
  return { start: parts.start.slice(0, ends[low]).trimEnd(), end: tail.trimStart() };
}

type TruncateLabel = { start: string; end: string };

interface TruncateEntry {
  read: () => TruncateLabel | null;
  write: (label: TruncateLabel | null) => void;
}

const elementToEntry = new Map<Element, TruncateEntry>();
const activeEntries = new Set<TruncateEntry>();
const pendingEntries = new Set<TruncateEntry>();
let sharedSizes: ReturnType<typeof observeSize> | null = null;
let flushFrame = 0;

function flushTruncateBatch() {
  flushFrame = 0;
  if (pendingEntries.size === 0) return;
  const batch = Array.from(pendingEntries);
  pendingEntries.clear();
  const results: Array<{ entry: TruncateEntry; label: TruncateLabel | null }> = [];
  for (const entry of batch) {
    if (!activeEntries.has(entry)) continue;
    results.push({ entry, label: entry.read() });
  }
  for (const { entry, label } of results) {
    if (!activeEntries.has(entry)) continue;
    entry.write(label);
  }
}

function scheduleTruncateFlush() {
  if (flushFrame) return;
  if (typeof requestAnimationFrame !== "function") {
    flushTruncateBatch();
    return;
  }
  flushFrame = requestAnimationFrame(flushTruncateBatch);
}

function enqueueTruncate(entry: TruncateEntry) {
  if (!activeEntries.has(entry)) return;
  pendingEntries.add(entry);
  scheduleTruncateFlush();
}

function registerTruncate(elements: readonly Element[], entry: TruncateEntry): () => void {
  activeEntries.add(entry);
  if (!sharedSizes) {
    sharedSizes = observeSize(
      [],
      (entries = []) => {
        let queued = false;
        for (const item of entries) {
          const matched = elementToEntry.get(item.target);
          if (matched) {
            pendingEntries.add(matched);
            queued = true;
          }
        }
        if (queued) scheduleTruncateFlush();
      },
      { immediate: false },
    );
  }
  for (const el of elements) {
    elementToEntry.set(el, entry);
    sharedSizes.observe(el);
  }
  enqueueTruncate(entry);
  return () => {
    pendingEntries.delete(entry);
    activeEntries.delete(entry);
    for (const el of elements) {
      elementToEntry.delete(el);
      sharedSizes?.unobserve(el);
    }
    if (activeEntries.size === 0) {
      sharedSizes?.();
      sharedSizes = null;
      if (flushFrame) {
        cancelAnimationFrame(flushFrame);
        flushFrame = 0;
      }
    }
  };
}

export interface MiddleTruncateProps extends Omit<
  JSX.HTMLAttributes<HTMLSpanElement>,
  "children" | "title"
> {
  text: string;
  tooltip?: boolean;
  class?: string | undefined;
}

export function MiddleTruncate(props: MiddleTruncateProps) {
  const rest = omit(props, "text", "tooltip", "class");
  const text = createMemo(() => props.text.replace(/\r\n|\r|\n/g, " "));
  const parts = createMemo(() => splitMiddleText(text()));
  let root: HTMLSpanElement | undefined;
  let full: HTMLSpanElement | undefined;
  let start: HTMLSpanElement | undefined;
  let end: HTMLSpanElement | undefined;
  let display: HTMLSpanElement | undefined;

  const entry: TruncateEntry = {
    read: () => {
      if (!root || !full || !start || !display || !root.isConnected) return null;
      if (!root.clientWidth || start.scrollWidth <= start.clientWidth + 1) return null;
      const value = untrack(parts);
      const fullEl = full;
      const range = document.createRange();
      const budget =
        root.getBoundingClientRect().right -
        start.getBoundingClientRect().left -
        display.getBoundingClientRect().width;
      return fitMiddleText(value, budget, (part, from, to) => {
        if (from === to) return 0;
        const node = fullEl.firstChild;
        if (!node) return 0;
        const offset = part === "end" ? value.start.length : 0;
        range.setStart(node, offset + from);
        range.setEnd(node, offset + to);
        return range.getBoundingClientRect().width;
      });
    },
    write: (label) => {
      if (!display) return;
      if (!label) {
        if ("start" in display.dataset) delete display.dataset.start;
        if ("end" in display.dataset) delete display.dataset.end;
        return;
      }
      if (display.dataset.start !== label.start) display.dataset.start = label.start;
      if (display.dataset.end !== label.end) display.dataset.end = label.end;
    },
  };

  createEffect(parts, () => enqueueTruncate(entry), { defer: true });
  onSettled(() => (root && start && end ? registerTruncate([root, start, end], entry) : undefined));

  return (
    <span
      {...rest}
      ref={(el) => {
        root = el;
      }}
      translate="no"
      class={[styles.root, props.class]}
      data-tooltip={props.tooltip ? props.text : undefined}
      data-tooltip-overflow={props.tooltip ? "true" : undefined}
    >
      <span
        ref={(el) => {
          start = el;
        }}
        class={styles.start}
        aria-hidden="true"
        data-text={parts().start}
      />
      <span
        ref={(el) => {
          end = el;
        }}
        class={styles.end}
        aria-hidden="true"
        data-text={parts().end}
      />
      <span
        ref={(el) => {
          full = el;
        }}
        class={styles.full}
      >
        {text()}
      </span>
      <span
        ref={(el) => {
          display = el;
        }}
        class={styles.display}
        aria-hidden="true"
      />
    </span>
  );
}
