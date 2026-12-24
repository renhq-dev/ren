import { createMemo, createUniqueId, For, Show, type Component, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { Button } from "./Button";
import { CopyIcon } from "./CopyIcon";
import { LiveDot } from "./LiveDot";
import { Pill, type PillTone } from "./Pill";
import list from "./SettingsList.module.css";
import styles from "./EditorialCard.module.css";

type EditorialTone = "neutral" | "accent" | "warn" | "danger";

interface EditorialCardProps {
  title: string;
  as?: "h1" | "h2" | "h3";
  tone?: EditorialTone;
  icon?: JSX.Element;
  detail?: JSX.Element;
  actions?: JSX.Element;
  class?: string;
  children?: JSX.Element;
}

interface EditorialSplitCardProps extends EditorialCardProps {
  status?: JSX.Element;
  aside: JSX.Element;
  asideTone?: EditorialTone;
}

interface EditorialCompactCardProps extends EditorialCardProps {
  tag?: JSX.Element;
  badge?: JSX.Element;
  badgeTone?: PillTone;
  dismiss?: JSX.Element;
  meta?: JSX.Element;
  bodyRef?: (el: HTMLDivElement) => void;
  bodyClass?: string;
}

const alertRole = (tone: EditorialTone | undefined) => (tone === "danger" ? "alert" : undefined);

export function EditorialSplitCard(props: EditorialSplitCardProps) {
  const titleId = createUniqueId();
  return (
    <section
      class={`${styles.card} ${styles.split} ${props.class ?? ""}`}
      data-tone={props.tone ?? "neutral"}
      aria-labelledby={titleId}
    >
      <div class={styles.columns}>
        <div class={styles.lead}>
          <Show when={props.icon}>{(icon) => <span class={styles.well}>{icon()}</span>}</Show>
          {props.status}
          <div class={styles.message} role={alertRole(props.tone)}>
            <Dynamic component={props.as ?? "h2"} id={titleId} class={styles.title}>
              {props.title}
            </Dynamic>
            <Show when={props.detail}>
              {(detail) => (
                <p class={styles.detail} data-selectable="true">
                  {detail()}
                </p>
              )}
            </Show>
          </div>
          <Show when={props.actions}>
            {(actions) => <div class={styles.actions}>{actions()}</div>}
          </Show>
          {props.children}
        </div>
        <div class={styles.aside} data-tone={props.asideTone ?? props.tone ?? "neutral"}>
          {props.aside}
        </div>
      </div>
    </section>
  );
}

export function EditorialCompactCard(props: EditorialCompactCardProps) {
  const titleId = createUniqueId();
  const meta = createMemo(() => props.meta);
  const actions = createMemo(() => props.actions);
  return (
    <section
      class={`${styles.card} ${styles.compact} ${props.class ?? ""}`}
      data-tone={props.tone ?? "neutral"}
      aria-labelledby={titleId}
    >
      <div ref={(el) => props.bodyRef?.(el)} class={`${styles.body} ${props.bodyClass ?? ""}`}>
        <div class={styles.header}>
          <Show when={props.icon}>{(icon) => <span class={styles.well}>{icon()}</span>}</Show>
          <div class={styles.message} role={alertRole(props.tone)}>
            <div class={styles.titleRow}>
              <div class={styles.titleGroup}>
                <Dynamic component={props.as ?? "h2"} id={titleId} class={styles.title}>
                  {props.title}
                </Dynamic>
                <Show when={props.tag}>{props.tag}</Show>
              </div>
              <Show when={props.badge}>
                {(badge) => (
                  <Pill size="sm" tone={props.badgeTone ?? "neutral"} class={styles.badge}>
                    {badge()}
                  </Pill>
                )}
              </Show>
            </div>
            <Show when={props.detail}>
              {(detail) => (
                <p class={styles.detail} data-selectable="true">
                  {detail()}
                </p>
              )}
            </Show>
          </div>
          <Show when={props.dismiss}>
            {(dismiss) => <span class={styles.dismiss}>{dismiss()}</span>}
          </Show>
        </div>
        {props.children}
      </div>
      <Show when={meta() || actions()}>
        <div class={styles.footer}>
          <Show when={meta()}>
            <div class={styles.meta}>{meta()}</div>
          </Show>
          <Show when={actions()}>
            <div class={styles.actions}>{actions()}</div>
          </Show>
        </div>
      </Show>
    </section>
  );
}

export function EditorialStatus(props: {
  tone?: EditorialTone | "success";
  live?: boolean;
  children: JSX.Element;
}) {
  return (
    <span class={styles.status}>
      <Show
        when={props.live}
        fallback={
          <span class={styles.dot} data-tone={props.tone ?? "neutral"} aria-hidden="true" />
        }
      >
        <LiveDot size={6} />
      </Show>
      <span class={styles.statusLabel}>{props.children}</span>
    </span>
  );
}

interface EditorialPoint {
  icon?: Component<{ size?: number; strokeWidth?: number; class?: string; "aria-hidden"?: "true" }>;
  title: string;
  detail?: string;
}

export function EditorialPoints(props: { points: readonly EditorialPoint[] }) {
  return (
    <ul class={styles.points}>
      <For each={props.points}>
        {(point) => (
          <li class={styles.point}>
            <Show when={point.icon}>
              {(icon) => (
                <Dynamic
                  component={icon()}
                  size={16}
                  strokeWidth={1.85}
                  class={styles.pointIcon}
                  aria-hidden="true"
                />
              )}
            </Show>
            <span class={styles.pointText}>
              <span class={styles.pointTitle}>{point.title}</span>
              <Show when={point.detail}>
                <span class={styles.pointDetail}>{point.detail}</span>
              </Show>
            </span>
          </li>
        )}
      </For>
    </ul>
  );
}

interface EditorialStep {
  title?: string;
  detail: JSX.Element;
}

export function EditorialSteps(props: {
  title?: string;
  steps: readonly EditorialStep[];
  note?: string;
}) {
  const titleId = createUniqueId();
  return (
    <div class={styles.stepsBlock}>
      <Show when={props.title}>
        <p id={titleId} class={styles.stepsTitle}>
          {props.title}
        </p>
      </Show>
      <ol class={styles.steps} aria-labelledby={props.title ? titleId : undefined}>
        <For each={props.steps}>
          {(step) => (
            <li class={styles.step}>
              <span class={styles.pointText}>
                <Show when={step.title}>
                  <span class={styles.pointTitle}>{step.title}</span>
                </Show>
                <span>{step.detail}</span>
              </span>
            </li>
          )}
        </For>
      </ol>
      <Show when={props.note}>
        <p class={styles.pointDetail}>{props.note}</p>
      </Show>
    </div>
  );
}

export function EditorialList(props: {
  ref?: (el: HTMLDivElement) => void;
  children: JSX.Element;
}) {
  return (
    <div ref={props.ref} class={`${list.groupCard} ${styles.list}`}>
      {props.children}
    </div>
  );
}

export function EditorialDiagnostic(props: { children: string }) {
  return (
    <p class={styles.diagnostic} data-selectable="true">
      {props.children}
    </p>
  );
}

export function EditorialCommand(props: { command: string; label?: string; note?: string }) {
  const feedback = createCopyFeedback();
  const copied = () => feedback.isCopied(props.command);
  return (
    <div class={styles.commandBlock}>
      <Show when={props.label}>
        <span class={styles.commandLabel}>{props.label}</span>
      </Show>
      <div class={styles.command}>
        <span class={styles.commandText}>
          <code class={styles.code} data-selectable="true">
            {props.command}
          </code>
          <Show when={props.note}>
            <span class={styles.commandNote}>{props.note}</span>
          </Show>
        </span>
        <Button
          icon
          size="xs"
          class={styles.copy}
          aria-label={`Copy ${props.command}`}
          data-tooltip={copied() ? "Copied" : "Copy"}
          onClick={() => void feedback.copy(props.command, props.command)}
        >
          <CopyIcon copied={copied()} checkClass={styles.copied} />
        </Button>
      </div>
    </div>
  );
}
