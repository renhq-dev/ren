import { splitProps } from "solid-js";
import Square from "lucide-solid/icons/square";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { CompactArmedButton } from "./ArmedButton";
import type { BaseButtonProps } from "./BaseButton";

interface StopButtonProps extends Omit<BaseButtonProps, "children"> {
  armed: boolean;
  stopping: boolean;
  confirmLabel?: string | undefined;
}

export function StopButton(props: StopButtonProps) {
  const [local, rest] = splitProps(props, ["armed", "stopping", "confirmLabel"]);
  const slow = createDelayedPending(() => local.stopping);
  const confirming = () => local.armed || local.stopping;

  return (
    <CompactArmedButton
      {...rest}
      armed={confirming()}
      pending={slow()}
      busy={local.stopping}
      aria-disabled={local.stopping || rest["aria-disabled"] || undefined}
      icon={<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
      confirmLabel={local.confirmLabel ?? t("ui.actions.stop")}
      spinnerSize={11}
    />
  );
}
