import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, omit, Show } from "solid-js";
import CircleAlert from "@lucide/solid/icons/circle-exclamation-point";
import {
  createDelayedPending,
  PANE_LOADING_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
  useLoadingStart,
} from "../../lib/pending";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { isDiagnosticText } from "../../lib/errorText";
import { i18n, t } from "../../lib/i18n/runtime";
import { startupText } from "../../lib/i18n/startup";
import { createEnterPhase } from "../../lib/motion/presence";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { createSwapState } from "../../lib/motion/copyIcon";
import { bindFloatingNoticeDrag } from "../../lib/motion/gestures";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { attachScrollFade, SCROLL_FADE_SM, scrollFadeRef } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { Button } from "./Button";
import { Callout, DiagnosticBlock } from "./Callout";
import { CollapseToggle } from "./CollapseToggle";
import { Disclosure } from "./Disclosure";
import { Shimmer } from "./Shimmer";
import { Spinner, type SpinnerProps } from "./Spinner";
import styles from "./States.module.css";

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

export function NoticeAction(props: ActionProps & { danger?: boolean | undefined }) {
  const rest = omit(props, "class", "danger");
  return (
    <Button
      variant={props.danger ? "danger" : "secondary"}
      size="sm"
      class={[styles.noticeAction, props.class]}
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

interface CrashDetailsProps {
  details: string;
  bleed?: boolean | undefined;
  onClear?: (() => void) | undefined;
  clearLabel?: string | undefined;
  class?: string | undefined;
}

export function CrashDetails(props: CrashDetailsProps) {
  const [open, setOpen] = createSignal(false);
  const [copyError, setCopyError] = createKeyedSignal(
    () => props.details,
    () => "",
  );
  const copyFeedback = createCopyFeedback();
  const panelId = createUniqueId();
  const locale = createMemo(() => i18n().locale);
  const details = createMemo(() => props.details);
  const onClear = createMemo(() => props.onClear);
  const detailsLabel = createMemo(() => startupText(locale(), "startup.details"));
  const copyLabel = createMemo(() => startupText(locale(), "startup.copy"));
  const clearLabel = createMemo(() => props.clearLabel ?? t("settings.actions.clear"));
  const copied = createMemo(() => copyFeedback.isCopied("crash"));
  const preFadeRef = scrollFadeRef({ size: SCROLL_FADE_SM, focusLabel: detailsLabel });

  const handleCopy = async () => {
    setCopyError("");
    const ok = await copyFeedback
      .copy(details(), "crash", startupText(locale(), "startup.copied"))
      .catch(() => false);
    if (!ok) setCopyError(startupText(locale(), "startup.copyFailed"));
  };

  return (
    <div class={`${styles.crashDetails} ${props.class ?? ""}`}>
      <CollapseToggle
        open={open()}
        controlsId={panelId}
        bleed={Boolean(props.bleed)}
        class={styles.crashToggle}
        onToggle={() => setOpen((was) => !was)}
      >
        {detailsLabel()}
      </CollapseToggle>
      <Disclosure id={panelId} open={open()} class={styles.crashDisclosure}>
        <div class={styles.crashBody}>
          <DiagnosticBlock class={styles.crashBlock}>
            <pre ref={preFadeRef} class={styles.crashPre} data-selectable="true" translate="no">
              {details()}
            </pre>
          </DiagnosticBlock>
          <div class={styles.crashActions}>
            <Button variant="secondary" size="sm" done={copied()} onClick={() => void handleCopy()}>
              {copyLabel()}
            </Button>
            <Show when={onClear()}>
              {(clear) => (
                <Button variant="ghost" size="sm" onClick={() => clear()()}>
                  {clearLabel()}
                </Button>
              )}
            </Show>
            <span class={styles.crashStatus} role="status">
              {copyError()}
            </span>
          </div>
        </div>
      </Disclosure>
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

interface ErrorBannerProps {
  ref?: ((el: HTMLDivElement | undefined) => void) | undefined;
  messageId?: string | undefined;
  message: string | null | undefined;
  title?: string | null | undefined;
  action?: string | undefined;
  disabled?: boolean | undefined;
  dismissible?: boolean | undefined;
  class?: string | undefined;
  onAction?: ((e?: MouseEvent) => void) | undefined;
  onDismiss?: (() => void) | undefined;
}

export function ErrorBanner(props: ErrorBannerProps) {
  let bannerEl: HTMLDivElement | undefined;
  const [hidden, setHidden] = createKeyedSignal(
    () => `${props.message ?? ""}\0${props.action ?? ""}`,
    () => false,
  );
  const shown = () => (hidden() ? null : props.message);
  const actionLabel = createMemo(() => props.action);
  const hasAction = createMemo(() => Boolean(actionLabel()));
  const onAction = createMemo(() => props.onAction);
  const onDismissProp = createMemo(() => props.onDismiss);
  const dismiss = () => {
    const el = bannerEl;
    const owned = Boolean(el?.contains(document.activeElement));
    let candidates: HTMLElement[] = [];
    if (owned && el) {
      const scope =
        el.closest<HTMLElement>('[role="dialog"], form, main, aside') ??
        el.parentElement ??
        document.body;
      const inScope = focusablesInScope(scope);
      const outside = inScope.filter((node) => !el.contains(node));
      const firstInside = inScope.findIndex((node) => el.contains(node));
      const after =
        firstInside >= 0 ? inScope.slice(firstInside).filter((n) => !el.contains(n)) : [];
      const before =
        firstInside > 0
          ? inScope
              .slice(0, firstInside)
              .filter((n) => !el.contains(n))
              .reverse()
          : [];
      candidates = [...after, ...before, ...outside];
      if (scope.tabIndex >= 0 || scope.hasAttribute("tabindex")) candidates.push(scope);
    }
    setHidden(true);
    onDismissProp()?.();
    if (owned) {
      queueMicrotask(() => {
        if (!isFocusLost(el)) return;
        focusFirstAvailable(candidates, { reveal: true });
      });
    }
  };

  const onDismiss = createMemo(() => (props.dismissible || onDismissProp() ? dismiss : undefined));
  return (
    <Show when={shown()}>
      {(message) => {
        const propRef = props.ref;
        const calloutRef = ownedRef<HTMLDivElement>((el) => {
          bannerEl = el;
          propRef?.(el);
          return () => {
            if (bannerEl === el) bannerEl = undefined;
            propRef?.(undefined);
          };
        });
        return (
          <Callout
            ref={calloutRef}
            variant="banner"
            tone="danger"
            role="alert"
            class={props.class}
            action={
              hasAction() ? (
                <NoticeAction danger disabled={props.disabled} onClick={(e) => onAction()?.(e)}>
                  {actionLabel()}
                </NoticeAction>
              ) : undefined
            }
            onDismiss={onDismiss()}
          >
            <span id={props.messageId} class={styles.noticeText} data-selectable="true">
              <Show when={props.title}>
                <span class={styles.noticeTitle}>{props.title}</span>
              </Show>
              {message()}
            </span>
          </Callout>
        );
      }}
    </Show>
  );
}

interface FloatingNoticeProps {
  inline?: boolean;
  danger?: boolean | undefined;
  busy?: boolean | undefined;
  state?: "open" | "closed";
  animated?: boolean;
  inert?: boolean;
  onDismiss?: ((noticeEl?: HTMLElement) => void) | undefined;
  children: JSX.Element;
  action?: JSX.Element;
}

export function FloatingNotice(props: FloatingNoticeProps) {
  const [noticeEl, setNoticeEl] = createSignal<HTMLDivElement>();
  const [textEl, setTextEl] = createSignal<HTMLSpanElement>();
  const [textScrollable, setTextScrollable] = createSignal(false);
  const swipeable = createMemo(() => !props.inline && Boolean(props.onDismiss));
  const entered = createEnterPhase({
    mounted: () => true,
    visible: () => (props.state ?? "open") === "open",
    immediate: () => !(props.animated ?? true),
  });

  createEffect(
    () => [textEl(), swipeable(), props.children] as const,
    ([el, canSwipe]) => {
      if (!el || !canSwipe) {
        setTextScrollable(false);
        return undefined;
      }
      const sync = () => setTextScrollable(el.scrollHeight > el.clientHeight + 1);
      sync();
      if (typeof ResizeObserver !== "function") return undefined;
      const observer = new ResizeObserver(sync);
      observer.observe(el);
      return () => observer.disconnect();
    },
  );

  createEffect(
    () => (props.inline ? undefined : textEl()),
    (el) => {
      if (!el) return undefined;
      const fade = attachScrollFade(el, {
        size: SCROLL_FADE_SM,
        focusLabel: () => t("timeline.markers.notice"),
      });
      return fade.stop;
    },
  );

  createEffect(
    () => (swipeable() ? noticeEl() : undefined),
    (el) => {
      if (!el) return undefined;
      return bindFloatingNoticeDrag({
        noticeEl: el,
        canDismiss: () => !props.inert && (props.state ?? "open") === "open",
        onDismiss: () => props.onDismiss?.(el),
      });
    },
  );

  const noticeMountRef = ownedRef<HTMLDivElement>((el) => {
    setNoticeEl(el);
    return () => setNoticeEl(undefined);
  });
  const textMountRef = ownedRef<HTMLSpanElement>((el) => {
    setTextEl(el);
    return () => setTextEl(undefined);
  });
  const sheenRef = glassSheenRef();

  return (
    <div
      ref={[noticeMountRef, sheenRef]}
      class={`${styles.floating} ${props.inline ? styles.floatingInline : styles.floatingSmoked} ${props.danger ? styles.floatingDanger : ""}`}
      data-state={entered() ? "open" : "closed"}
      data-enter={(props.animated ?? true) ? "true" : undefined}
      data-floating-notice={props.inline ? undefined : ""}
      data-swipeable={swipeable() ? "true" : undefined}
      inert={props.inert}
      role={props.danger ? "alert" : "status"}
    >
      <span class={styles.floatingGlass} aria-hidden="true" />
      <span class={styles.floatingContent}>
        <Show when={props.busy}>
          <Spinner size={14} />
        </Show>
        <span
          ref={textMountRef}
          class={styles.noticeText}
          data-selectable="true"
          data-scrollable={textScrollable() ? "true" : undefined}
        >
          {props.children}
        </span>
        {props.action}
      </span>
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
