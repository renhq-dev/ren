import { Show, splitProps } from "solid-js";
import Check from "lucide-solid/icons/check";
import { createEnterPhase } from "../../lib/interaction/dialog";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { Spinner } from "./Spinner";
import styles from "./Button.module.css";

export type ButtonVariant = "ghost" | "secondary" | "primary" | "danger";
export type ButtonTone = "accent" | "warn" | "danger";
export type ButtonSize = "sm" | "md" | "lg";
export type IconButtonSize = "xs" | ButtonSize;

export interface ButtonProps extends BaseButtonProps {
  variant?: ButtonVariant;
  tone?: ButtonTone;
  size?: ButtonSize;
  icon?: boolean;
  pending?: boolean;
  done?: boolean;
}

export interface IconButtonProps extends Omit<ButtonProps, "size" | "icon"> {
  icon: true;
  size?: IconButtonSize;
}

const TONE_CLASSES: Record<ButtonTone, string> = {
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
  const status = () => (local.pending ? "pending" : local.done ? "done" : null);

  const classes = () =>
    [
      styles.button,
      styles[variant()],
      local.tone ? TONE_CLASSES[local.tone] : "",
      styles[size()],
      local.icon ? styles.icon : "",
      status() ? styles.covered : "",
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
      <Show when={status()} keyed>
        {(kind) => {
          const entered = createEnterPhase({
            mounted: () => true,
            visible: () => true,
            immediate: () => false,
          });
          return (
            <span
              class={styles.overlay}
              data-status={kind}
              data-entered={entered() ? "true" : undefined}
              aria-hidden="true"
            >
              <Show when={kind === "pending"} fallback={<Check size={14} strokeWidth={2} />}>
                <Spinner size={14} inheritColor />
              </Show>
            </span>
          );
        }}
      </Show>
    </BaseButton>
  );
}
