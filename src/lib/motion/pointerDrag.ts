import { flush } from "solid-js";
import type { Rect } from "../platform/geometry";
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

export interface DragRect extends Rect {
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

export type PointerDragEngine = ReturnType<typeof createPointerDragEngine>;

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
  const { left, right, top, bottom, height } = scrollRect;
  if (![clientX, clientY, left, right, top, bottom, height].every(Number.isFinite)) return 0;
  if (![scrollTop, scrollHeight, clientHeight].every(Number.isFinite)) return 0;
  const maxScroll = scrollHeight - clientHeight;
  if (maxScroll <= 0 || height <= 0 || clientX < left - 24 || clientX > right + 24) return 0;
  const distTop = clientY - top;
  const up = distTop >= 0 && distTop < AUTO_SCROLL_EDGE_PX && scrollTop > 0;
  const distance = up ? distTop : bottom - clientY;
  if (distance < 0 || distance >= AUTO_SCROLL_EDGE_PX || (!up && scrollTop >= maxScroll)) return 0;
  const ratio = (AUTO_SCROLL_EDGE_PX - distance) / AUTO_SCROLL_EDGE_PX;
  const speed = AUTO_SCROLL_MIN_PX_SEC + ratio * ratio * AUTO_SCROLL_MAX_EXTRA_PX_SEC;
  return up ? -speed : speed;
}

export function measureDragRect(el: HTMLElement): DragRect {
  return el.getBoundingClientRect();
}

