import { splitProps } from "solid-js";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import { Button, type ButtonProps } from "../ui/Button";

interface ArmedButtonProps extends Omit<
  ButtonProps,
  "variant" | "size" | "type" | "children" | "onClick" | "onBlur"
> {
  confirm: ArmConfirm;
  armKey: string;
  label: string;
  confirmLabel: string;
  acting: boolean;
}

export function ArmedButton(props: ArmedButtonProps) {
  const [local, rest] = splitProps(props, ["confirm", "armKey", "label", "confirmLabel", "acting"]);
  const asking = () => local.confirm.isArmed(local.armKey) || local.acting;
  return (
    <Button
      {...rest}
      variant={asking() ? "danger" : "ghost"}
      size="sm"
      data-arm={local.armKey}
      onClick={() => local.confirm.press(local.armKey)}
      onBlur={(e) => local.confirm.blur(e)}
    >
      {asking() ? local.confirmLabel : local.label}
    </Button>
  );
}
