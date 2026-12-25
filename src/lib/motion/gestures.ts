import { clampUnit } from "../math";
import { prefersReducedMotion } from "../platform/media";
import { onVisibilityChange } from "../platform/wake";
import {
  animateSpring,
  projectMomentum,
  REST_PX,
  settleMs,
  SPRING_FLICK,
  SPRING_UI,
  VelocityTracker,
  type SpringLayer,
  type SpringPreset,
  type SpringState,
  type WaapiSpringHandle,
} from "./spring";

export const DRAG_HYSTERESIS_PX = 10;
export const SCROLL_TOP_COOLDOWN_MS = 100;

const DISMISS_VELOCITY_PX_MS = 0.11;
const DISMISS_RATIO = 0.4;
const FLICK_MIN_PX = 14;
const RUBBERBAND_CONSTANT = 0.55;
const GHOST_CLICK_MS = 100;
const REDUCED_RELEASE_MS = 160;
const RELEASE_CLEANUP_SLACK_MS = 60;
const ARRIVED_PX = { restDelta: 1, restSpeed: Number.POSITIVE_INFINITY };
export const DRAWER_OVERSHOOT_LIMIT_PX = 90;
export const SHEET_OVERSHOOT_LIMIT_PX = 120;
export const NOTICE_OVERSHOOT_LIMIT_PX = 48;

export function rubberband(overshoot: number, dimension: number): number {
  return (
    (overshoot * dimension * RUBBERBAND_CONSTANT) /
    (dimension + RUBBERBAND_CONSTANT * Math.abs(overshoot))
  );
}

export function invertRubberband(displayed: number, dimension: number): number {
  const absY = Math.min(Math.abs(displayed), dimension * 0.99);
  const raw = (absY * dimension) / (RUBBERBAND_CONSTANT * (dimension - absY));
  return Math.sign(displayed) * raw;
}

export function rubberbandSlope(overshoot: number, dimension: number): number {
  const denom = dimension + RUBBERBAND_CONSTANT * Math.abs(overshoot);
  return (RUBBERBAND_CONSTANT * dimension * dimension) / (denom * denom);
}

function dismissThreshold(dimension: number): number {
  return Math.max(48, dimension * DISMISS_RATIO);
}

export function releaseCompletes(
  distance: number,
  dimension: number,
  velocityPxPerSec: number,
): boolean {
  if (velocityPxPerSec < -DISMISS_VELOCITY_PX_MS * 1000) return false;
  const threshold = dismissThreshold(dimension);
  return (
    distance >= threshold ||
    (distance > FLICK_MIN_PX && projectMomentum(distance, velocityPxPerSec) >= threshold)
  );
}

export function classifyAxisDrag(
  along: number,
  across: number,
  lockRatio: number,
): "pending" | "commit" | "abort" {
  if (Math.hypot(along, across) < DRAG_HYSTERESIS_PX) return "pending";
  if (along <= Math.abs(across)) return "abort";
  if (along < DRAG_HYSTERESIS_PX) return "pending";
  return along >= Math.abs(across) * lockRatio ? "commit" : "abort";
}

export function parseTranslate(transform: string): { x: number; y: number } {
  const match = transform.match(/^matrix(3d)?\((.+)\)$/);
  if (!match?.[2]) return { x: 0, y: 0 };
  const values = match[2].split(",").map(Number);
  return match[1]
    ? { x: values[12] ?? 0, y: values[13] ?? 0 }
    : { x: values[4] ?? 0, y: values[5] ?? 0 };
}

export function visibleExtent(full: number, skirt: number, fallback: number): number {
  return full > 0 ? Math.max(1, full - Math.max(0, skirt)) : fallback;
}

function readPx(value: string): number {
  return Number.parseFloat(value) || 0;
}

function readLiveTranslate(el: HTMLElement): { x: number; y: number } {
  return parseTranslate(window.getComputedStyle(el).transform);
}

function translateAlong(axis: "x" | "y", offset: number): string {
  const px = `${offset.toFixed(1)}px`;
  return axis === "x" ? `translate3d(${px}, 0, 0)` : `translate3d(0, ${px}, 0)`;
}

