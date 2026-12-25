import { createMemo, Show, splitProps, type JSX } from "solid-js";
import styles from "./MiddleTruncate.module.css";

const TAIL_MIN = 4;
const TAIL_MAX = 12;
const PATH_LEAF_MAX = 20;
const FALLBACK_TAIL = 8;
const SEPARATORS = new Set(["/", "-", "_", "."]);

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

export function splitMiddleText(text: string): { start: string; end: string } {
  const graphemes = splitGraphemes(text);
  const len = graphemes.length;
  if (len <= 6) return { start: text, end: "" };

  const half = Math.floor(len / 2);
  let lastSlash = -1;
  for (let i = len - 1; i > 0; i--) {
    if (graphemes[i] === "/") {
      lastSlash = i;
      break;
    }
  }
  if (lastSlash > 0) {
    const leafLen = len - lastSlash;
    if (leafLen >= 2 && leafLen <= Math.min(PATH_LEAF_MAX, half)) {
      return {
        start: graphemes.slice(0, lastSlash).join(""),
        end: graphemes.slice(lastSlash).join(""),
      };
    }
  }

  const maxTail = Math.min(TAIL_MAX, half);
  const minTail = Math.min(TAIL_MIN, maxTail);
  for (let i = len - minTail; i >= Math.max(1, len - maxTail); i--) {
    if (SEPARATORS.has(graphemes[i])) {
      return {
        start: graphemes.slice(0, i).join(""),
        end: graphemes.slice(i).join(""),
      };
    }
  }

  const tail = Math.min(FALLBACK_TAIL, half);
  return {
    start: graphemes.slice(0, len - tail).join(""),
    end: graphemes.slice(len - tail).join(""),
  };
}

export interface MiddleTruncateProps extends Omit<
  JSX.HTMLAttributes<HTMLSpanElement>,
  "children" | "title"
> {
  text: string;
  tooltip?: boolean;
  class?: string;
}

export function MiddleTruncate(props: MiddleTruncateProps) {
  const [local, rest] = splitProps(props, ["text", "tooltip", "class"]);
  const parts = createMemo(() => splitMiddleText(local.text));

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
