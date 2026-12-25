import { createMemo, Show, splitProps, type JSX } from "solid-js";
import styles from "./MiddleTruncate.module.css";

const TAIL_MIN = 4;
const TAIL_MAX = 12;
const PATH_LEAF_MAX = 20;
const FALLBACK_TAIL = 8;
const SEPARATORS = new Set(["/", "-", "_", "."]);

export function splitMiddleText(text: string): { start: string; end: string } {
  if (text.length <= 6) return { start: text, end: "" };

  const lastSlash = text.lastIndexOf("/");
  if (lastSlash > 0) {
    const leafLen = text.length - lastSlash;
    if (leafLen >= 2 && leafLen <= Math.min(PATH_LEAF_MAX, text.length - 2)) {
      return { start: text.slice(0, lastSlash), end: text.slice(lastSlash) };
    }
  }

  const maxTail = Math.min(TAIL_MAX, Math.floor(text.length / 2));
  const minTail = Math.min(TAIL_MIN, maxTail);
  for (let i = text.length - minTail; i >= Math.max(1, text.length - maxTail); i--) {
    if (SEPARATORS.has(text[i])) {
      return { start: text.slice(0, i), end: text.slice(i) };
    }
  }

  const tail = Math.min(FALLBACK_TAIL, Math.floor(text.length / 2));
  return { start: text.slice(0, text.length - tail), end: text.slice(text.length - tail) };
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
