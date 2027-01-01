import { omit } from "solid-js";
import Square from "@lucide/solid/icons/square";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { CompactArmedButton } from "./ArmedButton";
import armedStyles from "./ArmedButton.module.css";
import type { BaseButtonProps } from "./BaseButton";

interface StopButtonProps extends Omit<BaseButtonProps, "children"> {
  armed: boolean;
  stopping: boolean;
  confirmLabel?: string | undefined;
}

export function StopButton(props: StopButtonProps) {
  const rest = omit(props, "armed", "stopping", "confirmLabel", "class");
  const slow = createDelayedPending(() => props.stopping);
  const confirming = () => props.armed || props.stopping;

  return (
    <CompactArmedButton
      {...rest}
      class={[armedStyles.stop, props.class]}
      armed={confirming()}
      pending={slow()}
      busy={props.stopping}
      aria-disabled={props.stopping ? "true" : rest["aria-disabled"]}
      icon={<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
      confirmLabel={props.confirmLabel ?? t("ui.actions.stop")}
      spinnerSize={11}
    />
  );
}
