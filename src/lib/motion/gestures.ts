import { clampUnit } from "../math";
import { prefersReducedMotion } from "../platform/media";
import {
  bindAxisDrag,
  type AxisDrag,
  type AxisDragSurface,
  type BottomSheetDragHandle,
} from "./axisDrag";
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

export type { BottomSheetDragHandle };

export const DRAWER_OVERSHOOT_LIMIT_PX = 90;
export const SHEET_OVERSHOOT_LIMIT_PX = 120;
export const NOTICE_OVERSHOOT_LIMIT_PX = 48;

const DRAWER_OPEN_RATIO = 0.3;

export interface BottomSheetDragOptions
  extends Pick<AxisDragSurface, "onScrimClaim">, Pick<AxisDrag, "onCatch"> {
  sheetEl: HTMLElement;
  scrimEl?: HTMLElement | undefined;
  getScrimEl?: (() => HTMLElement | undefined) | undefined;
  animateScrimOnEnter?: (() => boolean) | undefined;
  onControl?: ((control: BottomSheetDragHandle | null) => void) | undefined;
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

export function bindBottomSheetDrag(options: BottomSheetDragOptions): () => void {
  const {
    sheetEl,
    scrimEl,
    getScrimEl,
    animateScrimOnEnter,
    onScrimClaim,
    onControl,
    onDismiss,
    onRest,
    onScrimProgress,
    canDismiss,
    isDismissing,
    isExiting,
    suppressExitGlide,
    canReopen,
    onCatch,
    dragHandle,
    grabber,
  } = options;
  const resolveScrimEl = () => (getScrimEl ? getScrimEl() : scrimEl);
  const isOpen = options.isOpen ?? (() => sheetEl.dataset.state === "open");
  let shownOpen = isOpen();
  let measured = 0;
  const measure = () =>
    (measured = visibleExtent(
      sheetEl.offsetHeight,
      -readPx(window.getComputedStyle(sheetEl).marginBottom),
      360,
    ));
  const height = () => measured || measure();
  const resizes = new ResizeObserver(measure);
  resizes.observe(sheetEl, { box: "border-box" });
  const isCatching = () =>
    isDismissing?.() ||
    (control.isFlying() && (isExiting ? isExiting() : sheetEl.dataset.state === "closed"));
  const canStart = (e: PointerEvent) => {
    if (!isCatching() && isGestureIgnored(e.target)) return false;
    return (
      !dragHandle ||
      [dragHandle(), grabber?.()].some(
        (el) =>
          el &&
          (el.contains(e.target as Element) ||
            (isCatching() && isPointInside(el, e.clientX, e.clientY))),
      )
    );
  };
  const applied = (y: number) => (y < 0 ? rubberband(y, SHEET_OVERSHOOT_LIMIT_PX) : y);
  const scrimAt = (y: number) => 1 - clampUnit(y / height());

  const drag: AxisDrag = {
    axis: "y",
    direction: 1,
    lockRatio: 1.2,
    scrollBoundary: sheetEl,
    start: (flightPosition) => {
      measure();
      return flightPosition ?? Math.max(0, readLiveTranslate(sheetEl).y);
    },
    applied,
    scrimAt,
    restingAt: () => (isOpen() ? 0 : height()),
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
      (canReopen ? !canReopen() : false) ||
      ((canDismiss?.() ?? true) && releaseCompletes(y, height(), velocity)),
    onComplete: (durationMs) => {
      onScrimProgress?.(0);
      onDismiss(durationMs);
    },
    onCancel: () => onScrimProgress?.(1),
    catches: isCatching,
    onCatch,
    canCommit: () => !isGestureLocked(sheetEl),
  };

  const { requestDismiss } = options;
  const guarded: AxisDrag = requestDismiss
    ? {
        ...drag,
        shouldComplete: (y, velocity) =>
          (canReopen ? !canReopen() : false) ||
          (drag.shouldComplete(y, velocity) && requestDismiss()),
      }
    : drag;

  const control = bindAxisDrag({
    hostEl: sheetEl,
    panelEl: sheetEl,
    getScrimEl: resolveScrimEl,
    onScrimClaim,
    onFlightRest: () => onRest?.(isOpen()),
    begin: (e, inFlight) => {
      if (inFlight && !isOpen() && canStart(e)) return guarded;
      return canStart(e) && (isDismissing?.() || !hasActiveSelection()) ? guarded : null;
    },
  });
  onControl?.({ detachScrim: control.detachScrim });

  const watcher = new MutationObserver(() => {
    const open = isOpen();
    if (open === shownOpen) return;
    shownOpen = open;
    if (suppressExitGlide?.()) {
      control.stop();
      return;
    }
    if (control.isHolding() || prefersReducedMotion() || sheetEl.dataset.motion === "none") return;
    const includeScrim = open ? (animateScrimOnEnter?.() ?? true) : true;
    control.glide(guarded, open ? height() : 0, open ? 0 : height(), includeScrim);
  });
  watcher.observe(sheetEl, { attributes: true, attributeFilter: ["class", "data-state"] });

  return () => {
    onControl?.(null);
    resizes.disconnect();
    watcher.disconnect();
    control.dispose();
  };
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

export function bindMobileDrawerDrag(options: MobileDrawerDragOptions): () => void {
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
  let widthValid = false;
  let shownOpen = isOpen();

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

  const invalidateWidth = () => {
    widthValid = false;
  };
  const resizes = new ResizeObserver(invalidateWidth);
  resizes.observe(asideEl, { box: "border-box" });
  window.addEventListener("resize", invalidateWidth);

  const ensureWidth = () => {
    if (widthValid) return;
    const fullWidth = asideEl.offsetWidth;
    width = visibleExtent(
      fullWidth,
      readPx(window.getComputedStyle(asideEl).paddingLeft),
      Math.min(window.innerWidth * 0.82, 320),
    );
    widthValid = fullWidth > 0;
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

  const closing: AxisDrag = {
    axis: "x",
    direction: -1,
    lockRatio: 1.2,
    scrollBoundary: asideEl,
    start: () => start(false),
    applied,
    bound,
    scrimAt,
    restingAt: () => (isOpen() ? 0 : -width),
    render,
    completeAt: () => -width,
    cancelAt: () => (isOpen() ? 0 : -width),
    shouldComplete: (x, velocity) => releaseCompletes(-x, width, -velocity),
    clearsSelection: true,
    canCommit: () => !isGestureLocked(asideEl),
    onComplete: () => {
      shownOpen = false;
      onClose();
    },
  };

  const opening: AxisDrag = {
    axis: "x",
    direction: 1,
    lockRatio: 1.2,
    scrollBoundary: mainEl,
    start: () => start(true),
    applied,
    bound,
    scrimAt,
    restingAt: () => (isOpen() ? 0 : -width),
    render,
    completeAt: () => 0,
    cancelAt: () => (isOpen() ? 0 : -width),
    shouldComplete: (x, velocity) =>
      releaseCompletes(x + width, width, velocity, DRAWER_OPEN_RATIO),
    clearsSelection: true,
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
    getScrimEl,
    guardTouchMove: true,
    onFlightRest: () => onSettle?.(isOpen()),
    begin: (e, inFlight) => {
      const target = e.target as Element;
      if (!isEnabled() || shellEl.inert) return null;
      if (isGestureLocked(asideEl)) return null;
      if (inFlight && !isOpen() && isPointInside(asideEl, e.clientX, e.clientY)) return catching;
      if (hasActiveSelection()) return null;
      if (isGestureIgnored(target) || ignoreTarget?.(target)) return null;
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

  const watcher = new MutationObserver(() => {
    const open = isOpen();
    if (!isDrawer()) {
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
  });
  watcher.observe(asideEl, { attributes: true, attributeFilter: ["class", "data-state"] });

  return () => {
    watcher.disconnect();
    resizes.disconnect();
    window.removeEventListener("resize", invalidateWidth);
    if (!isDrawer()) control.stop();
    control.dispose();
  };
}

interface FloatingNoticeDragOptions {
  noticeEl: HTMLElement;
  onDismiss: (durationMs: number) => void;
  canDismiss?: () => boolean;
}

export function bindFloatingNoticeDrag(options: FloatingNoticeDragOptions): () => void {
  const { noticeEl, onDismiss, canDismiss } = options;
  let measured = 0;
  const measure = () => (measured = Math.max(48, noticeEl.offsetHeight + 16));
  const distance = () => measured || measure();
  const applied = (y: number) => (y > 0 ? rubberband(y, NOTICE_OVERSHOOT_LIMIT_PX) : y);

  const drag: AxisDrag = {
    axis: "y",
    direction: -1,
    lockRatio: 1.2,
    bidirectional: true,
    scrollBoundary: noticeEl,
    start: (flightPosition) => {
      measure();
      return flightPosition ?? Math.min(0, readLiveTranslate(noticeEl).y);
    },
    applied,
    scrimAt: () => 0,
    restingAt: () => 0,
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

  return () => control.dispose();
}
