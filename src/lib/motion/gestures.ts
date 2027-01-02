import { clampUnit } from "../math";
import { observeSize } from "./observeSize";
import { untrack } from "solid-js";
import { prefersReducedMotion } from "../platform/media";
import { bindAxisDrag, dragTarget, type AxisDrag, type AxisDragSurface } from "./axisDrag";
import {
  hasActiveSelection,
  invertRubberband,
  isGestureIgnored,
  isGestureLocked,
  isPointInside,
  readLiveTranslate,
  readPx,
  releaseCompletes,
  rubberband,
  translateAlong,
  visibleExtent,
} from "./gestureMath";

export const DRAWER_OVERSHOOT_LIMIT_PX = 90;
export const SHEET_OVERSHOOT_LIMIT_PX = 120;
export const NOTICE_OVERSHOOT_LIMIT_PX = 48;

const DRAWER_OPEN_RATIO = 0.3;

interface ObservedExtentOptions {
  el: HTMLElement;
  axis: "inline" | "block";
  readInset?: () => number;
  compute: (size: number, inset: number) => number;
  invalidateOnWindowResize?: boolean;
}

function createObservedExtent(options: ObservedExtentOptions) {
  const { el, axis, readInset, compute, invalidateOnWindowResize = false } = options;
  let extent = 0;
  let valid = false;
  let inset: number | null = null;

  const currentInset = () => {
    if (!readInset) return 0;
    inset ??= readInset();
    return inset;
  };

  const apply = (size: number) => {
    extent = compute(size, currentInset());
    valid = size > 0;
    return extent;
  };

  const invalidate = () => {
    valid = false;
    inset = null;
  };

  const onResize = (entries?: readonly ResizeObserverEntry[]) => {
    const entry = entries?.[0];
    const box = entry?.borderBoxSize ? entry.borderBoxSize[0] : undefined;
    const size = axis === "inline" ? box?.inlineSize : box?.blockSize;
    if (typeof size === "number" && size > 0) {
      apply(size);
      return;
    }
    const contentSize = axis === "inline" ? entry?.contentRect.width : entry?.contentRect.height;
    if (typeof contentSize === "number" && contentSize > 0) {
      apply(axis === "inline" ? el.offsetWidth : el.offsetHeight);
      return;
    }
    if (!entry) invalidate();
  };

  const stopResize = observeSize([el], onResize, { box: "border-box", immediate: false });
  if (invalidateOnWindowResize) window.addEventListener("resize", invalidate);

  return {
    read: () => {
      if (valid) return extent;
      const raw = axis === "inline" ? el.offsetWidth : el.offsetHeight;
      return apply(raw);
    },
    dispose: () => {
      stopResize();
      if (invalidateOnWindowResize) window.removeEventListener("resize", invalidate);
    },
  };
}

export interface BottomSheetDragOptions extends Pick<AxisDrag, "onCatch"> {
  sheetEl: HTMLElement;
  scrimEl?: HTMLElement | undefined;
  getScrimEl?: (() => HTMLElement | undefined) | undefined;
  isOpen?: (() => boolean) | undefined;
  onDismiss: (durationMs: number) => void;
  onRest?: ((open: boolean) => void) | undefined;
  onScrimProgress?: ((progress: number) => void) | undefined;
  canDismiss?: (() => boolean) | undefined;
  requestDismiss?: (() => boolean) | undefined;
  isDismissing?: (() => boolean) | undefined;
  isExiting?: (() => boolean) | undefined;
  suppressExitGlide?: (() => boolean) | undefined;
  canReopen?: (() => boolean) | undefined;
  dragHandle?: (() => HTMLElement | null | undefined) | undefined;
  grabber?: (() => HTMLElement | null | undefined) | undefined;
}

