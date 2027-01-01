import { createMemo, Show } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "../ui/BaseButton";
import styles from "./ProjectDefaultFooter.module.css";

interface ProjectDefaultAction {
  project: string;
  choice: string;
  reset: string | null;
  onChange: () => void;
}

export function ProjectDefaultFooter(props: { value: ProjectDefaultAction }) {
  const action = createMemo(
    () =>
      props.value.reset ??
      t("composer.defaults.use", {
        project: props.value.project,
        choice: props.value.choice,
      }),
  );
  const status = createMemo(() =>
    t("composer.defaults.forProject", { project: props.value.project }),
  );
  return (
    <div class={styles.footer}>
      <Show when={props.value.reset}>
        <span class={styles.status} data-tooltip={status()} data-tooltip-overflow="true">
          {status()}
        </span>
      </Show>
      <BaseButton
        class={styles.action}
        data-reset={props.value.reset ? "" : undefined}
        onClick={() => props.value.onChange()}
      >
        <span data-tooltip={action()} data-tooltip-overflow="true">
          {action()}
        </span>
      </BaseButton>
    </div>
  );
}