interface ScrollerTopState {
  scrollTop: number;
  scrollLeft: number;
  reachedTopAt: number;
}

function scrollerOwnsDrag(
  target: Element,
  boundary: HTMLElement,
  axis: "x" | "y",
  delta: number,
  startTimeMs: number,
  scrollerState: WeakMap<HTMLElement, ScrollerTopState>,
): boolean {
  for (let cur: Element | null = target; cur && cur !== boundary; cur = cur.parentElement) {
    if (!(cur instanceof HTMLElement)) continue;
    const [position, visible, total] =
      axis === "x"
        ? [cur.scrollLeft, cur.clientWidth, cur.scrollWidth]
        : [cur.scrollTop, cur.clientHeight, cur.scrollHeight];
    if (total <= visible + 1) continue;
    const style = window.getComputedStyle(cur);
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (!["auto", "scroll", "overlay"].includes(overflow)) continue;
    if (axis === "x" && style.touchAction !== "pan-y") return true;
    if (axis === "y" && delta > 0) {
      if (position > 1) return true;
      const state = scrollerState.get(cur);
      if (state && startTimeMs - state.reachedTopAt < SCROLL_TOP_COOLDOWN_MS) return true;
      continue;
    }
    if (delta > 0 ? position > 1 : position + visible < total - 1) return true;
  }
  return false;
}

function hasActiveSelection(): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.toString().length > 0;
}

export function suppressGhostClick(target: EventTarget): () => void {
  const listeners = new AbortController();
  const stop = () => {
    clearTimeout(timer);
    listeners.abort();
  };
  const timer = setTimeout(stop, GHOST_CLICK_MS);
  const options = { capture: true, signal: listeners.signal };
  target.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    },
    options,
  );
  window.addEventListener("pointerdown", stop, options);
  return stop;
}

interface AxisDrag {
  axis: "x" | "y";
  direction: 1 | -1;
  lockRatio: number;
  scrollBoundary: HTMLElement;
  start: () => number;
  applied: (position: number) => number;
  bound?: (position: number) => number;
  scrimAt: (position: number) => number;
  restingAt: () => number;
  render: (position: number, held: boolean, scrimOverride?: number) => void;
  completeAt: () => number;
  cancelAt: () => number;
  shouldComplete: (position: number, velocityPxPerSec: number) => boolean;
  onComplete: (durationMs: number) => void;
  onCancel?: (() => void) | undefined;
  bidirectional?: boolean | undefined;
  afterFirstFrame?: (() => void) | undefined;
  catches?: (() => boolean) | undefined;
  onCatch?: (() => void) | undefined;
  clearsSelection?: boolean | undefined;
  maxHoldBeforeCommitMs?: number | undefined;
  canCommit?: (() => boolean) | undefined;
}

interface AxisDragSurface {
  hostEl: HTMLElement;
  panelEl: HTMLElement;
  getScrimEl: () => HTMLElement | undefined;
  onScrimClaim?: (() => void) | undefined;
  begin: (e: PointerEvent, inFlight: boolean) => AxisDrag | null;
  onFlightRest?: (() => void) | undefined;
}

export interface BottomSheetDragHandle {
  detachScrim: () => { progress: number; velocity: number } | null;
}

interface AxisDragControl {
  dispose: () => void;
  glide: (drag: AxisDrag, from: number, to: number, includeScrim?: boolean) => void;
  stop: () => void;
  detachScrim: () => { progress: number; velocity: number } | null;
  isFlying: () => boolean;
  isHolding: () => boolean;
}

interface Flight {
  drag: AxisDrag;
  target: number;
  motion: WaapiSpringHandle;
  layers: HTMLElement[];
  scrimEl: HTMLElement | undefined;
  hasScrimChannel: boolean;
  watcher: MutationObserver;
}

function readLiveOpacity(el: HTMLElement): number {
  const inline = Number.parseFloat(el.style.opacity);
  if (Number.isFinite(inline)) return clampUnit(inline);
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const computed = Number.parseFloat(window.getComputedStyle(el).opacity);
    if (Number.isFinite(computed)) return clampUnit(computed);
  }
  return el.dataset.state === "open" ? 1 : 0;
}

