import { createMemo, Show, splitProps, type JSX } from "solid-js";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import { BaseButton } from "./BaseButton";
import { Button, type ButtonProps, type ButtonSize } from "./Button";
import styles from "./ArmedButton.module.css";

export interface ArmedButtonProps extends Omit<
  ButtonProps,
  "variant" | "tone" | "bordered" | "icon" | "type" | "children" | "onClick" | "onBlur"
> {
  confirm: ArmConfirm;
  armKey: string;
  label: string;
  confirmLabel: string;
  acting?: boolean;
  size?: ButtonSize;
  icon?: JSX.Element;
  onImmediate?: () => void;
}

export function ArmedButton(props: ArmedButtonProps) {
  const [local, rest] = splitProps(props, [
    "confirm",
    "armKey",
    "label",
    "confirmLabel",
    "acting",
    "size",
    "icon",
    "onImmediate",
    "class",
    "pending",
    "done",
    "aria-label",
    "data-tooltip",
  ]);
  const confirm = createMemo(() => local.confirm);
  const armKey = createMemo(() => local.armKey);
  const onImmediate = createMemo(() => local.onImmediate);
  const asking = createMemo(() => confirm().isArmed(armKey()) || Boolean(local.acting));
  const handleClick = () => {
    const immediate = onImmediate();
    if (immediate && !asking()) {
      immediate();
      return;
    }
    confirm().press(armKey());
  };
  const handleBlur = (e: FocusEvent) => confirm().blur(e);

  return (
    <Show
      when={local.icon !== undefined}
      fallback={
        <Button
          {...rest}
          variant={asking() ? "danger" : "ghost"}
          size={local.size ?? "sm"}
          pending={local.pending}
          done={local.done}
          class={local.class}
          aria-label={local["aria-label"]}
          data-tooltip={asking() ? undefined : local["data-tooltip"]}
          data-arm={armKey()}
          data-armed={asking() ? "true" : undefined}
          onClick={handleClick}
          onBlur={handleBlur}
        >
          {asking() ? local.confirmLabel : local.label}
        </Button>
      }
    >
      <BaseButton
        {...rest}
        class={`${styles.compact} ${asking() ? styles.armed : ""} ${local.class ?? ""}`}
        aria-label={asking() ? local.confirmLabel : (local["aria-label"] ?? local.label)}
        data-tooltip={asking() ? undefined : (local["data-tooltip"] ?? local.label)}
        data-arm={armKey()}
        data-armed={asking() ? "true" : undefined}
        onClick={handleClick}
        onBlur={handleBlur}
      >
        <Show when={asking()} fallback={local.icon}>
          {local.confirmLabel}
        </Show>
      </BaseButton>
    </Show>
  );
}
