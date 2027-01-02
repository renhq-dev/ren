import type { JSX } from "@solidjs/web";
import { observeSize } from "../../lib/motion/observeSize";
import { createEffect, createMemo, createSignal, omit, Show } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { createEnterPhase } from "../../lib/motion/presence";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { bindFloatingNoticeDrag } from "../../lib/motion/gestures";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { Button } from "./Button";
import { Callout } from "./Callout";
import { Spinner } from "./Spinner";
import styles from "./Notice.module.css";

type ActionProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "title">;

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
      return observeSize([el], sync, { immediate: false });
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
      ref={noticeMountRef}
      class={`${styles.floating} ${props.inline ? styles.floatingInline : styles.floatingSmoked} ${props.danger ? styles.floatingDanger : ""}`}
      data-state={entered() ? "open" : "closed"}
      data-enter={(props.animated ?? true) ? "true" : undefined}
      data-floating-notice={props.inline ? undefined : ""}
      data-swipeable={swipeable() ? "true" : undefined}
      inert={props.inert}
      role={props.danger ? "alert" : "status"}
    >
      <span class={styles.floatingGlass} aria-hidden="true" />
      <span ref={sheenRef} class={styles.floatingRim} aria-hidden="true" />
      <span class={styles.floatingContent}>
        <Show when={props.busy}>
          <span class={styles.spinnerSlot}>
            <Spinner size={14} />
          </span>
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
