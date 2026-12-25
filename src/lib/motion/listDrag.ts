import { clamp } from "../interaction/placement";
import { suppressGhostClick } from "./gestures";
import { createSpringSlot, REST_PX, SPRING_UI, VelocityTracker } from "./spring";
import { prefersReducedMotion } from "../platform/media";
import { haptic } from "../platform/platform";

export const MOUSE_DRAG_THRESHOLD_PX = 6;
export const AUTO_SCROLL_EDGE_PX = 40;

const AUTO_SCROLL_MIN_PX_SEC = 120;
const AUTO_SCROLL_MAX_EXTRA_PX_SEC = 420;
const DEFAULT_X_TOLERANCE_PX = 36;
const DEFAULT_Y_TOLERANCE_PX = 16;
const MAX_RELEASE_VELOCITY_PX_SEC = 1800;

export interface VerticalSlotTarget {
  insertIndex: number;
  targetIndex: number;
  indicatorY: number;
}

export interface VerticalSlotOptions {
  xTolerance?: number;
  yTolerance?: number;
  indicatorOriginY?: number;
}

export type ListDragSnapshot =
  | { phase: "idle" }
  | {
      phase: "dragging" | "settling";
      id: string;
      sourceIndex: number;
      target: VerticalSlotTarget | null;
      rect: { width: number; height: number };
    };

interface ListDragRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ListDragOptions {
  listEl: HTMLElement;
  getScrollEl?: () => HTMLElement | undefined;
  getIndicatorOriginEl?: () => HTMLElement | undefined;
  canStart: () => boolean;
  getItemIds: () => readonly string[];
  itemSelector?: string;
  handleSelector?: string;
  measureGhost?: (itemEl: HTMLElement) => ListDragRect;
  xTolerance?: number;
  yTolerance?: number;
  onDragStart?: (id: string) => void;
  onStateChange: (snapshot: ListDragSnapshot) => void;
  onDrop: (id: string, toIndex: number) => void;
}

export interface ListDragController {
  dispose: () => void;
  cancelImmediate: () => void;
  setGhostEl: (el: HTMLElement | undefined) => void;
}

