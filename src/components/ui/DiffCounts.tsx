import { Show } from "solid-js";
import styles from "./DiffCounts.module.css";

export interface DiffCountsProps {
  added: number;
  removed: number;
  hideZero?: boolean;
  format?: (count: number) => string;
  class?: string;
}

export function DiffCounts(props: DiffCountsProps) {
  const showAdded = () => !props.hideZero || props.added > 0;
  const showRemoved = () => !props.hideZero || props.removed > 0;
  const format = (count: number) => (props.format ? props.format(count) : String(count));

  return (
    <Show when={showAdded() || showRemoved()}>
      <span class={`${styles.counts} ${props.class ?? ""}`}>
        <Show when={showAdded()}>
          <span class={styles.added}>+{format(props.added)}</span>
        </Show>
        <Show when={showRemoved()}>
          <span class={styles.removed}>−{format(props.removed)}</span>
        </Show>
      </span>
    </Show>
  );
}