function bindAxisDrag({
  hostEl,
  panelEl,
  getScrimEl,
  onScrimClaim,
  begin,
  onFlightRest,
}: AxisDragSurface): AxisDragControl {
  const tracker = new VelocityTracker();
  const listeners = new AbortController();
  const scrollerState = new WeakMap<HTMLElement, ScrollerTopState>();

  let drag: AxisDrag | null = null;
  let dragScrimEl: HTMLElement | undefined;
  let dragScrimAnchor: {
    base: number;
    startOpacity: number;
    completeAt: number;
    cancelAt: number;
  } | null = null;
  let committed = false;
  let stopSuppressing: (() => void) | undefined;
  let finishRelease: (() => void) | undefined;
  let flight: Flight | null = null;
  let pointerId = 0;
  let startX = 0;
  let startY = 0;
  let startTimeMs = 0;
  let startTarget: Element = hostEl;
  let base = 0;
  let anchor = 0;
  let position = 0;
  let painting: AxisDrag | null = null;
  let frame = 0;
  let settleFrame = 0;
  let firstFrameHook: (() => void) | undefined;

  const anchoredScrim = (pos: number): number | undefined => {
    if (!dragScrimAnchor) return undefined;
    const { base: anchorBase, startOpacity, completeAt, cancelAt } = dragScrimAnchor;
    const span = completeAt - cancelAt;
    const delta = pos - anchorBase;
    if (delta === 0 || Math.abs(span) < 1) return startOpacity;
    if (delta * span > 0) {
      const toComplete = completeAt - anchorBase;
      if (toComplete * span <= 1) return 0;
      return clampUnit(startOpacity * (1 - clampUnit(delta / toComplete)));
    }
    const toCancel = cancelAt - anchorBase;
    if (toCancel * span >= -1) return 1;
    return clampUnit(startOpacity + (1 - startOpacity) * clampUnit(delta / toCancel));
  };

  const paint = () => {
    frame = 0;
    const target = painting;
    painting = null;
    if (!target) return;
    target.render(position, true, anchoredScrim(position));
    const hook = firstFrameHook;
    firstFrameHook = undefined;
    if (hook && !settleFrame) {
      settleFrame = requestAnimationFrame(() => {
        settleFrame = 0;
        hook();
      });
    }
  };

  const flush = () => {
    if (frame) cancelAnimationFrame(frame);
    paint();
  };

  const afterRelease = (ms: number, settle: () => void) => {
    const ended = new AbortController();
    const finish = () => {
      clearTimeout(timer);
      ended.abort();
      settle();
      finishRelease = undefined;
    };
    const timer = setTimeout(finish, ms + RELEASE_CLEANUP_SLACK_MS);
    panelEl.addEventListener(
      "transitionend",
      (e) => {
        if (e.target === panelEl && e.propertyName === "opacity") finish();
      },
      { signal: ended.signal },
    );
    finishRelease = finish;
  };

  const retire = (current: Flight) => {
    flight = null;
    current.motion.stop();
    current.watcher.disconnect();
    delete panelEl.dataset.gliding;
    if (current.scrimEl) delete current.scrimEl.dataset.gliding;
  };

  const land = () => {
    const current = flight;
    if (!current) return;
    retire(current);
    panelEl.style.transform = "";
    if (current.scrimEl) {
      current.scrimEl.style.opacity = "";
      current.scrimEl.style.pointerEvents = "";
    }
    panelEl.getBoundingClientRect();
    for (const el of current.layers) el.style.transition = "";
  };

  const hold = (): {
    state: SpringState;
    layers: HTMLElement[];
    hadScrim: boolean;
    hasScrimChannel: boolean;
  } | null => {
    const current = flight;
    if (!current) return null;
    const state = current.motion.state();
    const hadScrim = current.scrimEl !== undefined;
    const hasScrimChannel = current.hasScrimChannel;
    retire(current);
    return { state, layers: current.layers, hadScrim, hasScrimChannel };
  };

  const restingAlong = (current: Flight) => {
    const rest = current.drag.restingAt();
    return current.drag.bound?.(rest) ?? rest;
  };

  const retarget = (to: number, preset: SpringPreset) => {
    const current = flight;
    if (!current) return;
    if (Math.abs(to - current.target) <= REST_PX.restDelta) return;
    const live = current.motion.state();
    const livePos = live.value[0] ?? 0;
    const from = current.drag.bound?.(livePos) ?? livePos;
    const flying = current.drag;
    const hadScrim = current.scrimEl !== undefined;
    const includeScrim = to === flying.cancelAt() ? hadScrim : true;
    const scrimFrom =
      includeScrim && current.hasScrimChannel
        ? { progress: clampUnit(live.value[1] ?? 0), velocity: live.velocity[1] ?? 0 }
        : includeScrim && !hadScrim
          ? (() => {
              const targetScrim = getScrimEl();
              return targetScrim
                ? { progress: readLiveOpacity(targetScrim), velocity: 0 }
                : undefined;
            })()
          : undefined;
    retire(current);
    fly(flying, from, live.velocity[0] ?? 0, to, preset, undefined, includeScrim, scrimFrom);
  };

  const fly = (
    flying: AxisDrag,
    from: number,
    velocity: number,
    to: number,
    preset: SpringPreset,
    beforeStart?: () => void,
    includeScrim = true,
    scrimFrom?: { progress: number; velocity: number },
  ) => {
    const scrimEl = includeScrim ? getScrimEl() : undefined;
    if (scrimEl) onScrimClaim?.();
    const layers = scrimEl ? [panelEl, scrimEl] : [panelEl];
    for (const el of layers) {
      el.style.transition = "none";
      delete el.dataset.swiping;
    }
    panelEl.dataset.gliding = "true";
    panelEl.style.transform = "";
    if (scrimEl) {
      scrimEl.dataset.gliding = "true";
      scrimEl.style.opacity = "";
      scrimEl.style.pointerEvents = "";
    }
    beforeStart?.();
    const hasScrimChannel = Boolean(scrimEl && scrimFrom);
    const channels =
      scrimEl && scrimFrom
        ? [
            { from, to, velocity, rest: REST_PX },
            {
              from: scrimFrom.progress,
              to: flying.scrimAt(to),
              velocity: scrimFrom.velocity,
              rest: { restDelta: 0.005, restSpeed: 0.05 },
            },
          ]
        : [{ from, to, velocity, rest: REST_PX }];
    const animLayers: SpringLayer[] = [
      {
        el: panelEl,
        pose: ([p = 0]) => ({ transform: translateAlong(flying.axis, flying.applied(p)) }),
      },
    ];
    if (scrimEl) {
      animLayers.push({
        el: scrimEl,
        pose: hasScrimChannel
          ? ([, s = 0]) => ({ opacity: clampUnit(s).toFixed(3) })
          : ([p = 0]) => ({ opacity: flying.scrimAt(p).toFixed(3) }),
      });
    }
    let nextFlight: Flight | null = null;
    const motion = animateSpring({
      channels,
      layers: animLayers,
      preset,
      reducedMotion: prefersReducedMotion,
      onRest: () => {
        if (nextFlight && flight === nextFlight) {
          land();
          onFlightRest?.();
        }
      },
    });
    const watcher = new MutationObserver(() => {
      if (nextFlight && flight === nextFlight) retarget(restingAlong(flight), SPRING_UI);
    });
    for (const el of layers) {
      watcher.observe(el, { attributes: true, attributeFilter: ["class", "data-state"] });
    }
    nextFlight = { drag: flying, target: to, motion, layers, scrimEl, hasScrimChannel, watcher };
    flight = nextFlight;
    if (!motion.isRunning() || !panelEl.isConnected) land();
  };

  const release = (released: AxisDrag, completed: boolean, velocity: number, disposing = false) => {
    const scrimEl = dragScrimEl ?? getScrimEl();
    const anchoredOpacity = anchoredScrim(position);
    dragScrimEl = undefined;
    dragScrimAnchor = null;
    const reduced = prefersReducedMotion();
    const restAt = completed ? released.completeAt() : released.cancelAt();
    if (!reduced && !disposing) {
      const from = released.bound?.(position) ?? position;
      const durationMs = settleMs(SPRING_FLICK, from - restAt, velocity, ARRIVED_PX);
      const scrimFrom =
        anchoredOpacity !== undefined ? { progress: anchoredOpacity, velocity: 0 } : undefined;
      fly(
        released,
        from,
        velocity,
        restAt,
        SPRING_FLICK,
        () => {
          if (completed) released.onComplete(durationMs);
          else released.onCancel?.();
        },
        true,
        scrimFrom,
      );
      return;
    }
    panelEl.getBoundingClientRect();
    delete panelEl.dataset.swiping;
    delete scrimEl?.dataset.swiping;
    panelEl.getBoundingClientRect();
    if (completed) released.onComplete(REDUCED_RELEASE_MS);
    else if (!disposing) released.onCancel?.();
    if (reduced && !disposing && restAt !== 0) {
      afterRelease(REDUCED_RELEASE_MS, () => {
        panelEl.style.transform = "";
      });
    } else panelEl.style.transform = "";
    if (!scrimEl) return;
    scrimEl.style.opacity = "";
    scrimEl.style.pointerEvents = "";
  };

  const commit = (committing: AxisDrag, slack: number) => {
    committed = true;
    firstFrameHook = committing.afterFirstFrame;
    const held = hold();
    const measured = committing.start();
    const heldPos = held?.state.value[0] ?? 0;
    base = held ? (committing.bound?.(heldPos) ?? heldPos) : measured;
    const scrimEl = getScrimEl();
    dragScrimEl = scrimEl;
    dragScrimAnchor = null;
    if (scrimEl && held) {
      if (!held.hadScrim) {
        const startOpacity = readLiveOpacity(scrimEl);
        if (Math.abs(startOpacity - committing.scrimAt(base)) > 0.01) {
          dragScrimAnchor = {
            base,
            startOpacity,
            completeAt: committing.completeAt(),
            cancelAt: committing.cancelAt(),
          };
        }
      } else if (held.hasScrimChannel) {
        const startOpacity = clampUnit(held.state.value[1] ?? committing.scrimAt(base));
        if (Math.abs(startOpacity - committing.scrimAt(base)) > 0.01) {
          dragScrimAnchor = {
            base,
            startOpacity,
            completeAt: committing.completeAt(),
            cancelAt: committing.cancelAt(),
          };
        }
      }
    }
    if (scrimEl) onScrimClaim?.();
    panelEl.dataset.swiping = "true";
    if (scrimEl) scrimEl.dataset.swiping = "true";
    for (const el of held?.layers ?? []) el.style.transition = "";
    anchor = (committing.axis === "x" ? startX : startY) + committing.direction * slack;
    const settling = finishRelease;
    settling?.();
    if (settling || held) committing.render(base, true, anchoredScrim(base));
    if (committing.clearsSelection) window.getSelection()?.removeAllRanges();
    try {
      hostEl.setPointerCapture(pointerId);
    } catch {
      void 0;
    }
    tracker.reset();
    tracker.add(base, 0, startTimeMs);
  };

  const follow = (following: AxisDrag, e: PointerEvent) => {
    position = base + ((following.axis === "x" ? e.clientX : e.clientY) - anchor);
    tracker.add(position, 0, performance.now());
    painting = following;
    if (!frame) frame = requestAnimationFrame(paint);
  };

  const abort = () => {
    const aborted = drag;
    if (!aborted) return;
    drag = null;
    if (!committed) return;
    flush();
    try {
      hostEl.releasePointerCapture(pointerId);
    } catch {
      void 0;
    }
    release(aborted, false, 0);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (drag) {
      if (!e.isPrimary) return;
      abort();
    }
    const target = e.target as Element;
    const next = begin(e, flight !== null);
    if (!next?.catches?.() && target.closest('input, textarea, select, [contenteditable="true"]'))
      return;
    drag = next;
    committed = false;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    startTimeMs = performance.now();
    startTarget = target;
    tracker.reset();
    if (!drag?.catches?.()) return;
    commit(drag, 0);
    follow(drag, e);
    flush();
    drag.onCatch?.();
  };

  const onScroll = (e: Event) => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || target === hostEl) return;
    const top = target.scrollTop;
    const left = target.scrollLeft;
    const prev = scrollerState.get(target);
    if (prev?.scrollTop === top && prev.scrollLeft !== left) {
      prev.scrollLeft = left;
      return;
    }
    const reachedTopAt = top <= 1 ? performance.now() : Number.NEGATIVE_INFINITY;
    scrollerState.set(target, { scrollTop: top, scrollLeft: left, reachedTopAt });
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const [along, across] = drag.axis === "x" ? [dx, dy] : [dy, dx];

    if (!committed) {
      const directed = drag.bidirectional ? Math.abs(along) : along * drag.direction;
      const verdict = classifyAxisDrag(directed, across, drag.lockRatio);
      if (verdict === "pending") return;
      if (
        verdict === "abort" ||
        (drag.canCommit && !drag.canCommit()) ||
        performance.now() - startTimeMs >
          (drag.maxHoldBeforeCommitMs ?? Number.POSITIVE_INFINITY) ||
        hasActiveSelection() ||
        scrollerOwnsDrag(
          startTarget,
          drag.scrollBoundary,
          drag.axis,
          along,
          startTimeMs,
          scrollerState,
        )
      ) {
        drag = null;
        return;
      }
      const slack =
        drag.bidirectional && along * drag.direction < 0 ? -DRAG_HYSTERESIS_PX : DRAG_HYSTERESIS_PX;
      commit(drag, slack);
    }
    follow(drag, e);
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (!drag || e.pointerId !== pointerId) return;
    const released = drag;
    drag = null;
    if (!committed) return;
    flush();
    stopSuppressing = suppressGhostClick(hostEl);
    const velocity = tracker.velocity(performance.now()).vx;
    const completed = e.type === "pointerup" && released.shouldComplete(position, velocity);
    release(released, completed, velocity);
  };

  const { signal } = listeners;
  hostEl.addEventListener("scroll", onScroll, { capture: true, passive: true, signal });
  hostEl.addEventListener("pointerdown", onPointerDown, { signal });
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerEnd, { signal });
  window.addEventListener("pointercancel", onPointerEnd, { signal });
  window.addEventListener("blur", abort, { signal });
  document.addEventListener(
    "selectionchange",
    () => {
      if (drag && !committed && hasActiveSelection()) drag = null;
    },
    { signal },
  );
  onVisibilityChange(
    (hidden) => {
      if (hidden) abort();
    },
    { signal },
  );
  hostEl.addEventListener(
    "lostpointercapture",
    (e) => {
      if (committed && e.target === hostEl && e.pointerId === pointerId) abort();
    },
    { signal },
  );

  return {
    dispose: () => {
      listeners.abort();
      stopSuppressing?.();
      if (frame) cancelAnimationFrame(frame);
      if (settleFrame) cancelAnimationFrame(settleFrame);
      frame = settleFrame = 0;
      painting = null;
      firstFrameHook = undefined;
      if (drag && committed) release(drag, false, 0, true);
      drag = null;
      if (flight && !panelEl.isConnected) land();
      else if (flight) retarget(restingAlong(flight), SPRING_UI);
      else if (!panelEl.style.transform) finishRelease?.();
    },
    glide: (gliding, from, to, includeScrim = true) => {
      if (flight) retarget(to, SPRING_UI);
      else if (Math.abs(to - from) > REST_PX.restDelta) {
        fly(gliding, from, 0, to, SPRING_UI, undefined, includeScrim);
      }
    },
    stop: () => {
      if (drag && committed) {
        flush();
        release(drag, false, 0, true);
      }
      drag = null;
      dragScrimEl = undefined;
      dragScrimAnchor = null;
      land();
    },
    detachScrim: () => {
      const current = flight;
      if (current?.scrimEl) {
        const prevScrim = current.scrimEl;
        const live = current.motion.state();
        const livePos = live.value[0] ?? 0;
        const from = current.drag.bound?.(livePos) ?? livePos;
        const progress = current.hasScrimChannel
          ? clampUnit(live.value[1] ?? current.drag.scrimAt(from))
          : current.drag.scrimAt(from);
        const slope = (current.drag.scrimAt(from + 1) - current.drag.scrimAt(from - 1)) / 2;
        const liveVel = live.velocity[0] ?? 0;
        const velocity = current.hasScrimChannel ? (live.velocity[1] ?? 0) : slope * liveVel;
        retire(current);
        prevScrim.style.transition = "";
        prevScrim.style.opacity = "";
        prevScrim.style.pointerEvents = "";
        fly(current.drag, from, liveVel, current.target, SPRING_UI, undefined, false);
        return { progress, velocity };
      }
      if (drag && committed && dragScrimEl) {
        const prevScrim = dragScrimEl;
        const progress = anchoredScrim(position) ?? drag.scrimAt(position);
        dragScrimEl = undefined;
        dragScrimAnchor = null;
        delete prevScrim.dataset.swiping;
        prevScrim.style.opacity = "";
        prevScrim.style.pointerEvents = "";
        return { progress, velocity: 0 };
      }
      return null;
    },
    isFlying: () => flight !== null,
    isHolding: () => drag !== null && committed,
  };
}

