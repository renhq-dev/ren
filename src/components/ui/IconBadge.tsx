import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import styles from "./IconBadge.module.css";

interface IconBadgeProps {
  badge?: JSX.Element;
  mark?: boolean;
  class?: string | undefined;
  "data-state-glyph"?: string;
  children: JSX.Element;
}

export function IconBadge(props: IconBadgeProps) {
  return (
    <span
      class={`${styles.glyph} ${props.class ?? ""}`}
      data-state-glyph={props["data-state-glyph"]}
      aria-hidden="true"
    >
      <span class={styles.icon}>{props.children}</span>
      <Show when={props.badge}>
        {(badge) => (
          <span class={`${styles.badge} ${props.mark ? styles.mark : ""}`}>{badge()}</span>
        )}
      </Show>
    </span>
  );
}