export function bindBottomSheetDrag(options: BottomSheetDragOptions) {
  const {
    sheetEl,
    scrimEl,
    getScrimEl,
    onDismiss,
    onRest,
    onScrimProgress,
    canDismiss,
    requestDismiss,
    isDismissing,
    isExiting,
    suppressExitGlide,
    canReopen,
    onCatch,
    dragHandle,
    grabber,
  } = options;
  const resolveScrimEl = getScrimEl ?? (() => scrimEl);
  const isOpen = options.isOpen ?? (() => sheetEl.dataset.state === "open");
  let shownOpen = untrack(isOpen);
  const extent = createObservedExtent({
    el: sheetEl,
    axis: "block",
    readInset: () => -readPx(window.getComputedStyle(sheetEl).marginBottom),
    compute: (size, inset) => visibleExtent(size, inset, 360),
    invalidateOnWindowResize: true,
  });
  const height = () => extent.read();
  const isCatching = () =>
    isDismissing?.() ||
    (control.isFlying() && (isExiting ? isExiting() : sheetEl.dataset.state === "closed"));
  const applied = (y: number) => (y < 0 ? rubberband(y, SHEET_OVERSHOOT_LIMIT_PX) : y);
  const scrimAt = (y: number) => 1 - clampUnit(y / height());

  const drag: AxisDrag = {
    axis: "y",
    direction: 1,
    lockRatio: 1.2,
    scrollBoundary: sheetEl,
    start: (flightPosition) => {
      height();
      return flightPosition ?? Math.max(0, readLiveTranslate(sheetEl).y);
    },
    applied,
    scrimAt,
    render: (y, _held, scrimOverride) => {
      const progress = scrimOverride ?? scrimAt(y);
      sheetEl.style.transform = translateAlong("y", applied(y));
      const activeScrim = resolveScrimEl();
      if (activeScrim) activeScrim.style.opacity = progress.toFixed(3);
      onScrimProgress?.(progress);
    },
    completeAt: height,
    cancelAt: () => 0,
    shouldComplete: (y, velocity) =>
      canReopen?.() === false ||
      ((canDismiss?.() ?? true) &&
        releaseCompletes(y, height(), velocity) &&
        (requestDismiss?.() ?? true)),
    onComplete: (durationMs) => {
      onScrimProgress?.(0);
      onDismiss(durationMs);
    },
    onCancel: () => onScrimProgress?.(1),
    catches: isCatching,
    onCatch,
    canCommit: () => !isGestureLocked(sheetEl),
  };

  const control = bindAxisDrag({
    hostEl: sheetEl,
    panelEl: sheetEl,
    getScrimEl: resolveScrimEl,
    onFlightRest: () => onRest?.(isOpen()),
    begin: (e, inFlight) => {
      const catching = isCatching();
      const target = dragTarget(e);
      if (!catching && isGestureIgnored(target)) return null;
      if (
        dragHandle &&
        ![dragHandle(), grabber?.()].some(
          (el) =>
            el && (el.contains(target) || (catching && isPointInside(el, e.clientX, e.clientY))),
        )
      )
        return null;
      return (inFlight && !isOpen()) || isDismissing?.() || !hasActiveSelection() ? drag : null;
    },
  });

  const syncOpen = (open: boolean) => {
    if (open === shownOpen) return;
    shownOpen = open;
    if (suppressExitGlide?.()) {
      control.stop();
      return;
    }
    if (control.isHolding() || prefersReducedMotion() || sheetEl.dataset.motion === "none") return;
    control.glide(drag, open ? height() : 0, open ? 0 : height());
  };

  const dispose = () => {
    extent.dispose();
    control.dispose();
  };
  return { syncOpen, dispose };
}

interface MobileDrawerDragOptions extends Pick<AxisDragSurface, "getScrimEl"> {
  shellEl: HTMLElement;
  mainEl: HTMLElement;
  asideEl: HTMLElement;
  isDrawer: () => boolean;
  isEnabled: () => boolean;
  isOpen: () => boolean;
  ignoreTarget?: (target: Element) => boolean;
  onOpen: () => void;
  onClose: () => void;
  onOpenCommit: () => void;
  onDragStart?: () => void;
  onSettle?: (open: boolean) => void;
}