function isPointInside(el: HTMLElement, x: number, y: number): boolean {
  const rect = el.getBoundingClientRect();
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

interface BottomSheetDragOptions {
  sheetEl: HTMLElement;
  scrimEl?: HTMLElement | undefined;
  getScrimEl?: (() => HTMLElement | undefined) | undefined;
  animateScrimOnEnter?: (() => boolean) | undefined;
  onScrimClaim?: (() => void) | undefined;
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
  onCatch?: (() => void) | undefined;
  dragHandle?: (() => HTMLElement | null | undefined) | undefined;
  grabber?: (() => HTMLElement | null | undefined) | undefined;
}

const GESTURE_IGNORE_SELECTOR = "[data-gesture-ignore]";

function isGestureIgnored(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return typeof el?.closest === "function" && el.closest(GESTURE_IGNORE_SELECTOR) !== null;
}

function isGestureLocked(el: HTMLElement): boolean {
  return el.dataset.gestureLock === "true";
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
    start: () => {
      measure();
      return Math.max(0, readLiveTranslate(sheetEl).y);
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
    measure();
    const includeScrim = open ? (animateScrimOnEnter?.() ?? true) : true;
    control.glide(guarded, open ? height() : 0, open ? 0 : height(), includeScrim);
  });
  watcher.observe(sheetEl, { attributes: true, attributeFilter: ["class", "data-state"] });

  return () => {
    onControl?.(null);
    watcher.disconnect();
    control.dispose();
  };
}

