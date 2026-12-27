import { clamp } from "../math";
import { prefersReducedMotion } from "../platform/media";
import { haptic } from "../platform/platform";
import { onVisibilityChange } from "../platform/wake";
import { suppressGhostClick } from "./gestureMath";
import { createSpringSlot, REST_PX, SPRING_CONTROL, SPRING_UI, VelocityTracker } from "./spring";

export const MOUSE_DRAG_THRESHOLD_PX = 6;
export const AUTO_SCROLL_EDGE_PX = 40;

const AUTO_SCROLL_MIN_PX_SEC = 120;
const AUTO_SCROLL_MAX_EXTRA_PX_SEC = 420;
const MAX_RELEASE_VELOCITY_PX_SEC = 1800;
const LEAD_REST = { ...REST_PX, restSpeed: 8 };

export interface DragRect {
  left: number;
  top: number;
  width: number;
  height: number;
  indent?: number;
}

export interface ActivePointerDrag<Target> {
  phase: "dragging" | "settling";
  target: Target | null;
  rect: Pick<DragRect, "width" | "height" | "indent">;
}

type PointerDragState<Item, Target> =
  | { phase: "idle" }
  | (ActivePointerDrag<Target> & { item: Item });

interface PointerDragPoint {
  x: number;
  y: number;
  startX: number;
  startY: number;
}

export interface PointerDragOptions<Item, Target> {
  listEl: HTMLElement;
  getScrollEl?: (() => HTMLElement | undefined) | undefined;
  getGestureLockEl?: (() => HTMLElement | null) | undefined;
  canStart: () => boolean;
  preventMouseDown?: boolean | undefined;
  touchLongPress?: { delayMs: number; slopPx: number } | undefined;
  resolveDraggable: (target: EventTarget | null) => { item: Item; sourceEl: HTMLElement } | null;
  measureSourceRect?: ((sourceEl: HTMLElement) => DragRect) | undefined;
  resolveSettleRect: (item: Item) => DragRect | null;
  hitTest: (item: Item, pointer: PointerDragPoint) => Target | null;
  sameTarget: (a: Target | null, b: Target | null) => boolean;
  targetHapticKey: (target: Target | null) => string | null;
  onDragStart?: ((item: Item) => void) | undefined;
  onBeforeCommit?: ((item: Item, start: { x: number; y: number }) => void) | undefined;
  onSettleStart?: (() => void) | undefined;
  onReset?: (() => void) | undefined;
  onStateChange: (state: PointerDragState<Item, Target>) => void;
  onDrop: (item: Item, target: Target | null) => void;
}

export interface PointerDragEngine {
  dispose: () => void;
  cancelImmediate: () => void;
  setGhostEl: (el: HTMLElement | undefined) => void;
  reevaluateHover: () => void;
}

export function escapeAttrValue(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x5c) out += "\\\\";
    else if (code === 0x22) out += '\\"';
    else if (code <= 0x1f || code === 0x7f) out += ["\\", code.toString(16), " "].join("");
    else out += value[i];
  }
  return out;
}

export function computeAutoScrollVelocity(
  clientX: number,
  clientY: number,
  scrollRect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom" | "height">,
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !Number.isFinite(scrollRect.left) ||
    !Number.isFinite(scrollRect.right) ||
    !Number.isFinite(scrollRect.top) ||
    !Number.isFinite(scrollRect.bottom) ||
    !Number.isFinite(scrollRect.height) ||
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(clientHeight)
  ) {
    return 0;
  }
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll <= 0 || scrollRect.height <= 0) return 0;
  if (clientX < scrollRect.left - 24 || clientX > scrollRect.right + 24) return 0;
  const distTop = clientY - scrollRect.top;
  if (distTop >= 0 && distTop < AUTO_SCROLL_EDGE_PX && scrollTop > 0) {
    const ratio = clamp((AUTO_SCROLL_EDGE_PX - distTop) / AUTO_SCROLL_EDGE_PX, 0, 1);
    return -(AUTO_SCROLL_MIN_PX_SEC + ratio * ratio * AUTO_SCROLL_MAX_EXTRA_PX_SEC);
  }
  const distBottom = scrollRect.bottom - clientY;
  if (distBottom >= 0 && distBottom < AUTO_SCROLL_EDGE_PX && scrollTop < maxScroll) {
    const ratio = clamp((AUTO_SCROLL_EDGE_PX - distBottom) / AUTO_SCROLL_EDGE_PX, 0, 1);
    return AUTO_SCROLL_MIN_PX_SEC + ratio * ratio * AUTO_SCROLL_MAX_EXTRA_PX_SEC;
  }
  return 0;
}