export function bindMobileDrawerDrag(options: MobileDrawerDragOptions) {
  const {
    shellEl,
    mainEl,
    asideEl,
    getScrimEl,
    isDrawer,
    isEnabled,
    isOpen,
    ignoreTarget,
    onOpen,
    onClose,
    onOpenCommit,
    onDragStart,
    onSettle,
  } = options;
  let width = 300;
  let shownOpen = untrack(isOpen);

  const applied = (x: number) =>
    x > 0 ? rubberband(x, DRAWER_OVERSHOOT_LIMIT_PX) : Math.max(-width, x);
  const bound = (x: number) => Math.max(-width, x);

  const scrimAt = (x: number) => clampUnit((x + width) / width);

  const render = (x: number, held: boolean) => {
    const progress = scrimAt(x);
    asideEl.style.transform = translateAlong("x", applied(x));
    const scrimEl = getScrimEl();
    if (!scrimEl) return;
    scrimEl.style.opacity = progress.toFixed(3);
    scrimEl.style.pointerEvents = held ? (progress > 0.01 ? "auto" : "none") : "";
  };

  const extent = createObservedExtent({
    el: asideEl,
    axis: "inline",
    readInset: () => readPx(window.getComputedStyle(asideEl).paddingLeft),
    compute: (size, inset) => visibleExtent(size, inset, Math.min(window.innerWidth * 0.82, 320)),
    invalidateOnWindowResize: true,
  });

  const ensureWidth = () => {
    width = extent.read();
  };

  const start = (fromClosed: boolean) => {
    onDragStart?.();
    ensureWidth();
    if (!control.isFlying()) return fromClosed ? -width : 0;
    const liveX = readLiveTranslate(asideEl).x;
    if (
      fromClosed &&
      Math.abs(liveX) < 1 &&
      Number.parseFloat(window.getComputedStyle(asideEl).opacity) < 0.05
    ) {
      return -width;
    }
    return liveX > 0 ? invertRubberband(liveX, DRAWER_OVERSHOOT_LIMIT_PX) : bound(liveX);
  };

  const restingAt = () => (untrack(isOpen) ? 0 : -width);
  const drawer = {
    axis: "x",
    lockRatio: 1.2,
    applied,
    bound,
    scrimAt,
    render,
    cancelAt: restingAt,
    clearsSelection: true,
  } as const;

  const closing: AxisDrag = {
    ...drawer,
    direction: -1,
    scrollBoundary: asideEl,
    start: () => start(false),
    completeAt: () => -width,
    shouldComplete: (x, velocity) => releaseCompletes(-x, width, -velocity),
    canCommit: () => !isGestureLocked(asideEl),
    onComplete: () => {
      shownOpen = false;
      onClose();
    },
  };

  const opening: AxisDrag = {
    ...drawer,
    direction: 1,
    scrollBoundary: mainEl,
    start: () => start(true),
    completeAt: () => 0,
    shouldComplete: (x, velocity) =>
      releaseCompletes(x + width, width, velocity, DRAWER_OPEN_RATIO),
    maxHoldBeforeCommitMs: 650,
    onComplete: () => {
      shownOpen = true;
      onOpen();
    },
    afterFirstFrame: onOpenCommit,
  };

  const catching: AxisDrag = { ...opening, catches: () => true };

  const control = bindAxisDrag({
    hostEl: shellEl,
    panelEl: asideEl,
    swipeEl: mainEl,
    getScrimEl,
    guardTouchMove: true,
    onFlightRest: () => onSettle?.(isOpen()),
    begin: (e, inFlight) => {
      if (!isEnabled() || shellEl.inert) return null;
      if (isGestureLocked(asideEl)) return null;
      if (inFlight && !isOpen() && isPointInside(asideEl, e.clientX, e.clientY)) return catching;
      if (hasActiveSelection()) return null;
      const target = dragTarget(e);
      if (!target || isGestureIgnored(target) || ignoreTarget?.(target)) return null;
      if (isOpen()) {
        return asideEl.contains(target) || getScrimEl()?.contains(target) ? closing : null;
      }
      return e.pointerType !== "mouse" &&
        !mainEl.inert &&
        mainEl.getAttribute("aria-hidden") !== "true" &&
        mainEl.contains(target)
        ? opening
        : null;
    },
  });

  const syncOpen = (open: boolean) => {
    if (!untrack(isDrawer)) {
      shownOpen = open;
      control.stop();
      return;
    }
    if (open === shownOpen) return;
    shownOpen = open;
    if (control.isHolding() || prefersReducedMotion() || asideEl.dataset.motion === "none") {
      if (asideEl.dataset.motion === "none") control.stop();
      return;
    }
    ensureWidth();
    control.glide(open ? opening : closing, open ? -width : 0, open ? 0 : -width);
  };

  const dispose = () => {
    extent.dispose();
    if (!untrack(isDrawer)) control.stop();
    control.dispose();
  };
  return { syncOpen, dispose };
}

interface FloatingNoticeDragOptions {
  noticeEl: HTMLElement;
  onDismiss: (durationMs: number) => void;
  canDismiss?: () => boolean;
}

export function bindFloatingNoticeDrag(options: FloatingNoticeDragOptions): () => void {
  const { noticeEl, onDismiss, canDismiss } = options;
  const extent = createObservedExtent({
    el: noticeEl,
    axis: "block",
    compute: (size) => Math.max(48, size + 16),
  });
  const distance = () => extent.read();
  const applied = (y: number) => (y > 0 ? rubberband(y, NOTICE_OVERSHOOT_LIMIT_PX) : y);

  const drag: AxisDrag = {
    axis: "y",
    direction: -1,
    lockRatio: 1.2,
    bidirectional: true,
    scrollBoundary: noticeEl,
    start: (flightPosition) => {
      distance();
      return flightPosition ?? Math.min(0, readLiveTranslate(noticeEl).y);
    },
    applied,
    scrimAt: () => 0,
    render: (y) => {
      noticeEl.style.transform = translateAlong("y", applied(y));
    },
    completeAt: () => -distance(),
    cancelAt: () => 0,
    shouldComplete: (y, velocity) =>
      (canDismiss?.() ?? true) && releaseCompletes(-y, distance(), -velocity),
    onComplete: onDismiss,
  };

  const control = bindAxisDrag({
    hostEl: noticeEl,
    panelEl: noticeEl,
    getScrimEl: () => undefined,
    begin: () => ((canDismiss?.() ?? true) && !hasActiveSelection() ? drag : null),
  });
  return () => {
    extent.dispose();
    control.dispose();
  };
}
