import { createMemo, Show, splitProps, type JSX } from "solid-js";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { Button, type ButtonProps } from "./Button";
import buttonStyles from "./Button.module.css";
import { Spinner } from "./Spinner";
import styles from "./ArmedButton.module.css";

export interface CompactArmedButtonProps extends Omit<BaseButtonProps, "children"> {
  armed: boolean;
  pending?: boolean;
  busy?: boolean;
  icon: JSX.Element;
  confirmLabel: string;
  spinnerSize?: number;
}

export function CompactArmedButton(props: CompactArmedButtonProps) {
  const [local, rest] = splitProps(props, [
    "armed",
    "pending",
    "busy",
    "icon",
    "confirmLabel",
    "spinnerSize",
    "class",
    "aria-busy",
  ]);
  const busy = () =>
    Boolean(local.busy) ||
    Boolean(local.pending) ||
    local["aria-busy"] === true ||
    local["aria-busy"] === "true";

  return (
    <BaseButton
      {...rest}
      aria-busy={busy() ? "true" : local["aria-busy"]}
      class={`${styles.compact} ${local.armed ? styles.armed : ""} ${local.pending ? buttonStyles.covered : ""} ${local.class ?? ""}`}
    >
      <span class={buttonStyles.label}>
        <Show when={local.armed} fallback={local.icon}>
          {local.confirmLabel}
        </Show>
      </span>
      <Show when={local.pending}>
        <span class={buttonStyles.overlay} data-status="pending" aria-hidden="true">
          <Spinner size={local.spinnerSize ?? 11} inheritColor />
        </span>
      </Show>
    </BaseButton>
  );
}

export interface ArmedButtonProps extends Omit<
  ButtonProps,
  | "variant"
  | "tone"
  | "bordered"
  | "size"
  | "done"
  | "icon"
  | "type"
  | "children"
  | "onClick"
  | "onBlur"
> {
  confirm: ArmConfirm;
  armKey: string;
  label: string;
  confirmLabel: string;
  acting?: boolean;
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
    "icon",
    "onImmediate",
    "class",
    "pending",
    "aria-label",
    "data-tooltip",
  ]);
  const confirm = createMemo(() => local.confirm);
  const armKey = createMemo(() => local.armKey);
  const onImmediate = createMemo(() => local.onImmediate);
  const asking = createMemo(
    () => confirm().isArmed(armKey()) || Boolean(local.acting) || Boolean(local.pending),
  );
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
      when={"icon" in local}
      fallback={
        <Button
          {...rest}
          variant={asking() ? "danger" : "ghost"}
          size="sm"
          pending={local.pending}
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
      <CompactArmedButton
        {...rest}
        armed={asking()}
        pending={local.pending}
        icon={local.icon}
        confirmLabel={local.confirmLabel}
        class={local.class}
        aria-label={asking() ? local.confirmLabel : (local["aria-label"] ?? local.label)}
        data-tooltip={asking() ? undefined : (local["data-tooltip"] ?? local.label)}
        data-arm={armKey()}
        data-armed={asking() ? "true" : undefined}
        onClick={handleClick}
        onBlur={handleBlur}
      />
    </Show>
  );
}