export function computeAutoScrollVelocity(
  clientX: number,
  clientY: number,
  scrollRect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom" | "height">,
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): number {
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

export function computeVerticalSlotTarget(
  clientX: number,
  clientY: number,
  containerRect: Pick<DOMRectReadOnly, "left" | "right" | "top">,
  itemRects: readonly Pick<DOMRectReadOnly, "top" | "bottom" | "height">[],
  sourceIndex: number,
  options: VerticalSlotOptions = {},
): VerticalSlotTarget | null {
  if (itemRects.length < 2) return null;
  const xTolerance = options.xTolerance ?? DEFAULT_X_TOLERANCE_PX;
  const yTolerance = options.yTolerance ?? DEFAULT_Y_TOLERANCE_PX;
  if (clientX < containerRect.left - xTolerance || clientX > containerRect.right + xTolerance) {
    return null;
  }
  const first = itemRects[0];
  const last = itemRects[itemRects.length - 1];
  if (clientY < first.top - yTolerance || clientY > last.bottom + yTolerance) {
    return null;
  }
  let insertIndex = itemRects.length;
  for (let i = 0; i < itemRects.length; i++) {
    const mid = itemRects[i].top + itemRects[i].height / 2;
    if (clientY < mid) {
      insertIndex = i;
      break;
    }
  }
  const targetIndex = insertIndex > sourceIndex ? insertIndex - 1 : insertIndex;
  if (targetIndex === sourceIndex) return null;
  const viewportY =
    insertIndex === 0
      ? first.top - 1
      : insertIndex === itemRects.length
        ? last.bottom + 1
        : (itemRects[insertIndex - 1].bottom + itemRects[insertIndex].top) / 2;
  const originY = options.indicatorOriginY ?? containerRect.top;
  return {
    insertIndex,
    targetIndex,
    indicatorY: Math.round((viewportY - originY) * 100) / 100,
  };
}

function sameSlotTarget(a: VerticalSlotTarget | null, b: VerticalSlotTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.insertIndex === b.insertIndex &&
    a.targetIndex === b.targetIndex &&
    a.indicatorY === b.indicatorY
  );
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function createListDragController(options: ListDragOptions): ListDragController {
  const { listEl } = options;
  const itemSelector = options.itemSelector ?? "[data-reorder-item]";
  const handleSelector = options.handleSelector ?? "[data-reorder-handle]";
  const xTolerance = options.xTolerance ?? DEFAULT_X_TOLERANCE_PX;
  const yTolerance = options.yTolerance ?? DEFAULT_Y_TOLERANCE_PX;
  const listeners = new AbortController();
  const tracker = new VelocityTracker();
  const settleSlot = createSpringSlot();

  let phase: "idle" | "pending" | "dragging" | "settling" = "idle";
  let activeId: string | null = null;
  let initialSourceIndex = -1;
  let pendingItemEl: HTMLElement | null = null;
  let activeTarget: VerticalSlotTarget | null = null;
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
  let sourceSize = { width: 0, height: 0 };
  let ghostEl: HTMLElement | undefined;
  let moveFrame = 0;
  let scrollFrame = 0;
  let lastScrollTime = 0;
  let autoScrolling = false;
  let touchMoveAbort: AbortController | null = null;
  let dragScrollAbort: AbortController | null = null;
  let stopGhostClick: (() => void) | undefined;
  let cancelReleaseAbort: AbortController | null = null;
  let lastTargetIndex: number | null = null;

  const dialogHost = () => listEl.closest<HTMLElement>('[role="dialog"]');

  const setDraggingAttributes = (active: boolean) => {
    const dialog = dialogHost();
    if (active) {
      listEl.dataset.dragging = "true";
      if (dialog) dialog.dataset.listDragging = "true";
    } else {
      delete listEl.dataset.dragging;
      if (dialog) delete dialog.dataset.listDragging;
    }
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
    if (phase === "idle" || phase === "pending" || !activeId) {
      options.onStateChange({ phase: "idle" });
      return;
    }
    const liveIndex = options.getItemIds().indexOf(activeId);
    options.onStateChange({
      phase,
      id: activeId,
      sourceIndex: liveIndex >= 0 ? liveIndex : initialSourceIndex,
      target: activeTarget,
      rect: sourceSize,
    });
  };

  const paintGhost = () => {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate3d(${ghostX.toFixed(1)}px, ${ghostY.toFixed(1)}px, 0)`;
  };

  const finishToIdle = () => {
    stopFrames();
    detachDragListeners();
    settleSlot.stop();
    releaseCapture();
    setDraggingAttributes(false);
    phase = "idle";
    activeId = null;
    initialSourceIndex = -1;
    pendingItemEl = null;
    activeTarget = null;
    pointerId = -1;
    pointerType = "";
    lastTargetIndex = null;
    emitSnapshot();
  };

  const findItemElement = (id: string): HTMLElement | null =>
    listEl.querySelector<HTMLElement>(`[data-reorder-item="${escapeAttrValue(id)}"]`);

  const measureGhostRect = (itemEl: HTMLElement): ListDragRect => {
    if (options.measureGhost) return options.measureGhost(itemEl);
    const rect = itemEl.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };

  const hitTest = (): VerticalSlotTarget | null => {
    if (!activeId) return null;
    const scrollEl = options.getScrollEl?.();
    if (scrollEl) {
      const scrollRect = scrollEl.getBoundingClientRect();
      if (
        scrollRect.height > 0 &&
        (pointerX < scrollRect.left - xTolerance ||
          pointerX > scrollRect.right + xTolerance ||
          pointerY < scrollRect.top - yTolerance ||
          pointerY > scrollRect.bottom + yTolerance)
      ) {
        return null;
      }
    }
    const itemNodes = [...listEl.querySelectorAll<HTMLElement>(itemSelector)];
    const rects = itemNodes
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const liveIndex = options.getItemIds().indexOf(activeId);
    const sourceIndex = liveIndex >= 0 ? liveIndex : initialSourceIndex;
    const originEl = options.getIndicatorOriginEl?.() ?? listEl;
    return computeVerticalSlotTarget(
      pointerX,
      pointerY,
      listEl.getBoundingClientRect(),
      rects,
      sourceIndex,
      {
        xTolerance,
        yTolerance,
        indicatorOriginY: originEl.getBoundingClientRect().top,
      },
    );
  };

  const evaluateHover = () => {
    if (phase !== "dragging") return;
    const target = hitTest();
    if (!sameSlotTarget(activeTarget, target)) {
      activeTarget = target;
      if (pointerType === "touch") {
        const nextIndex = target ? target.targetIndex : null;
        if (nextIndex !== null && nextIndex !== lastTargetIndex) {
          haptic("select");
        }
        lastTargetIndex = nextIndex;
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

  const settleToItem = (id: string, velocityX: number, velocityY: number) => {
    const el = ghostEl;
    if (!el || prefersReducedMotion()) {
      finishToIdle();
      return;
    }
    phase = "settling";
    activeTarget = null;
    setDraggingAttributes(false);
    stopFrames();
    detachDragListeners();
    releaseCapture();
    emitSnapshot();

    const destItem = findItemElement(id);
    const rect = destItem ? measureGhostRect(destItem) : null;
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      finishToIdle();
      return;
    }

    const vx = clamp(velocityX, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    const vy = clamp(velocityY, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    settleSlot.play({
      channels: [
        { from: ghostX, to: rect.left, velocity: vx, rest: REST_PX },
        { from: ghostY, to: rect.top, velocity: vy, rest: REST_PX },
      ],
      layers: [
        {
          el,
          pose: ([x, y]) => ({
            transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`,
          }),
        },
      ],
      preset: SPRING_UI,
      reducedMotion: prefersReducedMotion,
      onRest: finishToIdle,
    });
  };

  const commitDrag = (itemEl: HTMLElement) => {
    if (phase !== "pending" || !activeId) return;
    if (!options.canStart() || !itemEl.isConnected) {
      finishToIdle();
      return;
    }
    options.onDragStart?.(activeId);
    const rect = measureGhostRect(itemEl);
    if (rect.width === 0 && rect.height === 0) {
      finishToIdle();
      return;
    }
    sourceSize = { width: Math.round(rect.width), height: Math.round(rect.height) };
    grabOffsetX = startX - rect.left;
    grabOffsetY = startY - rect.top;
    ghostX = pointerX - grabOffsetX;
    ghostY = pointerY - grabOffsetY;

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
    lastTargetIndex = null;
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
    evaluateHover();
    syncAutoScroll();
  };

  const resolveHandleItem = (
    target: EventTarget | null,
  ): { id: string; sourceIndex: number; itemEl: HTMLElement } | null => {
    if (!(target instanceof Element)) return null;
    const handleEl = target.closest<HTMLElement>(handleSelector);
    if (!handleEl || !listEl.contains(handleEl)) return null;
    const itemEl = handleEl.closest<HTMLElement>(itemSelector);
    if (!itemEl || !listEl.contains(itemEl)) return null;
    const id = itemEl.dataset.reorderItem;
    if (!id) return null;
    const ids = options.getItemIds();
    if (ids.length < 2) return null;
    const sourceIndex = ids.indexOf(id);
    if (sourceIndex < 0) return null;
    return { id, sourceIndex, itemEl };
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || e.altKey) return;
    if (!options.canStart()) return;
    if (resolveHandleItem(e.target)) e.preventDefault();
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
    const found = resolveHandleItem(e.target);
    if (!found) return;

    phase = "pending";
    activeId = found.id;
    initialSourceIndex = found.sourceIndex;
    pendingItemEl = found.itemEl;
    pointerId = e.pointerId;
    pointerType = e.pointerType;
    startX = pointerX = e.clientX;
    startY = pointerY = e.clientY;
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (phase === "pending") {
      const dist = Math.hypot(pointerX - startX, pointerY - startY);
      if (dist >= MOUSE_DRAG_THRESHOLD_PX && pendingItemEl) {
        commitDrag(pendingItemEl);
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
    const id = activeId;
    const target = activeTarget;
    const vel = tracker.velocity(performance.now());
    if (!id) {
      finishToIdle();
      return;
    }
    if (target) {
      options.onDrop(id, target.targetIndex);
    }
    settleToItem(id, vel.vx, vel.vy);
  };

  const cancel = (pointerStillDown: boolean) => {
    if (phase === "pending") {
      finishToIdle();
      return;
    }
    if (phase !== "dragging" || !activeId) return;
    flushMoveFrame();
    if (pointerStillDown && pointerId >= 0) {
      suppressClickUntilRelease(pointerId);
    } else {
      stopGhostClick?.();
      stopGhostClick = suppressGhostClick(window);
    }
    settleToItem(activeId, 0, 0);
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

  const onVisibilityChange = () => {
    if (document.hidden) cancel(true);
  };

  const onBlur = () => cancel(true);

  const { signal } = listeners;
  listEl.addEventListener("mousedown", onMouseDown, { signal });
  listEl.addEventListener("pointerdown", onPointerDown, { signal });
  listEl.addEventListener("lostpointercapture", onLostPointerCapture, { signal });
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerUp, { signal });
  window.addEventListener("pointercancel", onPointerCancel, { signal });
  window.addEventListener("blur", onBlur, { signal });
  window.addEventListener("keydown", onKeyDown, { capture: true, signal });
  document.addEventListener("visibilitychange", onVisibilityChange, { signal });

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
  };
}