function defaultMeasureRect(el: HTMLElement): DragRect {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function ghostPose(x = 0, y = 0) {
  return { transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)` };
}

export function createPointerDragEngine<Item, Target>(
  options: PointerDragOptions<Item, Target>,
): PointerDragEngine {
  const { listEl } = options;
  const measureRect = options.measureSourceRect ?? defaultMeasureRect;
  const listeners = new AbortController();
  const tracker = new VelocityTracker();
  const settleSlot = createSpringSlot();

  let transitionToken = 0;
  let phase: "idle" | "pending" | "dragging" | "settling" = "idle";
  let activeItem: Item | null = null;
  let pendingSourceEl: HTMLElement | null = null;
  let activeTarget: Target | null = null;
  let pointerId = -1;
  let pointerType = "";
  let startX = 0;
  let startY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let grabOffsetX = 0;
  let grabOffsetY = 0;
  let ghostX = 0;
  let ghostY = 0;
  let sourceSize: ActivePointerDrag<Target>["rect"] = { width: 0, height: 0 };
  let ghostEl: HTMLElement | undefined;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let moveFrame = 0;
  let scrollFrame = 0;
  let lastScrollTime = 0;
  let autoScrolling = false;
  let touchMoveAbort: AbortController | null = null;
  let pendingScrollAbort: AbortController | null = null;
  let dragScrollAbort: AbortController | null = null;
  let stopGhostClick: (() => void) | undefined;
  let cancelReleaseAbort: AbortController | null = null;
  let lastTargetHaptic: string | null = null;

  const setDraggingAttributes = (active: boolean) => {
    const lockEl = options.getGestureLockEl?.();
    if (active) {
      listEl.dataset.dragging = "true";
      if (lockEl) lockEl.dataset.gestureLock = "true";
    } else {
      delete listEl.dataset.dragging;
      if (lockEl) delete lockEl.dataset.gestureLock;
    }
  };

  const clearLongPress = () => {
    if (longPressTimer !== undefined) {
      clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
    pendingScrollAbort?.abort();
    pendingScrollAbort = null;
  };

  const stopFrames = () => {
    if (moveFrame) {
      cancelAnimationFrame(moveFrame);
      moveFrame = 0;
    }
    if (scrollFrame) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    }
    lastScrollTime = 0;
  };

  const detachDragListeners = () => {
    touchMoveAbort?.abort();
    touchMoveAbort = null;
    dragScrollAbort?.abort();
    dragScrollAbort = null;
  };

  const clearCancelReleaseSuppression = () => {
    cancelReleaseAbort?.abort();
    cancelReleaseAbort = null;
  };

  const suppressClickUntilRelease = (cancelledPointerId: number) => {
    clearCancelReleaseSuppression();
    stopGhostClick?.();
    const ac = new AbortController();
    cancelReleaseAbort = ac;
    const stop = () => {
      if (cancelReleaseAbort === ac) cancelReleaseAbort = null;
      ac.abort();
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== cancelledPointerId) return;
      stop();
      stopGhostClick?.();
      stopGhostClick = suppressGhostClick(window);
    };
    window.addEventListener("pointerup", onEnd, { capture: true, signal: ac.signal });
    window.addEventListener("pointercancel", onEnd, { capture: true, signal: ac.signal });
    window.addEventListener("pointerdown", stop, { capture: true, signal: ac.signal });
  };

  const releaseCapture = () => {
    if (pointerId < 0) return;
    try {
      if (typeof listEl.releasePointerCapture === "function") {
        listEl.releasePointerCapture(pointerId);
      }
    } catch {
      void 0;
    }
  };

  const emitSnapshot = () => {
    if (phase === "idle" || phase === "pending" || !activeItem) {
      options.onStateChange({ phase: "idle" });
      return;
    }
    options.onStateChange({
      phase,
      item: activeItem,
      target: activeTarget,
      rect: sourceSize,
    });
  };

  const paintGhost = () => {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate3d(${ghostX.toFixed(1)}px, ${ghostY.toFixed(1)}px, 0)`;
  };

  const finishToIdle = () => {
    transitionToken++;
    clearLongPress();
    stopFrames();
    detachDragListeners();
    settleSlot.stop();
    releaseCapture();
    setDraggingAttributes(false);
    phase = "idle";
    activeItem = null;
    pendingSourceEl = null;
    activeTarget = null;
    pointerId = -1;
    pointerType = "";
    lastTargetHaptic = null;
    options.onReset?.();
    emitSnapshot();
  };

  const evaluateHover = (initial = false) => {
    if (phase !== "dragging" || !activeItem) return;
    const target = options.hitTest(activeItem, {
      x: pointerX,
      y: pointerY,
      startX,
      startY,
    });
    if (!options.sameTarget(activeTarget, target)) {
      activeTarget = target;
      if (pointerType === "touch") {
        const nextHaptic = options.targetHapticKey(target);
        if (!initial && nextHaptic !== null && nextHaptic !== lastTargetHaptic) {
          haptic("select");
        }
        lastTargetHaptic = nextHaptic;
      }
      emitSnapshot();
    }
  };

  const stepAutoScroll = (now: number) => {
    scrollFrame = 0;
    if (phase !== "dragging") return;
    const scrollEl = options.getScrollEl?.();
    if (!scrollEl) return;
    const speed = computeAutoScrollVelocity(
      pointerX,
      pointerY,
      scrollEl.getBoundingClientRect(),
      scrollEl.scrollTop,
      scrollEl.scrollHeight,
      scrollEl.clientHeight,
    );
    if (speed === 0) {
      lastScrollTime = 0;
      return;
    }
    const dt =
      lastScrollTime > 0 ? Math.min(0.05, Math.max(0, (now - lastScrollTime) / 1000)) : 1 / 60;
    lastScrollTime = now;
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const nextTop = clamp(scrollEl.scrollTop + speed * dt, 0, maxScroll);
    if (nextTop === scrollEl.scrollTop) {
      lastScrollTime = 0;
      return;
    }
    autoScrolling = true;
    try {
      scrollEl.scrollTop = nextTop;
    } finally {
      autoScrolling = false;
    }
    evaluateHover();
    scrollFrame = requestAnimationFrame(stepAutoScroll);
  };

  const syncAutoScroll = () => {
    if (phase !== "dragging") return;
    const scrollEl = options.getScrollEl?.();
    if (!scrollEl) return;
    const speed = computeAutoScrollVelocity(
      pointerX,
      pointerY,
      scrollEl.getBoundingClientRect(),
      scrollEl.scrollTop,
      scrollEl.scrollHeight,
      scrollEl.clientHeight,
    );
    if (speed === 0) {
      if (scrollFrame) {
        cancelAnimationFrame(scrollFrame);
        scrollFrame = 0;
      }
      lastScrollTime = 0;
      return;
    }
    if (!scrollFrame) {
      lastScrollTime = 0;
      scrollFrame = requestAnimationFrame(stepAutoScroll);
    }
  };

  const flushMoveFrame = () => {
    if (moveFrame) {
      cancelAnimationFrame(moveFrame);
      moveFrame = 0;
    }
    if (phase !== "dragging") return;
    ghostX = pointerX - grabOffsetX;
    ghostY = pointerY - grabOffsetY;
    paintGhost();
    evaluateHover();
    syncAutoScroll();
  };

  const settleToItem = (item: Item, velocityX: number, velocityY: number) => {
    const el = ghostEl;
    if (!el || prefersReducedMotion()) {
      finishToIdle();
      return;
    }
    phase = "settling";
    activeTarget = null;
    options.onSettleStart?.();
    setDraggingAttributes(false);
    stopFrames();
    detachDragListeners();
    releaseCapture();
    const settleToken = transitionToken;
    emitSnapshot();
    if (transitionToken !== settleToken) return;

    const rect = options.resolveSettleRect(item);
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      finishToIdle();
      return;
    }

    const vx = clamp(velocityX, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    const vy = clamp(velocityY, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    const lead =
      rect.indent === undefined
        ? undefined
        : (el.querySelector<HTMLElement>("[data-drag-lead]") ?? undefined);
    const indent = rect.indent ?? 0;
    const rest = lead ? LEAD_REST : REST_PX;
    if (lead) lead.style.paddingRight = `${indent}px`;
    settleSlot.play({
      channels: [
        { from: ghostX, to: rect.left, velocity: vx, rest },
        { from: ghostY, to: rect.top, velocity: vy, rest },
        { from: sourceSize.indent ?? 0, to: indent, rest },
      ],
      layers: [
        { el, pose: ([x, y]) => ghostPose(x, y) },
        { el: lead, pose: ([, , offset]) => ghostPose(offset) },
      ],
      preset: lead ? SPRING_CONTROL : SPRING_UI,
      reducedMotion: prefersReducedMotion,
      onRest: finishToIdle,
    });
  };

  const commitDrag = (sourceEl: HTMLElement) => {
    if (phase !== "pending" || !activeItem) return;
    if (!options.canStart() || !sourceEl.isConnected) {
      finishToIdle();
      return;
    }
    clearLongPress();
    const commitToken = transitionToken;
    options.onDragStart?.(activeItem);
    if (transitionToken !== commitToken) return;
    const rect = measureRect(sourceEl);
    if (rect.width === 0 && rect.height === 0) {
      finishToIdle();
      return;
    }
    sourceSize =
      rect.indent === undefined
        ? { width: Math.round(rect.width), height: Math.round(rect.height) }
        : { width: rect.width, height: rect.height, indent: rect.indent };
    grabOffsetX = startX - rect.left;
    grabOffsetY = startY - rect.top;
    ghostX = pointerX - grabOffsetX;
    ghostY = pointerY - grabOffsetY;

    options.onBeforeCommit?.(activeItem, { x: startX, y: startY });
    if (transitionToken !== commitToken) return;

    if (pointerType === "touch") {
      window.getSelection()?.removeAllRanges();
      haptic("select");
      touchMoveAbort = new AbortController();
      window.addEventListener(
        "touchmove",
        (ev) => {
          if (phase === "dragging") ev.preventDefault();
        },
        { passive: false, signal: touchMoveAbort.signal },
      );
    }

    const scrollEl = options.getScrollEl?.();
    if (scrollEl) {
      dragScrollAbort = new AbortController();
      scrollEl.addEventListener(
        "scroll",
        () => {
          if (phase === "dragging" && !autoScrolling) evaluateHover();
        },
        { passive: true, signal: dragScrollAbort.signal },
      );
    }

    phase = "dragging";
    activeTarget = null;
    lastTargetHaptic = null;
    setDraggingAttributes(true);
    try {
      if (typeof listEl.setPointerCapture === "function") {
        listEl.setPointerCapture(pointerId);
      }
    } catch {
      void 0;
    }
    tracker.reset();
    tracker.add(ghostX, ghostY, performance.now());
    emitSnapshot();
    paintGhost();
    evaluateHover(true);
    syncAutoScroll();
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || e.altKey) return;
    if (!options.canStart()) return;
    if (options.resolveDraggable(e.target)) e.preventDefault();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary) {
      if (phase === "pending") finishToIdle();
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.altKey) return;
    if (phase === "settling") finishToIdle();
    if (phase !== "idle") return;
    if (!options.canStart()) return;
    const found = options.resolveDraggable(e.target);
    if (!found) return;

    phase = "pending";
    activeItem = found.item;
    pendingSourceEl = found.sourceEl;
    pointerId = e.pointerId;
    pointerType = e.pointerType;
    startX = pointerX = e.clientX;
    startY = pointerY = e.clientY;
    const sourceEl = found.sourceEl;

    if (e.pointerType === "touch" && options.touchLongPress) {
      pendingScrollAbort = new AbortController();
      const scrollEl = options.getScrollEl?.();
      const cancelOnScroll = () => {
        if (phase === "pending") finishToIdle();
      };
      if (scrollEl) {
        scrollEl.addEventListener("scroll", cancelOnScroll, {
          passive: true,
          signal: pendingScrollAbort.signal,
        });
      }
      longPressTimer = setTimeout(() => {
        longPressTimer = undefined;
        commitDrag(sourceEl);
      }, options.touchLongPress.delayMs);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (phase === "pending") {
      const dist = Math.hypot(pointerX - startX, pointerY - startY);
      if (pointerType === "touch" && options.touchLongPress) {
        if (dist > options.touchLongPress.slopPx) finishToIdle();
      } else if (dist >= MOUSE_DRAG_THRESHOLD_PX && pendingSourceEl) {
        commitDrag(pendingSourceEl);
      }
      return;
    }
    if (phase !== "dragging") return;
    tracker.add(pointerX - grabOffsetX, pointerY - grabOffsetY, performance.now());
    if (!moveFrame) {
      moveFrame = requestAnimationFrame(flushMoveFrame);
    }
  };

  const completeDrop = () => {
    flushMoveFrame();
    stopGhostClick?.();
    stopGhostClick = suppressGhostClick(window);
    const item = activeItem;
    const target = activeTarget;
    const vel = tracker.velocity(performance.now());
    if (!item) {
      finishToIdle();
      return;
    }
    const dropToken = transitionToken;
    options.onDrop(item, target);
    if (transitionToken !== dropToken) return;
    settleToItem(item, vel.vx, vel.vy);
  };

  const cancel = (pointerStillDown: boolean) => {
    if (phase === "pending") {
      finishToIdle();
      return;
    }
    if (phase !== "dragging" || !activeItem) return;
    flushMoveFrame();
    if (pointerStillDown && pointerId >= 0) {
      suppressClickUntilRelease(pointerId);
    } else {
      stopGhostClick?.();
      stopGhostClick = suppressGhostClick(window);
    }
    settleToItem(activeItem, 0, 0);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    if (phase === "pending") {
      finishToIdle();
      return;
    }
    if (phase !== "dragging") return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    completeDrop();
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    cancel(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (phase !== "dragging" && phase !== "pending") return;
    if (phase === "dragging") {
      e.preventDefault();
      e.stopPropagation();
    }
    cancel(true);
  };

  const onLostPointerCapture = (e: PointerEvent) => {
    if (phase === "dragging" && e.target === listEl && e.pointerId === pointerId) {
      cancel(true);
    }
  };

  const onBlur = () => cancel(true);

  const { signal } = listeners;
  if (options.preventMouseDown) {
    listEl.addEventListener("mousedown", onMouseDown, { signal });
  }
  listEl.addEventListener("pointerdown", onPointerDown, { signal });
  listEl.addEventListener("lostpointercapture", onLostPointerCapture, { signal });
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerUp, { signal });
  window.addEventListener("pointercancel", onPointerCancel, { signal });
  window.addEventListener("blur", onBlur, { signal });
  window.addEventListener("keydown", onKeyDown, { capture: true, signal });
  onVisibilityChange(
    (hidden) => {
      if (hidden) cancel(true);
    },
    { signal },
  );

  return {
    dispose: () => {
      listeners.abort();
      clearCancelReleaseSuppression();
      stopGhostClick?.();
      stopGhostClick = undefined;
      finishToIdle();
    },
    cancelImmediate: finishToIdle,
    setGhostEl: (el) => {
      ghostEl = el;
      if (el && (phase === "dragging" || phase === "settling")) paintGhost();
    },
    reevaluateHover: () => {
      if (phase === "dragging") evaluateHover();
    },
  };
}
