import { Show, splitProps } from "solid-js";
import Square from "lucide-solid/icons/square";
import { createDelayedPending } from "../../lib/pending";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import armedStyles from "./ArmedButton.module.css";
import { Spinner } from "./Spinner";
import styles from "./StopButton.module.css";

interface StopButtonProps extends Omit<BaseButtonProps, "children"> {
  armed: boolean;
  stopping: boolean;
  confirmLabel?: string;
}

export function StopButton(props: StopButtonProps) {
  const [local, rest] = splitProps(props, ["armed", "stopping", "confirmLabel", "class"]);
  const slow = createDelayedPending(() => local.stopping);
  const confirming = () => local.armed || local.stopping;

  return (
    <BaseButton
      aria-disabled={local.stopping || undefined}
      aria-busy={local.stopping || undefined}
      class={`${armedStyles.compact} ${confirming() ? armedStyles.armed : ""} ${slow() ? styles.slow : ""} ${local.class ?? ""}`}
      {...rest}
    >
      <Show
        when={confirming()}
        fallback={<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
      >
        <span class={styles.label}>{local.confirmLabel ?? "Stop"}</span>
        <Show when={slow()}>
          <span class={styles.overlay} aria-hidden="true">
            <Spinner size={11} inheritColor />
          </span>
        </Show>
      </Show>
    </BaseButton>
  );
}
