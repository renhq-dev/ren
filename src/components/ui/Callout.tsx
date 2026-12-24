import { createMemo, Show, splitProps, type JSX } from "solid-js";
import X from "lucide-solid/icons/x";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import styles from "./Callout.module.css";

type CalloutVariant = "filled" | "banner";
export type CalloutTone = "danger" | "warn";
type DiagnosticTone = "neutral" | "danger";

export function NoticeDismiss(props: Omit<BaseButtonProps, "children"> & { "aria-label": string }) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <BaseButton
      class={`${styles.dismiss} ${local.class ?? ""}`}
      data-notice-dismiss=""
      data-tooltip="Dismiss"
      {...rest}
    >
      <X size={14} strokeWidth={1.85} aria-hidden="true" />
    </BaseButton>
  );
}

interface CalloutProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title" | "role"> {
  variant?: CalloutVariant;
  tone?: CalloutTone;
  icon?: JSX.Element;
  action?: JSX.Element;
  onDismiss?: () => void;
  role?: "alert" | "status" | "note";
  class?: string;
  children: JSX.Element;
}

export function Callout(props: CalloutProps) {
  const [local, rest] = splitProps(props, [
    "variant",
    "tone",
    "icon",
    "action",
    "onDismiss",
    "role",
    "class",
    "children",
  ]);
  const icon = createMemo(() => local.icon);
  const action = createMemo(() => local.action);
  const onDismiss = createMemo(() => local.onDismiss);
  const hasDismiss = createMemo(() => Boolean(onDismiss()));
  const hasControls = createMemo(() => Boolean(action() || hasDismiss()));
  const classes = createMemo(() =>
    [
      styles.callout,
      styles[local.variant ?? "filled"],
      styles[local.tone ?? "danger"],
      icon() ? styles.withIcon : "",
      hasControls() ? styles.withControls : "",
      local.class ?? "",
    ]
      .filter(Boolean)
      .join(" "),
  );

  return (
    <div class={classes()} role={local.role} {...rest}>
      <Show when={icon()}>{(el) => <span class={styles.icon}>{el()}</span>}</Show>
      <div class={styles.body}>{local.children}</div>
      <Show when={hasControls()}>
        <span class={styles.controls}>
          {action()}
          <Show when={hasDismiss()}>
            <NoticeDismiss aria-label="Dismiss" onClick={() => onDismiss()?.()} />
          </Show>
        </span>
      </Show>
    </div>
  );
}

interface DiagnosticBlockProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: DiagnosticTone;
  class?: string;
  children: JSX.Element;
}

export function DiagnosticBlock(props: DiagnosticBlockProps) {
  const [local, rest] = splitProps(props, ["tone", "class", "children"]);
  const classes = createMemo(() =>
    [styles.diagnostic, local.tone === "danger" ? styles.diagnosticDanger : "", local.class ?? ""]
      .filter(Boolean)
      .join(" "),
  );

  return (
    <div class={classes()} data-selectable="true" {...rest}>
      {local.children}
    </div>
  );
}
