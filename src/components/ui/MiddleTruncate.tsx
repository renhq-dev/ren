import { createMemo, Show, splitProps, type JSX } from "solid-js";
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

export interface MiddleTruncateProps extends Omit<
  JSX.HTMLAttributes<HTMLSpanElement>,
  "children" | "title"
> {
  text: string;
  tooltip?: boolean;
  class?: string | undefined;
}

export function MiddleTruncate(props: MiddleTruncateProps) {
  const [local, rest] = splitProps(props, ["text", "tooltip", "class"]);
  const parts = createMemo(() => splitMiddleText(local.text.replace(/\r\n|\r|\n/g, " ")));

  return (
    <span
      {...rest}
      translate="no"
      class={`${styles.root} ${local.class ?? ""}`}
      data-tooltip={local.tooltip ? local.text : undefined}
      data-tooltip-overflow={local.tooltip ? "true" : undefined}
    >
      <span class={styles.start}>{parts().start}</span>
      <Show when={parts().end}>{(end) => <span class={styles.end}>{end()}</span>}</Show>
    </span>
  );
}