interface MobileDrawerDragOptions {
  shellEl: HTMLElement;
  mainEl: HTMLElement;
  asideEl: HTMLElement;
  getScrimEl: () => HTMLElement | undefined;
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

  const measureLiveX = () => {
    width = visibleExtent(
      asideEl.offsetWidth,
      readPx(window.getComputedStyle(asideEl).paddingLeft),
      Math.min(window.innerWidth * 0.82, 320),
    );
    return readLiveTranslate(asideEl).x;
  };
  const clampToDrawer = (x: number) => Math.max(-width, Math.min(0, x));

  const closing: AxisDrag = {
    axis: "x",
    direction: -1,
    lockRatio: 1.2,
    scrollBoundary: asideEl,
    start: () => {
      onDragStart?.();
      return clampToDrawer(measureLiveX());
    },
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
    lockRatio: 1.5,
    scrollBoundary: mainEl,
    start: () => {
      onDragStart?.();
      const liveX = measureLiveX();
      const hiddenAtRest =
        Math.abs(liveX) < 1 && Number.parseFloat(window.getComputedStyle(asideEl).opacity) < 0.05;
      return hiddenAtRest ? -width : clampToDrawer(liveX);
    },
    applied,
    bound,
    scrimAt,
    restingAt: () => (isOpen() ? 0 : -width),
    render,
    completeAt: () => 0,
    cancelAt: () => (isOpen() ? 0 : -width),
    shouldComplete: (x, velocity) => releaseCompletes(x + width, width, velocity),
    clearsSelection: true,
    maxHoldBeforeCommitMs: 280,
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
    measureLiveX();
    control.glide(open ? opening : closing, open ? -width : 0, open ? 0 : -width);
  });
  watcher.observe(asideEl, { attributes: true, attributeFilter: ["class", "data-state"] });

  return () => {
    watcher.disconnect();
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
    start: () => {
      measure();
      return Math.min(0, readLiveTranslate(noticeEl).y);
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
