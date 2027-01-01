import type { JSX } from "@solidjs/web";
import { createMemo, omit, Show } from "solid-js";
import CircleAlert from "@lucide/solid/icons/circle-exclamation-point";
import {
  createDelayedPending,
  PANE_LOADING_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
  useLoadingStart,
} from "../../lib/pending";
import { isDiagnosticText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { createSwapState } from "../../lib/motion/copyIcon";
import { SCROLL_FADE_SM, scrollFadeRef } from "../../lib/motion/scrollFade";
import { Button } from "./Button";
import { DiagnosticBlock } from "./Callout";
import { Shimmer } from "./Shimmer";
import { Spinner, type SpinnerProps } from "./Spinner";
import styles from "./EmptyPane.module.css";

type ActionProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "title">;

export function PaneAction(props: ActionProps & { primary?: boolean }) {
  const rest = omit(props, "class", "primary");
  return (
    <Button
      variant={props.primary ? "primary" : "secondary"}
      class={[styles.paneAction, props.class]}
      {...rest}
    />
  );
}

function resumeFade(startedAt: number | undefined, delayMs: number): JSX.CSSProperties {
  const fadedMs =
    startedAt === undefined ? 0 : Math.max(0, performance.now() - startedAt - delayMs);
  return { "animation-delay": `${-fadedMs}ms` };
}

interface DelayedSpinnerProps extends Pick<SpinnerProps, "label" | "size"> {
  shown?: boolean | undefined;
}

export function DelayedSpinner(props: DelayedSpinnerProps) {
  const startedAt = useLoadingStart();
  const elapsed = createDelayedPending(
    () => props.shown === undefined,
    PANE_LOADING_DELAY_MS,
    startedAt,
  );
  const fade = resumeFade(startedAt, PANE_LOADING_DELAY_MS);
  return (
    <Show when={props.shown ?? elapsed()}>
      <span class={styles.fade} style={fade}>
        <Spinner size={props.size} label={props.label} />
      </span>
    </Show>
  );
}

interface CanvasProps {
  canvas?: boolean | undefined;
  topInset?: string | undefined;
  bottomInset?: number | undefined;
}

function canvasStyle(opts: CanvasProps): JSX.CSSProperties | undefined {
  if (!opts.canvas) return undefined;
  return {
    ...(opts.topInset ? { "--canvas-top-inset": opts.topInset } : {}),
    "--canvas-bottom-inset": `${opts.bottomInset ?? 0}px`,
  };
}

interface LoadingPaneProps extends CanvasProps {
  label: string;
  shown?: boolean | undefined;
  slow?: boolean | undefined;
  class?: string | undefined;
}

const formatSlowLabel = (label: string) =>
  label.endsWith("…") ? label : t("format.status.ellipsis", { label });

export function LoadingPane(props: LoadingPaneProps) {
  const startedAt = useLoadingStart();
  const elapsed = createDelayedPending(
    () => props.slow === undefined,
    SLOW_LOADING_DELAY_MS,
    startedAt,
  );
  const fade = resumeFade(startedAt, SLOW_LOADING_DELAY_MS);
  const slow = createMemo(() => props.shown !== false && (props.slow ?? elapsed()));
  return (
    <div
      class={`${styles.pane} ${props.canvas ? styles.canvas : ""} ${props.class ?? ""}`}
      style={canvasStyle(props)}
      aria-busy="true"
    >
      <div class={styles.spinnerAnchor}>
        <DelayedSpinner
          label={slow() ? undefined : props.label}
          size={props.canvas ? 20 : 18}
          shown={props.shown}
        />
        <Show when={slow()}>
          <div class={styles.slowSlot} style={fade}>
            <Shimmer active class={styles.slowLabel}>
              {(copy) => (
                <span class={copy ? styles.slowCrest : undefined}>
                  {formatSlowLabel(props.label)}
                </span>
              )}
            </Shimmer>
          </div>
        </Show>
      </div>
    </div>
  );
}

interface MessagePaneProps extends CanvasProps {
  title: string;
  detail?: string | null | undefined;
  icon?: JSX.Element | undefined;
  error?: boolean | undefined;
  class?: string | undefined;
  children?: JSX.Element | undefined;
}

export function MessagePane(props: MessagePaneProps) {
  const title = createMemo(() => props.title);
  const diagnostic = createMemo(() =>
    props.error && props.detail && isDiagnosticText(props.detail) ? props.detail : null,
  );
  const prose = () => (diagnostic() ? null : props.detail);
  return (
    <div
      class={`${styles.pane} ${props.canvas ? styles.canvas : ""} ${props.class ?? ""}`}
      style={canvasStyle(props)}
      role={props.error ? "alert" : "status"}
    >
      <Show
        when={props.error}
        fallback={
          <Show when={props.icon}>{(icon) => <span class={styles.icon}>{icon()}</span>}</Show>
        }
      >
        <span class={`${styles.icon} ${styles.iconError}`}>
          <CircleAlert size={18} strokeWidth={1.85} aria-hidden="true" />
        </span>
      </Show>
      <p class={styles.title}>{title()}</p>
      <Show when={prose()}>
        {(text) => (
          <p class={styles.detail} data-selectable="true">
            {text()}
          </p>
        )}
      </Show>
      <Show when={diagnostic()}>
        {(text) => {
          const diagnosticFadeRef = scrollFadeRef({ size: SCROLL_FADE_SM, focusLabel: title });
          return (
            <DiagnosticBlock class={styles.diagnostic}>
              <div class={styles.diagnosticText} ref={diagnosticFadeRef}>
                {text()}
              </div>
            </DiagnosticBlock>
          );
        }}
      </Show>
      {props.children}
    </div>
  );
}

export function InlineLoading(props: {
  label: string;
  shown?: boolean | undefined;
  class?: string | undefined;
}) {
  return (
    <div class={`${styles.inline} ${props.class ?? ""}`} aria-busy="true">
      <DelayedSpinner label={props.label} size={14} shown={props.shown} />
    </div>
  );
}

export function InlineEmpty(props: {
  class?: string | undefined;
  detail?: string | null | undefined;
  children: JSX.Element;
}) {
  return (
    <div
      class={`${styles.inline} ${props.detail ? styles.inlineStacked : ""} ${props.class ?? ""}`}
      role="status"
    >
      <Show when={props.detail} fallback={props.children}>
        {(detail) => (
          <>
            <span class={styles.inlineTitle}>{props.children}</span>
            <span class={styles.inlineDetail}>{detail()}</span>
          </>
        )}
      </Show>
    </div>
  );
}

interface BusyLabelProps {
  busy: boolean;
  label: string;
  size?: number;
  inheritColor?: boolean;
  children: JSX.Element;
}

export function BusyLabel(props: BusyLabelProps) {
  const shown = createDelayedPending(() => props.busy);
  const spinner = createSwapState(shown);
  return (
    <span class={styles.busyLabel}>
      <span
        class={`${styles.busyLabelContent} ${shown() ? styles.busyLabelHidden : ""}`}
        aria-hidden={shown() ? "true" : undefined}
      >
        {props.children}
      </span>
      <Show when={spinner.engaged()}>
        <span
          class={styles.busyLabelSpinner}
          data-shown={spinner.shown() ? "true" : "false"}
          aria-hidden={shown() ? undefined : "true"}
        >
          <Spinner
            size={props.size ?? 14}
            label={shown() ? props.label : undefined}
            inheritColor={props.inheritColor}
          />
        </span>
      </Show>
    </span>
  );
}
