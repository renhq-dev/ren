import type { JSX } from "@solidjs/web";
import { omit, Show } from "solid-js";
import Check from "@lucide/solid/icons/check";
import ExternalLink from "@lucide/solid/icons/external-link";
import { createSwapState } from "../../lib/motion/copyIcon";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { Spinner } from "./Spinner";
import styles from "./Button.module.css";

export type ButtonVariant = "ghost" | "secondary" | "primary" | "danger";
export type ButtonTone = "accent" | "warn" | "danger";
export type ButtonSize = "xs" | "sm" | "md" | "lg";
export type IconButtonSize = ButtonSize;

export interface ButtonProps extends BaseButtonProps {
  variant?: ButtonVariant | undefined;
  tone?: ButtonTone | undefined;
  size?: ButtonSize | undefined;
  icon?: boolean | undefined;
  external?: boolean | undefined;
  pending?: boolean | undefined;
  done?: boolean | undefined;
  sheen?: boolean | undefined;
}

export interface IconButtonProps extends Omit<ButtonProps, "size" | "icon"> {
  icon: true;
  size?: IconButtonSize | undefined;
}

export interface ButtonLinkProps extends Omit<
  JSX.AnchorHTMLAttributes<HTMLAnchorElement>,
  "title"
> {
  variant?: ButtonVariant | undefined;
  tone?: ButtonTone | undefined;
  size?: ButtonSize | undefined;
  icon?: boolean | undefined;
  external?: boolean | undefined;
}

const TONE_CLASSES: Record<ButtonTone, string | undefined> = {
  accent: styles.toneAccent,
  warn: styles.toneWarn,
  danger: styles.toneDanger,
};

function ExternalMark(props: { size: ButtonSize }) {
  const compact = () => props.size === "xs" || props.size === "sm";
  return (
    <ExternalLink
      size={compact() ? 12 : 14}
      strokeWidth={compact() ? 2 : 1.85}
      aria-hidden="true"
    />
  );
}

export function Button(props: ButtonProps | IconButtonProps) {
  const rest = omit(
    props,
    "variant",
    "tone",
    "size",
    "icon",
    "external",
    "class",
    "pending",
    "done",
    "sheen",
    "children",
  );

  const variant = () => props.variant ?? "ghost";
  const size = () => props.size ?? "md";
  const isPending = () => Boolean(props.pending);
  const isDone = () => !props.pending && Boolean(props.done);
  const covered = () => isPending() || isDone();
  const pendingState = createSwapState(isPending);
  const doneState = createSwapState(isDone);

  return (
    <BaseButton
      class={[
        styles.button,
        styles[variant()],
        props.tone ? TONE_CLASSES[props.tone] : undefined,
        styles[size()],
        props.icon && styles.icon,
        covered() && styles.covered,
        props.pending && styles.pending,
        props.class,
      ]}
      data-tone={props.tone}
      aria-busy={props.pending ? "true" : undefined}
      {...rest}
    >
      <span class={styles.label} data-button-label="">
        {props.children}
        <Show when={props.external && !props.icon}>
          <ExternalMark size={size()} />
        </Show>
      </span>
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
      <Show when={props.sheen}>
        <span ref={glassSheenRef()} class={styles.sheenRim} aria-hidden="true" />
      </Show>
    </BaseButton>
  );
}

export function ButtonLink(props: ButtonLinkProps) {
  const rest = omit(
    props,
    "variant",
    "tone",
    "size",
    "icon",
    "external",
    "class",
    "target",
    "rel",
    "children",
  );
  const variant = () => props.variant ?? "ghost";
  const size = () => props.size ?? "md";

  return (
    <a
      class={[
        styles.button,
        styles[variant()],
        props.tone ? TONE_CLASSES[props.tone] : undefined,
        styles[size()],
        props.icon && styles.icon,
        props.class,
      ]}
      data-tone={props.tone}
      target={props.external ? "_blank" : props.target}
      rel={props.external ? "noopener noreferrer" : props.rel}
      {...rest}
    >
      <span class={styles.label} data-button-label="">
        {props.children}
        <Show when={props.external && !props.icon}>
          <ExternalMark size={size()} />
        </Show>
      </span>
    </a>
  );
}
