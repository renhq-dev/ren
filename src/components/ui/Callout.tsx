import type { JSX } from "@solidjs/web";
import { createMemo, omit, Show } from "solid-js";
import X from "@lucide/solid/icons/x";
import { t } from "../../lib/i18n/runtime";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import styles from "./Callout.module.css";

export type CalloutTone = "danger" | "warn" | "neutral";

export function NoticeDismiss(props: Omit<BaseButtonProps, "children"> & { "aria-label": string }) {
  const rest = omit(props, "class", "onKeyDown");
  return (
    <BaseButton
      class={[styles.dismiss, props.class]}
      data-notice-dismiss=""
      data-tooltip={t("ui.actions.dismiss")}
      onKeyDown={(e) => {
        if (blockRepeatedEnter(e)) return;
        const handler = props.onKeyDown;
        if (typeof handler === "function") handler(e);
        else if (Array.isArray(handler)) handler[0](handler[1], e);
      }}
      {...rest}
    >
      <X size={14} strokeWidth={1.85} aria-hidden="true" />
    </BaseButton>
  );
}

interface CalloutBaseProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title" | "role"> {
  tone?: CalloutTone | undefined;
  icon?: JSX.Element | undefined;
  role?: "alert" | "status" | "note" | undefined;
  ref?: ((el: HTMLDivElement) => void) | undefined;
  class?: string | undefined;
  children: JSX.Element;
}

interface FilledCalloutProps extends CalloutBaseProps {
  variant?: "filled" | undefined;
  action?: never;
  onDismiss?: never;
}

interface BannerCalloutProps extends CalloutBaseProps {
  variant: "banner";
  action?: JSX.Element | undefined;
  onDismiss?: (() => void) | undefined;
}

type CalloutProps = FilledCalloutProps | BannerCalloutProps;

export function Callout(props: CalloutProps) {
  const rest = omit(
    props,
    "variant",
    "tone",
    "icon",
    "action",
    "onDismiss",
    "role",
    "ref",
    "class",
    "children",
  );
  const variant = createMemo(() => props.variant ?? "filled");
  const isBanner = createMemo(() => variant() === "banner");
  const icon = createMemo(() => props.icon);
  const action = createMemo(() => (isBanner() ? props.action : undefined));
  const onDismiss = createMemo(() => (isBanner() ? props.onDismiss : undefined));
  const hasDismiss = createMemo(() => Boolean(onDismiss()));
  const hasControls = createMemo(() => Boolean(action() || hasDismiss()));
  const classes = createMemo(() =>
    [
      styles.callout,
      styles[variant()],
      styles[props.tone ?? "danger"],
      icon() ? styles.withIcon : "",
      hasControls() ? styles.withControls : "",
      props.class ?? "",
    ]
      .filter(Boolean)
      .join(" "),
  );

  return (
    <div ref={props.ref} class={classes()} data-callout="" role={props.role} {...rest}>
      <Show when={icon()}>{(el) => <span class={styles.icon}>{el()}</span>}</Show>
      <div class={styles.body}>{props.children}</div>
      <Show when={hasControls()}>
        <span class={styles.controls}>
          {action()}
          <Show when={hasDismiss()}>
            <NoticeDismiss aria-label={t("ui.actions.dismiss")} onClick={() => onDismiss()?.()} />
          </Show>
        </span>
      </Show>
    </div>
  );
}

interface DiagnosticBlockProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title"> {
  danger?: boolean;
  class?: string | undefined;
  children: JSX.Element;
}

export function DiagnosticBlock(props: DiagnosticBlockProps) {
  const rest = omit(props, "danger", "class", "children");
  const classes = createMemo(() =>
    [styles.diagnostic, props.danger ? styles.diagnosticDanger : "", props.class ?? ""]
      .filter(Boolean)
      .join(" "),
  );

  return (
    <div class={classes()} data-selectable="true" translate="no" {...rest}>
      {props.children}
    </div>
  );
}
