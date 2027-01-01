import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, omit, onSettled } from "solid-js";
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
  const [label, setLabel] = createSignal<ReturnType<typeof fitMiddleText>>();
  let root!: HTMLSpanElement;
  let full!: HTMLSpanElement;
  let start!: HTMLSpanElement;
  let end!: HTMLSpanElement;
  let display!: HTMLSpanElement;

  const measure = (value: ReturnType<typeof splitMiddleText>) => {
    if (!root.clientWidth || start.scrollWidth <= start.clientWidth + 1) {
      setLabel(undefined);
      return;
    }
    const range = document.createRange();
    const budget =
      root.getBoundingClientRect().right -
      start.getBoundingClientRect().left -
      display.getBoundingClientRect().width;
    setLabel(
      fitMiddleText(value, budget, (part, from, to) => {
        if (from === to) return 0;
        const node = full.firstChild;
        if (!node) return 0;
        const offset = part === "end" ? value.start.length : 0;
        range.setStart(node, offset + from);
        range.setEnd(node, offset + to);
        return range.getBoundingClientRect().width;
      }),
    );
  };

  createEffect(parts, measure);
  onSettled(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => measure(parts()));
    observer.observe(root);
    observer.observe(start);
    observer.observe(end);
    return () => observer.disconnect();
  });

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
        data-start={label()?.start}
        data-end={label()?.end}
      />
    </span>
  );
}
