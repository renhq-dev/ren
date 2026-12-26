import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
  splitProps,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js";
import { Portal } from "solid-js/web";
import { glassSheen } from "../../lib/motion/glassSheen";
import { cancelHoverGlidesWithin } from "../../lib/motion/hoverGlide";
import { focusFirstMenuItem } from "../../lib/interaction/menuKeys";
import { createOpenSession } from "../../lib/interaction/openSession";
import { isCoarsePointer, prefersReducedMotion } from "../../lib/platform/media";
import { isImeKeyEvent, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import {
  bindOverlay,
  tabbableIn,
  tabLeaves,
  topModalPanel,
  type OverlayCloseReason,
} from "../../lib/interaction/overlay";
import { containsAcrossShadows } from "../../lib/interaction/dialog";
import {
  bindExitingFocus,
  canAnimate,
  setGliding,
  WAAPI_SAFETY_EXIT_MS,
} from "../../lib/interaction/overlayExit";
import {
  restingBox,
  type Box,
  type Place,
  type PlacementMetrics,
} from "../../lib/interaction/placement";
import { createPresenceController, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import {
  createSpringSlot,
  playOverlaySpring,
  SPRING_OVERLAY_IN,
  SPRING_OVERLAY_OUT,
  type SpringLayer,
} from "../../lib/motion/spring";
import { dismissActiveTooltips } from "../../lib/interaction/tooltip";
import {
  isEditableElement,
  getSafeTopInset,
  getVisualViewportBounds,
  onVisualViewportResize,
} from "../../lib/platform/viewport";
import styles from "./Overlay.module.css";

const flushReflow = (_value: number) => {};

const PRESSABLE =
  'button:not(:disabled, [aria-disabled="true"]), a[href], [role="button"]:not([aria-disabled="true"])';

export interface VirtualAnchor {
  element: HTMLElement;
  rect: () => Box;
}

export interface PopoverProps<T> extends Omit<
  JSX.HTMLAttributes<HTMLDivElement>,
  "children" | "onClose" | "ref" | "style"
> {
  when: T | null | undefined | false;
  anchor: () => HTMLElement | VirtualAnchor | undefined;
  onClose: (reason: OverlayCloseReason) => void;
  place: Place;
  returnFocus?: (() => HTMLElement | null | undefined) | undefined;
  initialFocus?: readonly string[] | undefined;
  portal?: boolean | "dialog" | undefined;
  motion?: "none" | undefined;
  byKeyboard?: boolean | undefined;
  instantOpen?: boolean | undefined;
  children: (value: Accessor<T>) => JSX.Element;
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

function bindPlacement(panel: HTMLElement, anchor: VirtualAnchor, place: Place): void {
  const apply = () => {
    const container = panel.offsetParent;
    const main = findMain(panel, anchor);
    const { left, top, bottom, height, maxHeight, maxWidth, shift, origin } = place(
      measure(panel, anchor, container, main),
    );
    const px = (value: number | undefined) => (value === undefined ? "" : `${value}px`);
    panel.style.left = px(left);
    panel.style.top = px(top);
    panel.style.bottom = px(bottom);
    panel.style.height = px(height);
    panel.style.maxHeight = px(maxHeight);
    panel.style.maxWidth = px(maxWidth);
    panel.style.setProperty("--popover-shift", px(shift));
    panel.style.setProperty("--popover-origin", origin ?? "");
    return { container, main };
  };

  let raf = 0;
  const schedule = () => {
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      apply();
    });
  };
  const onScroll = (e: Event) => {
    if ((e.target as Node).contains(anchor.element)) schedule();
  };

  const { container, main } = apply();

  const resizes = new ResizeObserver(apply);
  resizes.observe(panel);
  if (container) resizes.observe(container);
  if (main && main !== container) resizes.observe(main);
  const row = anchor.element.parentElement;
  const observeRow = () => {
    for (const el of row?.children ?? []) resizes.observe(el);
  };
  observeRow();
  const rowChanges = new MutationObserver(observeRow);
  if (row) rowChanges.observe(row, { childList: true });

  const vv = window.visualViewport;
  window.addEventListener("resize", schedule);
  document.addEventListener("scroll", onScroll, true);
  const stopViewport = onVisualViewportResize(schedule);
  vv?.addEventListener("scroll", schedule);
  onCleanup(() => {
    cancelAnimationFrame(raf);
    rowChanges.disconnect();
    resizes.disconnect();
    window.removeEventListener("resize", schedule);
    document.removeEventListener("scroll", onScroll, true);
    stopViewport();
    vv?.removeEventListener("scroll", schedule);
  });
}

export function Popover<T>(props: PopoverProps<T>) {
  const [local, rest] = splitProps(props, [
    "when",
    "anchor",
    "onClose",
    "place",
    "returnFocus",
    "initialFocus",
    "portal",
    "motion",
    "byKeyboard",
    "instantOpen",
    "children",
    "class",
  ]);
  const session = createOpenSession<T>(() => local.when);
  const presence = createPresenceController(untrack(session.isOpen));
  onCleanup(presence.dispose);
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [placed, setPlaced] = createSignal(false);
  let glassEl: HTMLSpanElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  let rimEl: HTMLSpanElement | undefined;
  const popoverMotion = createSpringSlot();
  let popoverGlidingEls: (HTMLElement | undefined)[] = [];
  let hasEntered = false;
  let pendingRestore: (() => void) | null = null;
  let restoreFrame = 0;
  let restoreToken = 0;
  let restoreMode: "frame" | "press" | "now" | "none" = "frame";
  let restoreAfterPress = false;

  const releaseGliding = () => {
    setGliding(popoverGlidingEls, false);
    popoverGlidingEls = [];
  };

  const stopPopoverMotion = () => {
    popoverMotion.stop();
    releaseGliding();
  };

  const usesWaapiExit = () =>
    canAnimate(untrack(panel)) &&
    !prefersReducedMotion() &&
    untrack(() => local.motion) !== "none" &&
    hasEntered;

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

  const anchorElement = () => toVirtualAnchor(untrack(local.anchor))?.element;

  const host = createMemo<HTMLElement | undefined>((last) => {
    const portal = local.portal;
    if (!portal) return undefined;
    if (!session.isOpen()) return last;
    const dialog =
      portal === "dialog" ? anchorElement()?.closest<HTMLElement>('[role="dialog"]') : null;
    return dialog ?? document.body;
  });

  const anchorOwns = (target: Node) => {
    const anchor = anchorElement();
    if (!anchor) return false;
    const labels = (anchor as Partial<HTMLButtonElement>).labels ?? [];
    return anchor.contains(target) || [...labels].some((label) => label.contains(target));
  };

  const returnOrigin = () =>
    untrack(() => (local.returnFocus ? local.returnFocus() : local.anchor())) ?? undefined;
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
  let reconcileFrame = 0;

  const close = (reason: OverlayCloseReason, pressed?: Element) => {
    if (!untrack(session.isOpen)) return;
    const target = returnTarget();
    closeByKeyboard = reason === "escape";
    pointerDismiss = Boolean(pressed);
    if (reason === "escape") restoreMode = "now";
    else if (pressed) restoreMode = pressed.closest(PRESSABLE) ? "none" : "press";
    local.onClose(reason);
    if (reason === "escape" && !untrack(session.isOpen)) {
      cancelRestore();
      restoreFocus(target, true);
    }
    restoreMode = "frame";
    closeByKeyboard = false;
    pointerDismiss = false;
  };

  const movePastExiting = (
    panelEl: HTMLElement,
    active: HTMLElement | null,
    shiftKey: boolean,
    force = false,
  ): boolean => {
    const scope = topModalPanel() ?? document.body;
    const inExiting = (node: Node | null | undefined) =>
      Boolean(node && containsAcrossShadows(panelEl, node));
    const all = tabbableIn(scope, { includeAriaHidden: true });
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
    restoreMode = "frame";
    if (untrack(session.isOpen)) return;
    cancelRestore();
    if (target?.isConnected && !target.matches(":disabled")) {
      target.focus({ preventScroll: true });
    }
    if (e.shiftKey && document.activeElement === target) {
      e.preventDefault();
      return;
    }
    if (movePastExiting(el, document.activeElement as HTMLElement | null, e.shiftKey, true)) {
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

  createEffect(() => {
    const open = session.isOpen();
    if (open) {
      cancelRestore();
    } else if (untrack(presence.mounted)) {
      const panelEl = untrack(panel);
      if (panelEl) cancelHoverGlidesWithin(panelEl);
      dismissActiveTooltips();
      blurInside();
    }
    const budget =
      !hasEntered || prefersReducedMotion() || untrack(() => local.motion) === "none"
        ? 0
        : usesWaapiExit()
          ? WAAPI_SAFETY_EXIT_MS
          : PRESENCE_EXIT_MS;
    presence.setOpen(open, budget);
  });

  createEffect(() => {
    if (!presence.mounted()) {
      hasEntered = false;
      if (!restoreAfterPress) flushRestore();
    } else if (presence.visible() && placed()) {
      hasEntered = true;
    }
  });

  createEffect(() => {
    if (!session.isOpen()) return;
    focusedInside = false;
    keyboardAction = false;
    const openedByKbd = Boolean(untrack(() => local.byKeyboard));
    const origin = returnOrigin();
    const anchor = anchorElement();
    const initialFocus = untrack(() => local.initialFocus);
    if (initialFocus) {
      const target = originElement(origin);
      const openers = target && target !== anchor ? [anchor, target] : anchor;
      onCleanup(focusFirstMenuItem(() => untrack(panel), openers, undefined, initialFocus));
    }
    anchor?.addEventListener("focusout", leaveByFocus);
    onCleanup(() => {
      anchor?.removeEventListener("focusout", leaveByFocus);
      const shouldRestore = focusedInside;
      const restoreByKeyboard =
        closeByKeyboard || keyboardAction || (openedByKbd && !pointerDismiss && !pressingInside);
      focusedInside = false;
      keyboardAction = false;
      const target = originElement(origin);
      blurInside();
      if (!shouldRestore || restoreMode === "none") return;
      cancelRestore();
      if (restoreMode === "now") {
        restoreFocus(target, restoreByKeyboard);
      } else {
        pendingRestore = () => restoreFocus(target, restoreByKeyboard);
        restoreAfterPress = restoreMode === "press";
        if (!restoreAfterPress) {
          const token = restoreToken;
          queueMicrotask(() => {
            if (restoreToken === token) flushRestore();
          });
        }
        restoreFrame = requestAnimationFrame(flushRestore);
      }
    });
    bindOverlay({
      modal: false,
      contains: (target) => untrack(panel)?.contains(target) || anchorOwns(target),
      panel: () => untrack(panel),
      opener: () => {
        const anchor = anchorElement();
        return anchor && anchor.tabIndex >= 0 ? anchor : (returnTarget() ?? anchor);
      },
      onClose: close,
    });
  });

  createEffect(() => {
    if (!presence.exiting()) return;
    const panelEl = panel();
    if (!panelEl) return;
    bindExitingFocus(panelEl, (e) => {
      flushRestore();
      if (movePastExiting(panelEl, document.activeElement as HTMLElement | null, e.shiftKey)) {
        e.preventDefault();
      }
    });
  });

  createEffect(() => {
    const el = panel();
    if (!el || !session.isOpen()) return;
    const anchor = toVirtualAnchor(local.anchor());
    if (anchor) bindPlacement(el, anchor, local.place);
    if (!canAnimate(panel()) && untrack(() => local.motion) !== "none") {
      flushReflow(el.offsetHeight);
    }
    setPlaced(true);
  });

  createEffect(() => {
    const isMounted = presence.mounted();
    const open = presence.visible() && placed();
    const panelEl = panel();
    if (!isMounted || !panelEl) {
      stopPopoverMotion();
      return;
    }
    if (prefersReducedMotion() || local.motion === "none") {
      stopPopoverMotion();
      if (!open && !untrack(session.isOpen)) presence.finishExit();
      return;
    }
    if (!canAnimate(panelEl)) {
      stopPopoverMotion();
      return;
    }
    const target = open ? 1 : 0;
    const prev = popoverMotion.current();
    if (prev?.target()[0] === target) return;
    if (!prev && !open && (!untrack(presence.exiting) || !hasEntered)) {
      if (untrack(presence.exiting)) presence.finishExit();
      return;
    }
    const instantOpen = Boolean(untrack(() => local.instantOpen));
    if (open && instantOpen) {
      stopPopoverMotion();
      return;
    }
    const preset = open ? SPRING_OVERLAY_IN : SPRING_OVERLAY_OUT;
    const opacity = ([p = 0]: readonly number[]): Keyframe => ({ opacity: p.toFixed(4) });
    const els: (HTMLElement | undefined)[] = [panelEl, glassEl, bodyEl, rimEl];
    const animLayers: SpringLayer[] = [
      { el: panelEl, pseudoElement: "::before", pose: opacity },
      { el: panelEl, pseudoElement: "::after", pose: opacity },
    ];
    if (!instantOpen) {
      const rawShift = Number.parseFloat(panelEl.style.getPropertyValue("--popover-shift"));
      const shift = Number.isFinite(rawShift) ? rawShift : 4;
      animLayers.unshift({
        el: panelEl,
        pose: ([p = 0]) => {
          const ty = (1 - p) * shift;
          const scale = 0.97 + p * 0.03;
          return { transform: `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})` };
        },
      });
    }
    for (const el of [glassEl, bodyEl, rimEl]) {
      if (el) animLayers.push({ el, pose: opacity });
    }
    playOverlaySpring({
      slot: popoverMotion,
      open,
      preset,
      launch: true,
      layers: animLayers,
      reducedMotion: prefersReducedMotion,
      onStart: () => {
        setGliding(popoverGlidingEls, false);
        popoverGlidingEls = els;
        setGliding(els, true);
      },
      onRest: () => {
        releaseGliding();
        if (!open && !untrack(session.isOpen)) presence.finishExit();
      },
    });
  });

  onCleanup(() => {
    stopPopoverMotion();
    cancelRestore();
  });

  const view = () => (
    <div
      {...rest}
      ref={(el) => {
        setPanel(el);
        const cancelReconcile = () => {
          cancelAnimationFrame(reconcileFrame);
          reconcileFrame = 0;
        };
        const startPress = (e: MouseEvent) => {
          cancelReconcile();
          pressingInside = true;
          keyboardAction = false;
          lostFocusDuringPress = false;
          const target = e.target instanceof Element ? e.target : null;
          pressedControl =
            target?.closest<HTMLElement>("button, [role='menuitem'], [tabindex]") ?? null;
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
        document.addEventListener("pointerup", onPressEnd, true);
        document.addEventListener("mouseup", onPressEnd, true);
        document.addEventListener("pointercancel", onPointerCancel, true);
        onCleanup(() => {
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
          document.removeEventListener("pointerup", onPressEnd, true);
          document.removeEventListener("mouseup", onPressEnd, true);
          document.removeEventListener("pointercancel", onPointerCancel, true);
          setPanel(undefined);
          setPlaced(false);
        });
      }}
      class={`${styles.popover} ${host() === document.body ? styles.popoverFixed : ""} ${local.class ?? ""}`}
      data-popover=""
      data-motion={local.motion}
      data-instant-open={local.instantOpen ? "" : undefined}
      data-popover-exiting={presence.exiting() ? "true" : undefined}
      data-state={presence.visible() && placed() ? "open" : "closed"}
      aria-hidden={presence.exiting() ? "true" : undefined}
    >
      <span
        ref={(el) => {
          glassEl = el;
          onCleanup(() => {
            if (glassEl === el) glassEl = undefined;
          });
        }}
        class={styles.popoverGlass}
        aria-hidden="true"
      />
      <div
        ref={(el) => {
          bodyEl = el;
          onCleanup(() => {
            if (bodyEl === el) bodyEl = undefined;
          });
        }}
        class={styles.popoverBody}
      >
        <Show when={session.id()} keyed>
          {(_session) => local.children(session.value)}
        </Show>
      </div>
      <span
        ref={(el) => {
          rimEl = el;
          glassSheen(el);
          onCleanup(() => {
            if (rimEl === el) rimEl = undefined;
          });
        }}
        class={styles.popoverRim}
        aria-hidden="true"
      />
    </div>
  );

  return (
    <Show when={presence.mounted()}>
      <Show when={host()} fallback={view()}>
        {(mount) => <Portal mount={mount()}>{view()}</Portal>}
      </Show>
    </Show>
  );
}
