import { Show, splitProps } from "solid-js";
import Check from "lucide-solid/icons/check";
import { createSwapState } from "../../lib/motion/copyIcon";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { Spinner } from "./Spinner";
import styles from "./Button.module.css";

export type ButtonVariant = "ghost" | "secondary" | "primary" | "danger";
export type ButtonTone = "accent" | "warn" | "danger";
export type ButtonSize = "sm" | "md" | "lg";
export type IconButtonSize = "xs" | ButtonSize;

export interface ButtonProps extends BaseButtonProps {
  variant?: ButtonVariant | undefined;
  tone?: ButtonTone | undefined;
  size?: ButtonSize | undefined;
  icon?: boolean | undefined;
  pending?: boolean | undefined;
  done?: boolean | undefined;
}

export interface IconButtonProps extends Omit<ButtonProps, "size" | "icon"> {
  icon: true;
  size?: IconButtonSize | undefined;
}

const TONE_CLASSES: Record<ButtonTone, string | undefined> = {
  accent: styles.toneAccent,
  warn: styles.toneWarn,
  danger: styles.toneDanger,
};

export function Button(props: ButtonProps | IconButtonProps) {
  const [local, rest] = splitProps(props, [
    "variant",
    "tone",
    "size",
    "icon",
    "class",
    "pending",
    "done",
    "children",
  ]);

  const variant = () => local.variant ?? "ghost";
  const size = () => local.size ?? "md";
  const isPending = () => Boolean(local.pending);
  const isDone = () => !local.pending && Boolean(local.done);
  const covered = () => isPending() || isDone();
  const pendingState = createSwapState(isPending);
  const doneState = createSwapState(isDone);

  const classes = () =>
    [
      styles.button,
      styles[variant()],
      local.tone ? TONE_CLASSES[local.tone] : "",
      styles[size()],
      local.icon ? styles.icon : "",
      covered() ? styles.covered : "",
      local.pending ? styles.pending : "",
      local.class ?? "",
    ]
      .filter(Boolean)
      .join(" ");

  return (
    <BaseButton
      class={classes()}
      data-tone={local.tone}
      aria-busy={local.pending || undefined}
      {...rest}
    >
      <span class={styles.label}>{local.children}</span>
      <Show when={pendingState.engaged()}>
        <span
          class={styles.overlay}
          data-status={isPending() ? "pending" : undefined}
          data-shown={pendingState.shown() ? "true" : "false"}
          aria-hidden="true"
        >
          <Spinner size={14} inheritColor />
        </span>
      </Show>
      <Show when={doneState.engaged()}>
        <span
          class={styles.overlay}
          data-status={isDone() ? "done" : undefined}
          data-shown={doneState.shown() ? "true" : "false"}
          aria-hidden="true"
        >
          <Check size={14} strokeWidth={2} />
        </span>
      </Show>
    </BaseButton>
  );
}
