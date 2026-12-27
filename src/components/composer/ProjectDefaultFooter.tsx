import { createMemo, Show } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "../ui/BaseButton";
import styles from "./ProjectDefaultFooter.module.css";

interface ProjectDefaultFooterProps {
  project: string;
  choice: string;
  reset: string | null;
  onChange: () => void;
}

export function ProjectDefaultFooter(props: ProjectDefaultFooterProps) {
  const action = createMemo(
    () =>
      props.reset ??
      t("composer.defaults.use", {
        project: props.project,
        choice: props.choice,
      }),
  );
  const status = createMemo(() => t("composer.defaults.forProject", { project: props.project }));
  return (
    <div class={styles.footer}>
      <Show when={props.reset}>
        <span class={styles.status} data-tooltip={status()} data-tooltip-overflow="true">
          {status()}
        </span>
      </Show>
      <BaseButton
        class={styles.action}
        data-reset={props.reset ? "" : undefined}
        onClick={() => props.onChange()}
      >
        <span data-tooltip={action()} data-tooltip-overflow="true">
          {action()}
        </span>
      </BaseButton>
    </div>
  );
}
