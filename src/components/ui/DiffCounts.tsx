import { Show } from "solid-js";
import styles from "./DiffCounts.module.css";

export interface DiffCountsProps {
  added: number;
  removed: number;
  hideZero?: boolean;
  format?: (count: number) => string;
  class?: string | undefined;
}

export function DiffCounts(props: DiffCountsProps) {
  const showAdded = () => !props.hideZero || props.added > 0;
  const showRemoved = () => !props.hideZero || props.removed > 0;
  const format = (count: number) => (props.format ? props.format(count) : String(count));
  const srLabel = () => {
    const parts: string[] = [];
    if (showAdded()) {
      parts.push(`${format(props.added)} ${props.added === 1 ? "addition" : "additions"}`);
    }
    if (showRemoved()) {
      parts.push(`${format(props.removed)} ${props.removed === 1 ? "deletion" : "deletions"}`);
    }
    return parts.join(", ");
  };

  return (
    <Show when={showAdded() || showRemoved()}>
      <span class={`${styles.counts} ${props.class ?? ""}`}>
        <Show when={showAdded()}>
          <span class={styles.added} aria-hidden="true">
            +{format(props.added)}
          </span>
        </Show>
        <Show when={showRemoved()}>
          <span class={styles.removed} aria-hidden="true">
            −{format(props.removed)}
          </span>
        </Show>
        <span class={styles.srOnly}>{srLabel()}</span>
      </span>
    </Show>
  );
}
