import {
  createEffect,
  createMemo,
  createSignal,
  omit,
  onCleanup,
  onFlush,
  Show,
  untrack,
} from "solid-js";
import { observeSize } from "../../lib/motion/observeSize";
import { Portal } from "@solidjs/web";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { cancelHoverGlidesWithin } from "../../lib/motion/hoverGlide";
import { ownedRef } from "../../lib/ownedRef";
import { focusFirstMenuItem } from "../../lib/interaction/menuKeys";
import { createOpenSession } from "../../lib/interaction/openSession";
import { hasAnyHover, isCoarsePointer, prefersReducedMotion } from "../../lib/platform/media";
import { isImeKeyEvent, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import {
  attachOverlay,
  focusTarget,
  tabbableIn,
  tabLeaves,
  topModalPanel,
  type OverlayCloseReason,
} from "../../lib/interaction/overlay";
import { containsAcrossShadows } from "../../lib/interaction/dialog";
import {
  bindExitingFocus,
  canAnimate,
  createOverlayMotion,
  layeredSurfaceLayers,
  WAAPI_SAFETY_EXIT_MS,
} from "../../lib/interaction/overlayExit";
import {
  restingBox,
  type Box,
  type Place,
  type PlacementMetrics,
} from "../../lib/interaction/placement";
import { createPresence, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { SPRING_OVERLAY_IN, SPRING_OVERLAY_OUT } from "../../lib/motion/spring";
import { dismissActiveTooltips } from "../../lib/interaction/tooltip";
import {
  isEditableElement,
  getSafeTopInset,
  getVisualViewportBounds,
  onVisualViewportResize,
} from "../../lib/platform/viewport";
import type { OverlayProps } from "./Dialog";
import styles from "./Overlay.module.css";

const flushReflow = (_value: number) => {};

const PRESSABLE =
  'button:not(:disabled, [aria-disabled="true"]), a[href], [role="button"]:not([aria-disabled="true"])';

export interface VirtualAnchor {
  element: HTMLElement;
  rect: () => Box;
  observe?: ((schedule: () => void) => () => void) | undefined;
}

export type PopoverBackdrop = "transparent" | "dim" | "mobile-dim" | "none";

export interface PopoverProps<T> extends OverlayProps<T> {
  anchor: () => HTMLElement | VirtualAnchor | undefined;
  place: Place;
  initialFocus?: readonly string[] | undefined;
  portal?: boolean | "dialog" | undefined;
  backdrop?: PopoverBackdrop | undefined;
  instantOpen?: boolean | undefined;
}

function toVirtualAnchor(anchor: HTMLElement | VirtualAnchor | undefined): VirtualAnchor | null {
  if (!anchor) return null;
  if ("rect" in anchor) return anchor;
  return {
    element: anchor,
    rect: () => {
      const { width, height } = getComputedStyle(anchor);
      return restingBox(anchor.getBoundingClientRect(), {
        width: Number.parseFloat(width),
        height: Number.parseFloat(height),
      });
    },
  };
}

function containingFrame(container: Element | null): DOMRect {
  if (!container) return new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  const rect = container.getBoundingClientRect();
  return new DOMRect(
    rect.left + container.clientLeft,
    rect.top + container.clientTop,
    container.clientWidth,
    container.clientHeight,
  );
}

function findMain(panel: HTMLElement, anchor: VirtualAnchor): HTMLElement | null {
  return panel.closest("main") ?? anchor.element.closest("main");
}

function clippingTop(panel: HTMLElement, anchor: VirtualAnchor, main: HTMLElement | null): number {
  let top = -Infinity;
  for (let el = panel.parentElement; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === "visible") continue;
    top = Math.max(top, el.getBoundingClientRect().top + el.clientTop);
  }
  const bar = main?.querySelector<HTMLElement>("[data-popover-clip-top]");
  if (bar && !bar.contains(panel) && !bar.contains(anchor.element)) {
    top = Math.max(top, bar.getBoundingClientRect().bottom);
  }
  return top;
}

function measure(
  panel: HTMLElement,
  anchor: VirtualAnchor,
  container: Element | null,
  main: HTMLElement | null,
): PlacementMetrics {
  const frame = containingFrame(container);
  const relative = ({ left, top, width, height }: Box): Box => ({
    left: left - frame.left,
    top: top - frame.top,
    width,
    height,
  });
  const mainRect = main?.getBoundingClientRect();
  return {
    anchor: relative(anchor.rect()),
    panel: { left: panel.offsetLeft, width: panel.offsetWidth, height: panel.offsetHeight },
    bounds: { width: frame.width, height: frame.height },
    viewport: relative(getVisualViewportBounds()),
    safeTop: getSafeTopInset(),
    clipTop: clippingTop(panel, anchor, main) - frame.top,
    ...(mainRect && mainRect.width > 0 && mainRect.height > 0 ? { main: relative(mainRect) } : {}),
  };
}

function bindPlacement(panel: HTMLElement, anchor: VirtualAnchor, place: Place): () => void {
  const apply = () => {
    const container = panel.offsetParent;
    const main = findMain(panel, anchor);
    const metrics = measure(panel, anchor, container, main);
    const { left, top, bottom, height, maxHeight, maxWidth, shift, origin } = place(metrics);
    const px = (value: number | undefined) => (value === undefined ? "" : `${value}px`);
    panel.style.left = px(left);
    panel.style.top = px(top);
    panel.style.bottom = px(bottom);
    panel.style.height = px(height);
    panel.style.maxHeight = px(maxHeight);
    panel.style.maxWidth = px(maxWidth);
    panel.style.setProperty("--popover-shift", px(shift));
    panel.style.setProperty("--popover-origin", origin ?? "");
    return { container, main, size: metrics.panel };
  };

  let raf = 0;
  const schedule = () => {
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      apply();
    });
  };
  const onScroll = (e: Event) => {
    if (e.target instanceof Node && e.target.contains(anchor.element)) schedule();
  };

  const { container, main, size } = apply();
  let initial = true;
  const resizes = observeSize(
    [],
    (entries = []) => {
      if (initial) {
        initial = false;
        const box = entries.find((entry) => entry.target === panel)?.borderBoxSize[0];
        if (
          box &&
          Math.round(box.inlineSize) === size.width &&
          Math.round(box.blockSize) === size.height
        )
          return;
      }
      schedule();
    },
    { immediate: false },
  );
  resizes.observe(panel, { box: "border-box" });
  if (container) resizes.observe(container);
  if (main && main !== container) resizes.observe(main);
  const row = anchor.element.parentElement;
  const observeRow = () => {
    for (const el of row?.children ?? []) resizes.observe(el);
  };
  observeRow();
  const rowChanges = new MutationObserver(observeRow);
  if (row) rowChanges.observe(row, { childList: true });
  const stopAnchor = anchor.observe?.(schedule);

  const vv = window.visualViewport;
  window.addEventListener("resize", schedule);
  document.addEventListener("scroll", onScroll, true);
  const stopViewport = onVisualViewportResize(schedule);
  vv?.addEventListener("scroll", schedule);
  return () => {
    cancelAnimationFrame(raf);
    stopAnchor?.();
    rowChanges.disconnect();
    resizes();
    window.removeEventListener("resize", schedule);
    document.removeEventListener("scroll", onScroll, true);
    stopViewport();
    vv?.removeEventListener("scroll", schedule);
  };
}

