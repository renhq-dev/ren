import { Show } from "solid-js";
import { i18n, t } from "../../lib/i18n/runtime";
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
  const format = (count: number) =>
    props.format ? props.format(count) : i18n().format.number(count);
  const srLabel = () => {
    const added = showAdded()
      ? t("ui.diffCounts.additions", { count: props.added, formatted: format(props.added) })
      : null;
    const removed = showRemoved()
      ? t("ui.diffCounts.deletions", { count: props.removed, formatted: format(props.removed) })
      : null;
    if (added && removed) {
      return t("ui.diffCounts.both", { additions: added, deletions: removed });
    }
    return added ?? removed ?? "";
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
