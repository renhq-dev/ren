import type { JSX } from "@solidjs/web";
import { createMemo, createUniqueId, For, Show, type Component } from "solid-js";
import { dynamic } from "@solidjs/web";
import { t } from "../../lib/i18n/runtime";
import { CopyButton } from "./CopyButton";
import { Pill } from "./Pill";
import { StatusDot } from "./StatusDot";
import list from "./SettingsList.module.css";
import styles from "./EditorialCard.module.css";

type EditorialTone = "neutral" | "accent" | "warn" | "danger";
type CompactEditorialTone = Exclude<EditorialTone, "accent">;

interface EditorialCardBaseProps {
  title: string;
  as?: "h1" | "h2" | "h3" | undefined;
  icon?: JSX.Element | undefined;
  detail?: JSX.Element | undefined;
  actions?: JSX.Element | undefined;
  class?: string | undefined;
  children?: JSX.Element | undefined;
}

interface EditorialSplitCardProps extends EditorialCardBaseProps {
  tone?: EditorialTone | undefined;
  status?: JSX.Element | undefined;
  aside: JSX.Element;
  asideFooter?: JSX.Element | undefined;
  asideDanger?: boolean | undefined;
}

interface EditorialCompactCardProps extends EditorialCardBaseProps {
  tone?: CompactEditorialTone | undefined;
  tag?: JSX.Element | undefined;
  badge?: JSX.Element | undefined;
  badgeDanger?: boolean | undefined;
  dismiss?: JSX.Element | undefined;
  meta?: JSX.Element | undefined;
  bodyRef?: ((el: HTMLDivElement) => void) | undefined;
  bodyClass?: string | undefined;
}

const alertRole = (tone: EditorialTone | undefined) => (tone === "danger" ? "alert" : undefined);

export function EditorialSplitCard(props: EditorialSplitCardProps) {
  const titleId = createUniqueId();
  const Heading = dynamic(() => props.as ?? "h2");
  return (
    <section
      class={`${styles.card} ${styles.split} ${props.class ?? ""}`}
      data-editorial-card=""
      data-tone={props.tone ?? "neutral"}
      aria-labelledby={titleId}
    >
      <div class={styles.columns}>
        <div class={styles.lead}>
          <Show when={props.icon}>{(icon) => <span class={styles.well}>{icon()}</span>}</Show>
          {props.status}
          <div class={styles.message} role={alertRole(props.tone)}>
            <Heading id={titleId} class={styles.title}>
              {props.title}
            </Heading>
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
        <Show
          when={props.asideFooter}
          fallback={
            <div
              class={styles.aside}
              data-tone={props.asideDanger ? "danger" : (props.tone ?? "neutral")}
            >
              {props.aside}
            </div>
          }
        >
          {(footer) => (
            <div class={styles.asideColumn}>
              <div
                class={styles.aside}
                data-tone={props.asideDanger ? "danger" : (props.tone ?? "neutral")}
              >
                {props.aside}
              </div>
              <div class={styles.asideFooter}>{footer()}</div>
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}

export function EditorialCompactCard(props: EditorialCompactCardProps) {
  const titleId = createUniqueId();
  const meta = createMemo(() => props.meta);
  const actions = createMemo(() => props.actions);
  const Heading = dynamic(() => props.as ?? "h2");
  return (
    <section
      class={`${styles.card} ${styles.compact} ${props.class ?? ""}`}
      data-editorial-card=""
      data-tone={props.tone ?? "neutral"}
      aria-labelledby={titleId}
    >
      <div ref={props.bodyRef} class={`${styles.body} ${props.bodyClass ?? ""}`}>
        <div class={styles.header}>
          <Show when={props.icon}>{(icon) => <span class={styles.well}>{icon()}</span>}</Show>
          <div class={styles.message} role={alertRole(props.tone)}>
            <div class={styles.titleRow}>
              <div class={styles.titleGroup}>
                <Heading id={titleId} class={styles.title}>
                  {props.title}
                </Heading>
                <Show when={props.tag}>{props.tag}</Show>
              </div>
              <Show when={props.badge}>
                {(badge) => (
                  <Pill
                    size="sm"
                    tone={props.badgeDanger ? "danger" : "neutral"}
                    class={styles.badge}
                  >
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
  tone?: "success" | "danger";
  live?: boolean;
  children: JSX.Element;
}) {
  return (
    <span class={styles.status}>
      <span class={styles.statusSlot}>
        <Show when={props.live} fallback={<StatusDot tone={props.tone ?? "neutral"} />}>
          <StatusDot pulse="live" />
        </Show>
      </span>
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
      <For keyed={false} each={props.points}>
        {(point) => (
          <li class={styles.point}>
            <Show when={point().icon}>
              {(icon) => {
                const Icon = dynamic(icon);
                return (
                  <Icon
                    size={16}
                    strokeWidth={1.85}
                    class={styles.pointIcon ?? ""}
                    aria-hidden="true"
                  />
                );
              }}
            </Show>
            <span class={styles.pointText}>
              <span class={styles.pointTitle}>{point().title}</span>
              <Show when={point().detail}>
                <span class={styles.pointDetail}>{point().detail}</span>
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
        <For keyed={false} each={props.steps}>
          {(step) => (
            <li class={styles.step}>
              <span class={styles.pointText}>
                <Show when={step().title}>
                  <span class={styles.pointTitle}>{step().title}</span>
                </Show>
                <span>{step().detail}</span>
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
  class?: string | undefined;
  children: JSX.Element;
}) {
  return (
    <div ref={props.ref} class={`${list.groupCard} ${styles.list} ${props.class ?? ""}`}>
      {props.children}
    </div>
  );
}

export function EditorialCommand(props: { command: string; label?: string }) {
  return (
    <div class={styles.commandBlock}>
      <Show when={props.label}>
        <span class={styles.commandLabel}>{props.label}</span>
      </Show>
      <div class={styles.command}>
        <code class={styles.code} data-selectable="true" translate="no">
          {props.command}
        </code>
        <CopyButton
          text={props.command}
          copyKey={props.command}
          label={t("common.actions.copy")}
          aria-label={t("ui.editorialCard.copyCommandAria", { command: props.command })}
        />
      </div>
    </div>
  );
}