export function Popover<T>(props: PopoverProps<T>) {
  const rest = omit(
    props,
    "when",
    "anchor",
    "onClose",
    "place",
    "returnFocus",
    "initialFocus",
    "portal",
    "backdrop",
    "motion",
    "byKeyboard",
    "instantOpen",
    "children",
    "class",
  );
  const backdropKind = (): PopoverBackdrop => props.backdrop ?? "transparent";
  const absorbs = () => backdropKind() !== "none";
  const session = createOpenSession<T>(() => props.when);

  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [placed, setPlaced] = createSignal(false);
  const [pointerOpen, setPointerOpen] = createSignal(false);
  let glassEl: HTMLSpanElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  let rimEl: HTMLSpanElement | undefined;
  const popoverMotion = createOverlayMotion();
  let hasEntered = false;
  let pendingRestore: (() => void) | null = null;
  let restoreFrame = 0;
  let restoreToken = 0;
  let restoreMode: "frame" | "press" | "now" | "none" = "frame";
  let restoreAfterPress = false;

  const usesWaapiExit = () =>
    canAnimate(untrack(panel)) &&
    !prefersReducedMotion() &&
    untrack(() => props.motion) !== "none" &&
    hasEntered;

  const [shown, setShown] = createSignal(untrack(session.isOpen));
  const presence = createPresence(shown, () =>
    !hasEntered || prefersReducedMotion() || untrack(() => props.motion) === "none"
      ? 0
      : usesWaapiExit()
        ? WAAPI_SAFETY_EXIT_MS
        : PRESENCE_EXIT_MS,
  );

  const cancelRestore = () => {
    restoreToken++;
    cancelAnimationFrame(restoreFrame);
    restoreFrame = 0;
    restoreAfterPress = false;
    pendingRestore = null;
  };

  const flushRestore = () => {
    const run = pendingRestore;
    cancelRestore();
    run?.();
  };

  const blurInside = () => {
    const el = untrack(panel);
    const active = document.activeElement;
    if (el && active instanceof HTMLElement && el.contains(active)) {
      active.blur();
    }
  };

  const anchorElement = () => toVirtualAnchor(untrack(() => props.anchor()))?.element;

  const host = createMemo<HTMLElement | undefined>((last) => {
    const portal = props.portal;
    if (!portal) return undefined;
    if (!session.isOpen()) return last;
    const dialog =
      portal === "dialog" ? anchorElement()?.closest<HTMLElement>('[role="dialog"]') : null;
    return dialog ?? document.body;
  });

  const anchorOwns = (target: Node) => {
    const anchor = anchorElement();
    if (!anchor) return false;
    const labels = "labels" in anchor && anchor.labels instanceof NodeList ? anchor.labels : [];
    return anchor.contains(target) || [...labels].some((label) => label.contains(target));
  };

  const returnOrigin = () =>
    untrack(() => (props.returnFocus ? props.returnFocus() : props.anchor())) ?? undefined;
  const originElement = (origin: HTMLElement | VirtualAnchor | undefined) =>
    origin && "rect" in origin ? origin.element : origin;
  const returnTarget = () => originElement(returnOrigin());

  const restoreFocus = (target: HTMLElement | undefined, byKeyboard: boolean) => {
    const active = document.activeElement;
    const modal = topModalPanel();
    const resting = !active || active === document.body || active === modal;
    if (!resting && !untrack(panel)?.contains(active)) return;
    if (!target?.isConnected) return;
    if (modal && !modal.contains(target)) return;
    if (isCoarsePointer() && !byKeyboard && isEditableElement(target)) return;
    target.focus({ preventScroll: true });
  };

  let focusedInside = false;
  let pressingInside = false;
  let lostFocusDuringPress = false;
  let pressedControl: HTMLElement | null = null;
  let keyboardAction = false;
  let closeByKeyboard = false;
  let pointerDismiss = false;
  let closeToken = 0;
  let reconcileFrame = 0;
  let backdropPressed = false;

  const close = (reason: OverlayCloseReason, pressed?: Element) => {
    if (!untrack(session.isOpen)) return;
    const token = ++closeToken;
    const target = returnTarget();
    closeByKeyboard = reason === "escape";
    pointerDismiss = Boolean(pressed);
    if (reason === "escape") restoreMode = "now";
    else if (pressed) restoreMode = pressed.closest(PRESSABLE) ? "none" : "press";
    props.onClose(reason);
    onFlush(() => {
      if (token !== closeToken) return;
      if (reason === "escape" && !untrack(session.isOpen)) {
        cancelRestore();
        restoreFocus(target, true);
      }
      restoreMode = "frame";
      closeByKeyboard = false;
      pointerDismiss = false;
    });
  };

  const movePastExiting = (
    panelEl: HTMLElement,
    active: HTMLElement | SVGElement | null,
    shiftKey: boolean,
    force = false,
  ): boolean => {
    const scope = topModalPanel() ?? document.body;
    const inExiting = (node: Node | null | undefined) =>
      Boolean(node && containsAcrossShadows(panelEl, node));
    const all: (HTMLElement | SVGElement)[] = tabbableIn(scope, { includeAriaHidden: true });
    const idx = active ? all.indexOf(active) : -1;
    const nextInAll = idx >= 0 ? all[idx + (shiftKey ? -1 : 1)] : undefined;
    if (!force && !inExiting(active) && !inExiting(nextInAll)) return false;
    const stops = all.filter((el) => !inExiting(el) && !el.closest('[aria-hidden="true"]'));
    if (stops.length === 0) {
      if (inExiting(active)) active?.blur();
      return true;
    }
    const curStopIdx = active ? stops.indexOf(active) : -1;
    if (curStopIdx >= 0) {
      const targetIdx = curStopIdx + (shiftKey ? -1 : 1);
      const wrapped = (targetIdx + stops.length) % stops.length;
      stops[wrapped]?.focus({ preventScroll: true });
    } else {
      (shiftKey ? stops.at(-1) : stops[0])?.focus({ preventScroll: true });
    }
    return true;
  };

  const leaveByTab = (e: KeyboardEvent) => {
    if (
      e.key !== "Tab" ||
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    )
      return;
    const el = untrack(panel);
    if (!el || !tabLeaves(el, e.shiftKey)) return;
    const anchor = anchorElement();
    const target =
      anchor?.isConnected && anchor.tabIndex >= 0 && !anchor.matches(":disabled")
        ? anchor
        : returnTarget();
    restoreMode = "none";
    close("dismiss");
    restoreMode = "none";
    cancelRestore();
    if (target?.isConnected && !target.matches(":disabled")) {
      target.focus({ preventScroll: true });
    }
    if (e.shiftKey && document.activeElement === target) {
      e.preventDefault();
      return;
    }
    if (movePastExiting(el, focusTarget(document.activeElement), e.shiftKey, true)) {
      e.preventDefault();
    }
  };

  const leaveByFocus = (e: FocusEvent) => {
    const next = e.relatedTarget;
    if (pressingInside) {
      if (next instanceof Node && !untrack(panel)?.contains(next)) lostFocusDuringPress = true;
      return;
    }
    if (!(next instanceof Node) || untrack(panel)?.contains(next)) return;
    const fromPanel = e.currentTarget === untrack(panel);
    if (!fromPanel && anchorOwns(next)) return;
    focusedInside = false;
    close("dismiss");
  };

  createEffect(session.isOpen, (open) => {
    backdropPressed = false;
    if (open) {
      closeToken++;
      cancelRestore();
    } else if (untrack(presence.mounted)) {
      const panelEl = untrack(panel);
      if (panelEl) cancelHoverGlidesWithin(panelEl);
      dismissActiveTooltips();
      blurInside();
    }
    setShown(open);
  });

  createEffect(
    () => [presence.mounted(), presence.visible(), placed()] as const,
    ([mounted, visible, isPlaced]) => {
      if (!mounted) {
        hasEntered = false;
        if (!restoreAfterPress) flushRestore();
      } else if (visible && isPlaced) {
        hasEntered = true;
      }
    },
  );

  createEffect(session.isOpen, (open) => {
    if (!open) return undefined;
    focusedInside = false;
    keyboardAction = false;
    const byKeyboard = untrack(() => props.byKeyboard);
    const openedByKbd = Boolean(byKeyboard);
    setPointerOpen(byKeyboard === false);
    const origin = returnOrigin();
    const anchor = anchorElement();
    const initialFocus = untrack(() => props.initialFocus);
    const stopInitialFocus = initialFocus
      ? focusFirstMenuItem(
          () => untrack(panel),
          (() => {
            const target = originElement(origin);
            return target && target !== anchor ? [anchor, target] : anchor;
          })(),
          undefined,
          initialFocus,
        )
      : undefined;
    anchor?.addEventListener("focusout", leaveByFocus);
    const removeOverlay = attachOverlay({
      modal: false,
      absorbs: untrack(absorbs),
      contains: (target) => untrack(panel)?.contains(target) || anchorOwns(target),
      panel: () => untrack(panel),
      opener: () => {
        const currentAnchor = anchorElement();
        return currentAnchor && currentAnchor.tabIndex >= 0
          ? currentAnchor
          : (returnTarget() ?? currentAnchor);
      },
      onClose: close,
    });
    return () => {
      stopInitialFocus?.();
      removeOverlay();
      anchor?.removeEventListener("focusout", leaveByFocus);
      const shouldRestore = focusedInside;
      const restoreByKeyboard =
        closeByKeyboard || keyboardAction || (openedByKbd && !pointerDismiss && !pressingInside);
      const mode = restoreMode;
      focusedInside = false;
      keyboardAction = false;
      restoreMode = "frame";
      closeByKeyboard = false;
      pointerDismiss = false;
      const target = originElement(origin);
      blurInside();
      if (!shouldRestore || mode === "none") return;
      cancelRestore();
      if (mode === "now") {
        restoreFocus(target, restoreByKeyboard);
      } else {
        pendingRestore = () => restoreFocus(target, restoreByKeyboard);
        restoreAfterPress = mode === "press";
        if (!restoreAfterPress) {
          const token = restoreToken;
          queueMicrotask(() => {
            if (restoreToken === token) flushRestore();
          });
        }
        restoreFrame = requestAnimationFrame(flushRestore);
      }
    };
  });

  createEffect(
    () => (presence.exiting() ? panel() : undefined),
    (panelEl) => {
      if (!panelEl) return undefined;
      return bindExitingFocus(panelEl, (e) => {
        flushRestore();
        if (movePastExiting(panelEl, focusTarget(document.activeElement), e.shiftKey)) {
          e.preventDefault();
        }
      });
    },
  );

  createEffect(
    () => {
      const el = panel();
      if (!el || !session.isOpen()) return null;
      return { el, anchor: props.anchor(), place: props.place };
    },
    (target) => {
      if (!target) return undefined;
      const anchor = toVirtualAnchor(target.anchor);
      const stopPlacement = anchor ? bindPlacement(target.el, anchor, target.place) : undefined;
      if (typeof target.el.animate !== "function" && untrack(() => props.motion) !== "none") {
        flushReflow(target.el.offsetHeight);
      }
      setPlaced(true);
      return stopPlacement;
    },
  );

  createEffect(
    () => ({
      isMounted: presence.mounted(),
      open: presence.visible() && placed(),
      panelEl: panel(),
      motion: props.motion,
    }),
    ({ isMounted, open, panelEl, motion }) => {
      const instantOpen = Boolean(untrack(() => props.instantOpen));
      popoverMotion.sync({
        mounted: isMounted,
        open,
        panelEl,
        reduced: prefersReducedMotion() || motion === "none",
        exiting: untrack(presence.exiting),
        hasEntered,
        instantOpen,
        preset: open ? SPRING_OVERLAY_IN : SPRING_OVERLAY_OUT,
        isSessionOpen: () => untrack(session.isOpen),
        onExitRest: presence.finishExit,
        buildLayers: (el) => {
          const rawShift = Number.parseFloat(el.style.getPropertyValue("--popover-shift"));
          const shift = Number.isFinite(rawShift) ? rawShift : 4;
          return layeredSurfaceLayers({
            panelEl: el,
            panelPose: instantOpen
              ? undefined
              : ([p = 0]) => {
                  const ty = (1 - p) * shift;
                  const scale = 0.97 + p * 0.03;
                  return {
                    transform: `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
                  };
                },
            opacityEls: [glassEl, bodyEl, hasAnyHover() ? rimEl : undefined],
          });
        },
      });
    },
  );

  onCleanup(() => {
    popoverMotion.stop();
    cancelRestore();
  });

  const view = () => {
    const panelRef = ownedRef<HTMLDivElement>((el) => {
      setPanel(el);
      const cancelReconcile = () => {
        cancelAnimationFrame(reconcileFrame);
        reconcileFrame = 0;
      };
      const startPress = (e: MouseEvent) => {
        cancelReconcile();
        backdropPressed = false;
        pressingInside = true;
        keyboardAction = false;
        lostFocusDuringPress = false;
        const target = e.target instanceof Element ? e.target : null;
        pressedControl =
          target?.closest<HTMLElement>("button, [role='menuitem'], [tabindex]") ?? null;
      };
      const onDocumentKeyDown = (e: KeyboardEvent) => {
        if (isImeKeyEvent(e)) return;
        setPointerOpen(false);
      };
      const onPanelKeyDown = (e: KeyboardEvent) => {
        if (isImeKeyEvent(e)) return;
        if (e.key === "Enter" || e.key === " ") keyboardAction = true;
      };
      const onPanelClick = (e: MouseEvent) => {
        keyboardAction = isKeyboardActivation(e);
      };
      const finishPress = (e: MouseEvent, cancelled: boolean) => {
        if (!pressingInside) return;
        pressingInside = false;
        const lost = lostFocusDuringPress;
        const control = pressedControl;
        lostFocusDuringPress = false;
        pressedControl = null;
        if (!lost) return;
        const endedInside = !cancelled && e.target instanceof Node && el.contains(e.target);
        cancelReconcile();
        reconcileFrame = requestAnimationFrame(() => {
          reconcileFrame = 0;
          if (!untrack(session.isOpen) || untrack(panel) !== el) return;
          const active = document.activeElement;
          if (active instanceof Node && (el.contains(active) || anchorOwns(active))) return;
          if (!endedInside) {
            focusedInside = false;
            close("dismiss");
            return;
          }
          if (
            control &&
            control.isConnected &&
            el.contains(control) &&
            !control.matches(":disabled")
          ) {
            control.focus({ preventScroll: true });
          } else {
            (tabbableIn(el).at(0) ?? anchorElement())?.focus({ preventScroll: true });
          }
        });
      };
      const onPressEnd = (e: MouseEvent) => finishPress(e, false);
      const onPointerCancel = (e: PointerEvent) => finishPress(e, true);
      const onFocusIn = () => {
        focusedInside = true;
      };
      el.addEventListener("pointerdown", startPress, true);
      el.addEventListener("mousedown", startPress, true);
      el.addEventListener("keydown", onPanelKeyDown, true);
      el.addEventListener("click", onPanelClick, true);
      el.addEventListener("keydown", leaveByTab);
      el.addEventListener("focusout", leaveByFocus);
      el.addEventListener("focusin", onFocusIn);
      document.addEventListener("keydown", onDocumentKeyDown, true);
      document.addEventListener("pointerup", onPressEnd, true);
      document.addEventListener("mouseup", onPressEnd, true);
      document.addEventListener("pointercancel", onPointerCancel, true);
      return () => {
        cancelReconcile();
        pressingInside = false;
        lostFocusDuringPress = false;
        pressedControl = null;
        el.removeEventListener("pointerdown", startPress, true);
        el.removeEventListener("mousedown", startPress, true);
        el.removeEventListener("keydown", onPanelKeyDown, true);
        el.removeEventListener("click", onPanelClick, true);
        el.removeEventListener("keydown", leaveByTab);
        el.removeEventListener("focusout", leaveByFocus);
        el.removeEventListener("focusin", onFocusIn);
        document.removeEventListener("keydown", onDocumentKeyDown, true);
        document.removeEventListener("pointerup", onPressEnd, true);
        document.removeEventListener("mouseup", onPressEnd, true);
        document.removeEventListener("pointercancel", onPointerCancel, true);
        setPanel(undefined);
        setPlaced(false);
      };
    });
    const glassRef = ownedRef<HTMLSpanElement>((el) => {
      glassEl = el;
      return () => {
        if (glassEl === el) glassEl = undefined;
      };
    });
    const bodyRef = ownedRef<HTMLDivElement>((el) => {
      bodyEl = el;
      return () => {
        if (bodyEl === el) bodyEl = undefined;
      };
    });
    const rimMountRef = ownedRef<HTMLSpanElement>((el) => {
      rimEl = el;
      return () => {
        if (rimEl === el) rimEl = undefined;
      };
    });
    const rimSheenRef = glassSheenRef({ spot: true });
    const backdropRef = ownedRef<HTMLDivElement>((el) => {
      const onPointerDown = (e: Event) => {
        e.stopPropagation();
        const mouse = e instanceof MouseEvent;
        backdropPressed = !mouse || (e.button === 0 && !e.ctrlKey);
      };
      const onMouseDown = (e: MouseEvent) => {
        e.stopPropagation();
        if (e.button === 0 && !e.ctrlKey) e.preventDefault();
      };
      const onPointerCancel = (e: Event) => {
        e.stopPropagation();
        backdropPressed = false;
      };
      const onClick = (e: MouseEvent) => {
        e.stopPropagation();
        if (!backdropPressed) return;
        backdropPressed = false;
        close("dismiss", el);
      };
      const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        backdropPressed = false;
        close("dismiss", el);
      };
      el.addEventListener("pointerdown", onPointerDown);
      el.addEventListener("mousedown", onMouseDown);
      el.addEventListener("pointercancel", onPointerCancel);
      el.addEventListener("click", onClick);
      el.addEventListener("contextmenu", onContextMenu);
      return () => {
        backdropPressed = false;
        el.removeEventListener("pointerdown", onPointerDown);
        el.removeEventListener("mousedown", onMouseDown);
        el.removeEventListener("pointercancel", onPointerCancel);
        el.removeEventListener("click", onClick);
        el.removeEventListener("contextmenu", onContextMenu);
      };
    });

    return (
      <>
        <Show when={absorbs()}>
          <div
            ref={backdropRef}
            class={[
              styles.backdrop,
              host() && host() !== document.body && styles.backdropDialog,
              backdropKind() === "dim" && styles.backdropDim,
              backdropKind() === "mobile-dim" && styles.backdropMobileDim,
            ]}
            aria-hidden="true"
            data-popover-backdrop=""
            data-gesture-ignore=""
            data-backdrop-scrim={
              backdropKind() === "dim" || backdropKind() === "mobile-dim"
                ? backdropKind()
                : undefined
            }
            data-state={presence.visible() && placed() ? "open" : "closed"}
            data-active={session.isOpen() ? "true" : undefined}
            data-motion={props.motion}
          />
        </Show>
        <div
          {...rest}
          ref={panelRef}
          class={[
            styles.popover,
            host() === document.body && styles.popoverFixed,
            absorbs() && styles.popoverAbsorbing,
            props.class,
          ]}
          data-popover=""
          data-pointer-open={pointerOpen() ? "true" : undefined}
          data-motion={props.motion}
          data-instant-open={props.instantOpen ? "" : undefined}
          data-popover-exiting={presence.exiting() ? "true" : undefined}
          data-state={presence.visible() && placed() ? "open" : "closed"}
          aria-hidden={presence.exiting() ? "true" : undefined}
        >
          <span ref={glassRef} class={styles.popoverGlass} aria-hidden="true" />
          <div ref={bodyRef} class={styles.popoverBody}>
            <Show when={session.id()} keyed>
              {(_session) => props.children(session.value)}
            </Show>
          </div>
          <span ref={[rimMountRef, rimSheenRef]} class={styles.popoverRim} aria-hidden="true" />
        </div>
      </>
    );
  };

  return (
    <Show when={presence.mounted()}>
      <Show when={host()} fallback={view()}>
        {(mount) => <Portal mount={mount()}>{view()}</Portal>}
      </Show>
    </Show>
  );
}