function ghostPose(x = 0, y = 0) {
  return { transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)` };
}

export function createPointerDragEngine<Item, Target>(options: PointerDragOptions<Item, Target>) {
  const { listEl } = options;
  const measureRect = options.measureSourceRect ?? measureDragRect;
  const listeners = new AbortController();
  const tracker = new VelocityTracker();
  const settleSlot = createSpringSlot();

  type Pointer = { item: Item; pointerId: number; touch: boolean };
  type Pending = Pointer & { phase: "pending"; sourceEl: HTMLElement };
  type Active = Pointer &
    ActivePointerDrag<Target> & {
      offsetX: number;
      offsetY: number;
      lastHaptic: string | null;
    };
  let state: Pending | Active | null = null;
  let startX = 0;
  let startY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let ghostX = 0;
  let ghostY = 0;
  let ghostEl: HTMLElement | undefined;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let dragFrame = 0;
  let lastScrollTime = 0;
  let phaseListeners: AbortController | undefined;
  let stopGhostClick: (() => void) | undefined;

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

  const clearPhase = () => {
    clearTimeout(longPressTimer);
    longPressTimer = undefined;
    phaseListeners?.abort();
    phaseListeners = undefined;
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = lastScrollTime = 0;
  };

  const suppressClick = (untilRelease?: number) => {
    stopGhostClick?.();
    if (untilRelease === undefined) {
      stopGhostClick = suppressGhostClick(window);
      return;
    }
    const ac = new AbortController();
    const opts = { capture: true, signal: ac.signal };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId === untilRelease) suppressClick();
    };
    stopGhostClick = () => ac.abort();
    window.addEventListener("pointerup", onEnd, opts);
    window.addEventListener("pointercancel", onEnd, opts);
    window.addEventListener("pointerdown", stopGhostClick, opts);
  };

  const releaseCapture = () => {
    if (!state || state.pointerId < 0) return;
    try {
      listEl.releasePointerCapture(state.pointerId);
    } catch {
      void 0;
    }
  };

  const emitSnapshot = ({ phase, item, target, rect }: Active) =>
    options.onStateChange({ phase, item, target, rect });

  const paintGhost = () => {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate3d(${ghostX.toFixed(1)}px, ${ghostY.toFixed(1)}px, 0)`;
  };

  const finishToIdle = () => {
    clearPhase();
    settleSlot.stop();
    releaseCapture();
    setDraggingAttributes(false);
    state = null;
    options.onReset?.();
    options.onStateChange({ phase: "idle" });
  };

  const evaluateHover = (initial = false) => {
    if (state?.phase !== "dragging") return;
    const target = options.hitTest(state.item, { x: pointerX, y: pointerY, startX, startY });
    if (options.sameTarget(state.target, target)) return;
    state.target = target;
    if (state.touch) {
      const key = options.targetHapticKey(target);
      if (!initial && key !== null && key !== state.lastHaptic) haptic("select");
      state.lastHaptic = key;
    }
    emitSnapshot(state);
  };

  const scheduleDragFrame = () => {
    if (!dragFrame) dragFrame = requestAnimationFrame(runDragFrame);
  };

  const runDragFrame = (now: number) => {
    dragFrame = 0;
    if (state?.phase !== "dragging") return;
    ghostX = pointerX - state.offsetX;
    ghostY = pointerY - state.offsetY;
    evaluateHover();
    const scrollEl = options.getScrollEl?.();
    let nextTop: number | null = null;
    if (scrollEl) {
      const scrollTop = scrollEl.scrollTop;
      const scrollHeight = scrollEl.scrollHeight;
      const clientHeight = scrollEl.clientHeight;
      const speed = computeAutoScrollVelocity(
        pointerX,
        pointerY,
        scrollEl.getBoundingClientRect(),
        scrollTop,
        scrollHeight,
        clientHeight,
      );
      if (speed !== 0) {
        const dt = lastScrollTime > 0 ? clamp((now - lastScrollTime) / 1000, 0, 0.05) : 1 / 60;
        const maxScroll = Math.max(0, scrollHeight - clientHeight);
        const candidate = clamp(scrollTop + speed * dt, 0, maxScroll);
        if (candidate !== scrollTop) {
          lastScrollTime = now;
          nextTop = candidate;
        } else {
          lastScrollTime = 0;
        }
      } else {
        lastScrollTime = 0;
      }
    } else {
      lastScrollTime = 0;
    }
    paintGhost();
    if (nextTop !== null && scrollEl) {
      scrollEl.scrollTop = nextTop;
      scheduleDragFrame();
    }
  };

  const flushMoveFrame = () => {
    if (dragFrame) {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
    }
    if (state?.phase !== "dragging") return;
    ghostX = pointerX - state.offsetX;
    ghostY = pointerY - state.offsetY;
    evaluateHover();
    paintGhost();
  };

  const endDrag = (reason: "drop" | "cancel" | "interrupt") => {
    const active = state;
    if (active?.phase === "pending") {
      finishToIdle();
      return;
    }
    if (active?.phase !== "dragging") return;
    flushMoveFrame();
    suppressClick(reason === "interrupt" && active.pointerId >= 0 ? active.pointerId : undefined);
    if (state !== active) return;
    const velocity = reason === "drop" ? tracker.velocity(performance.now()) : null;
    if (velocity) {
      options.onDrop(active.item, active.target);
      if (state !== active) return;
    }

    const el = ghostEl;
    if (!el || prefersReducedMotion()) {
      finishToIdle();
      return;
    }
    active.phase = "settling";
    active.target = null;
    options.onSettleStart?.();
    setDraggingAttributes(false);
    clearPhase();
    releaseCapture();
    emitSnapshot(active);
    if (state !== active) return;

    const rect = options.resolveSettleRect(active.item);
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      finishToIdle();
      return;
    }
    const limit = (v: number) =>
      clamp(v, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    const lead =
      rect.indent === undefined
        ? undefined
        : (el.querySelector<HTMLElement>("[data-drag-lead]") ?? undefined);
    const indent = rect.indent ?? 0;
    const rest = lead ? LEAD_REST : REST_PX;
    if (lead) lead.style.paddingRight = `${indent}px`;
    settleSlot.play({
      channels: [
        { from: ghostX, to: rect.left, velocity: limit(velocity?.vx ?? 0), rest },
        { from: ghostY, to: rect.top, velocity: limit(velocity?.vy ?? 0), rest },
        { from: active.rect.indent ?? 0, to: indent, rest },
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

  const commitDrag = () => {
    const pending = state;
    if (pending?.phase !== "pending") return;
    const { sourceEl, item, pointerId, touch } = pending;
    if (!options.canStart() || !sourceEl.isConnected) {
      finishToIdle();
      return;
    }
    clearPhase();
    options.onDragStart?.(item);
    if (state !== pending) return;
    const { width, height, indent, left, top } = measureRect(sourceEl);
    if (width === 0 && height === 0) {
      finishToIdle();
      return;
    }
    const active: Active = {
      phase: "dragging",
      item,
      pointerId,
      touch,
      target: null,
      lastHaptic: null,
      rect:
        indent === undefined
          ? { width: Math.round(width), height: Math.round(height) }
          : { width, height, indent },
      offsetX: startX - left,
      offsetY: startY - top,
    };
    ghostX = pointerX - active.offsetX;
    ghostY = pointerY - active.offsetY;
    options.onBeforeCommit?.(item, { x: startX, y: startY });
    if (state !== pending) return;

    phaseListeners = new AbortController();
    const { signal } = phaseListeners;
    if (touch) {
      window.getSelection()?.removeAllRanges();
      haptic("select");
      window.addEventListener("touchmove", (ev) => ev.preventDefault(), { passive: false, signal });
    }
    options.getScrollEl?.()?.addEventListener("scroll", scheduleDragFrame, {
      passive: true,
      signal,
    });

    state = active;
    setDraggingAttributes(true);
    try {
      listEl.setPointerCapture(pointerId);
    } catch {
      void 0;
    }
    tracker.reset();
    tracker.add(ghostX, ghostY);
    emitSnapshot(active);
    flush();
    evaluateHover(true);
    const scrollEl = options.getScrollEl?.();
    const shouldAutoScroll =
      scrollEl !== undefined &&
      computeAutoScrollVelocity(
        pointerX,
        pointerY,
        scrollEl.getBoundingClientRect(),
        scrollEl.scrollTop,
        scrollEl.scrollHeight,
        scrollEl.clientHeight,
      ) !== 0;
    paintGhost();
    if (shouldAutoScroll) {
      lastScrollTime = 0;
      scheduleDragFrame();
    }
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || e.altKey) return;
    if (!options.canStart()) return;
    if (options.resolveDraggable(e.target)) e.preventDefault();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary) {
      if (state?.phase === "pending") finishToIdle();
      return;
    }
    if ((e.pointerType === "mouse" && e.button !== 0) || e.altKey) return;
    if (state?.phase === "settling") finishToIdle();
    if (state || !options.canStart()) return;
    const found = options.resolveDraggable(e.target);
    if (!found) return;

    const touch = e.pointerType === "touch";
    state = { phase: "pending", ...found, pointerId: e.pointerId, touch };
    startX = pointerX = e.clientX;
    startY = pointerY = e.clientY;
    if (touch && options.touchLongPress) {
      phaseListeners = new AbortController();
      options.getScrollEl?.()?.addEventListener("scroll", finishToIdle, {
        passive: true,
        signal: phaseListeners.signal,
      });
      longPressTimer = setTimeout(commitDrag, options.touchLongPress.delayMs);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!state || e.pointerId !== state.pointerId) return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (state.phase === "pending") {
      const dist = Math.hypot(pointerX - startX, pointerY - startY);
      if (state.touch && options.touchLongPress) {
        if (dist > options.touchLongPress.slopPx) finishToIdle();
      } else if (dist >= MOUSE_DRAG_THRESHOLD_PX) commitDrag();
      return;
    }
    if (state.phase !== "dragging") return;
    tracker.add(pointerX - state.offsetX, pointerY - state.offsetY);
    scheduleDragFrame();
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (e.pointerId !== state?.pointerId) return;
    if (e.type === "pointerup") {
      pointerX = e.clientX;
      pointerY = e.clientY;
      endDrag("drop");
    } else endDrag("cancel");
  };

  const interrupt = () => endDrag("interrupt");
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (state?.phase === "dragging") {
      e.preventDefault();
      e.stopPropagation();
    }
    interrupt();
  };

  const onLostPointerCapture = (e: PointerEvent) => {
    if (state?.phase === "dragging" && e.target === listEl && e.pointerId === state.pointerId)
      interrupt();
  };

  const { signal } = listeners;
  if (options.preventMouseDown) {
    listEl.addEventListener("mousedown", onMouseDown, { signal });
  }
  listEl.addEventListener("pointerdown", onPointerDown, { signal });
  listEl.addEventListener("lostpointercapture", onLostPointerCapture, { signal });
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerEnd, { signal });
  window.addEventListener("pointercancel", onPointerEnd, { signal });
  window.addEventListener("blur", interrupt, { signal });
  window.addEventListener("keydown", onKeyDown, { capture: true, signal });
  onVisibilityChange(
    (hidden) => {
      if (hidden) interrupt();
    },
    { signal },
  );

  return {
    dispose: () => {
      listeners.abort();
      stopGhostClick?.();
      stopGhostClick = undefined;
      finishToIdle();
    },
    cancelImmediate: finishToIdle,
    setGhostEl: (el: HTMLElement | undefined) => {
      ghostEl = el;
      if (el && state && state.phase !== "pending") paintGhost();
    },
    reevaluateHover: () => evaluateHover(),
  };
}
