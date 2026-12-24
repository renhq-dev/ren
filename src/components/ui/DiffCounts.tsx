import { Show } from "solid-js";
import styles from "./DiffCounts.module.css";

export interface DiffCountsProps {
  added: number;
  removed: number;
  hideZero?: boolean;
  class?: string;
}

export function DiffCounts(props: DiffCountsProps) {
  const showAdded = () => !props.hideZero || props.added > 0;
  const showRemoved = () => !props.hideZero || props.removed > 0;

  return (
    <Show when={showAdded() || showRemoved()}>
      <span class={`${styles.counts} ${props.class ?? ""}`}>
        <Show when={showAdded()}>
          <span class={styles.added}>+{props.added}</span>
        </Show>
        <Show when={showRemoved()}>
          <span class={styles.removed}>−{props.removed}</span>
        </Show>
      </span>
    </Show>
  );
}
