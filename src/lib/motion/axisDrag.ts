import { clamp, clampUnit } from "../math";
import { prefersReducedMotion } from "../platform/media";
import { onVisibilityChange } from "../platform/wake";
import {
  classifyAxisDrag,
  DRAG_HYSTERESIS_PX,
  FLICK_MIN_PX,
  hasActiveSelection,
  readLiveOpacity,
  scrollerOwnsDrag,
  suppressGhostClick,
  translateAlong,
  type ScrollerTopState,
} from "./gestureMath";
import {
  animateSpring,
  REST_PX,
  settleMs,
  SPRING_FLICK,
  SPRING_UI,
  VELOCITY_WINDOW_MS,
  VelocityTracker,
  type SpringChannel,
  type SpringLayer,
  type SpringPreset,
  type WaapiSpringHandle,
} from "./spring";

const REDUCED_RELEASE_MS = 160;
const RELEASE_CLEANUP_SLACK_MS = 60;
const COMMIT_SEED_MIN_DT_MS = 8;
const COMMIT_SEED_MAX_DT_MS = 16;
const COMMIT_SEED_REVERSAL_PX = 6;
const TOUCH_GUARD_MIN_PX = 6;
const ARRIVED_PX = { restDelta: 1, restSpeed: Number.POSITIVE_INFINITY };

export interface AxisDrag {
  axis: "x" | "y";
  direction: 1 | -1;
  lockRatio: number;
  scrollBoundary: HTMLElement;
  start: (flightPosition: number | undefined) => number;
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

export interface AxisDragSurface {
  hostEl: HTMLElement;
  panelEl: HTMLElement;
  getScrimEl: () => HTMLElement | undefined;
  begin: (e: PointerEvent, inFlight: boolean) => AxisDrag | null;
  onFlightRest?: (() => void) | undefined;
  guardTouchMove?: boolean | undefined;
}

interface Pending {
  phase: "pending";
  drag: AxisDrag;
  pointerId: number;
  target: Element;
  startX: number;
  startY: number;
  startTimeMs: number;
  lastPendingTimeMs: number;
}

interface Holding {
  phase: "holding";
  drag: AxisDrag;
  pointerId: number;
  base: number;
  anchor: number;
  position: number;
  scrimEl?: HTMLElement;
  scrimAnchor?: { startOpacity: number; completeAt: number; cancelAt: number };
  seed: { commitTimeMs: number; peakPos: number; peakTimeMs: number } | null;
}

interface ScrimState {
  progress: number;
  velocity: number;
}

interface Flight {
  drag: AxisDrag;
  target: number;
  motion: WaapiSpringHandle;
  layers: HTMLElement[];
  scrimEl: HTMLElement | undefined;
  watcher: MutationObserver;
}

export function dragTarget({ target }: PointerEvent) {
  const element = typeof Element === "undefined" ? HTMLElement : Element;
  return target instanceof element ? target : null;
}

export function bindAxisDrag({
  hostEl,
  panelEl,
  getScrimEl,
  begin,
  onFlightRest,
  guardTouchMove,
}: AxisDragSurface) {
  const tracker = new VelocityTracker();
  const listeners = new AbortController();
  const scrollerState = new WeakMap<HTMLElement, ScrollerTopState>();

  let pointer: Pending | Holding | null = null;
  let stopSuppressing: (() => void) | undefined;
  let finishRelease: (() => void) | undefined;
  let flight: Flight | null = null;
  let flightToken = 0;
  let painting: Holding | null = null;
  let frame = 0;
  let settleFrame = 0;
  let firstFrameHook: (() => void) | undefined;

  const anchoredScrim = ({ position, base, scrimAnchor }: Holding) => {
    if (!scrimAnchor) return undefined;
    const { startOpacity, completeAt, cancelAt } = scrimAnchor;
    const span = completeAt - cancelAt;
    const delta = position - base;
    if (delta === 0 || Math.abs(span) < 1) return startOpacity;
    if (delta * span > 0) {
      const toComplete = completeAt - base;
      if (toComplete * span <= 1) return 0;
      return clampUnit(startOpacity * (1 - clampUnit(delta / toComplete)));
    }
    const toCancel = cancelAt - base;
    if (toCancel * span >= -1) return 1;
    return clampUnit(startOpacity + (1 - startOpacity) * clampUnit(delta / toCancel));
  };

  const paint = () => {
    frame = 0;
    const target = painting;
    painting = null;
    if (!target) return;
    target.drag.render(target.position, true, anchoredScrim(target));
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

  const clearFirstFrameHook = () => {
    firstFrameHook = undefined;
    if (settleFrame) {
      cancelAnimationFrame(settleFrame);
      settleFrame = 0;
    }
  };

  const afterReducedRelease = () => {
    const ended = new AbortController();
    const finish = () => {
      clearTimeout(timer);
      ended.abort();
      panelEl.style.transform = "";
      finishRelease = undefined;
    };
    const timer = setTimeout(finish, REDUCED_RELEASE_MS + RELEASE_CLEANUP_SLACK_MS);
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
    for (const el of current.layers) delete el.dataset.gliding;
  };

  const resetScrim = (el: HTMLElement | undefined) => {
    if (!el) return;
    el.style.opacity = "";
    el.style.pointerEvents = "";
  };

  const land = () => {
    const current = flight;
    if (!current) return;
    retire(current);
    panelEl.style.transform = "";
    resetScrim(current.scrimEl);
    for (const el of current.layers) el.style.transition = "";
  };

  const retarget = (to: number) => {
    const current = flight;
    if (!current || Math.abs(to - current.target) <= REST_PX.restDelta) return;
    const { drag, motion, scrimEl } = current;
    const live = motion.state();
    const pos = live.value[0] ?? 0;
    const from = drag.bound?.(pos) ?? pos;
    const includeScrim = to !== drag.cancelAt() || !!scrimEl;
    let scrimFrom: ScrimState | undefined;
    if (live.value[1] !== undefined) {
      scrimFrom = { progress: clampUnit(live.value[1]), velocity: live.velocity[1] ?? 0 };
    } else if (includeScrim && !scrimEl) {
      const target = getScrimEl();
      if (target) scrimFrom = { progress: readLiveOpacity(target), velocity: 0 };
    }
    retire(current);
    fly(drag, from, live.velocity[0] ?? 0, to, SPRING_UI, undefined, includeScrim, scrimFrom);
  };

  const fly = (
    flying: AxisDrag,
    from: number,
    velocity: number,
    to: number,
    preset: SpringPreset,
    beforeStart?: () => void,
    includeScrim = true,
    scrimFrom?: ScrimState,
  ) => {
    const scrimEl = includeScrim ? getScrimEl() : undefined;
    const layers = scrimEl ? [panelEl, scrimEl] : [panelEl];
    for (const el of layers) {
      el.style.transition = "none";
      delete el.dataset.swiping;
      el.dataset.gliding = "true";
    }
    panelEl.style.transform = "";
    resetScrim(scrimEl);
    const startToken = ++flightToken;
    beforeStart?.();
    if (flightToken !== startToken) {
      for (const el of layers) {
        delete el.dataset.gliding;
        el.style.transition = "";
      }
      return;
    }
    const channels: SpringChannel[] = [{ from, to, velocity, rest: REST_PX }];
    if (scrimEl && scrimFrom) {
      channels.push({
        from: scrimFrom.progress,
        to: flying.scrimAt(to),
        velocity: scrimFrom.velocity,
        rest: { restDelta: 0.005, restSpeed: 0.05 },
      });
    }
    const animLayers: SpringLayer[] = [
      {
        el: panelEl,
        pose: ([p = 0]) => ({ transform: translateAlong(flying.axis, flying.applied(p)) }),
      },
      {
        el: scrimEl,
        pose: scrimFrom
          ? ([, s = 0]) => ({ opacity: clampUnit(s).toFixed(3) })
          : ([p = 0]) => ({ opacity: flying.scrimAt(p).toFixed(3) }),
      },
    ];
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
      if (!nextFlight || flight !== nextFlight) return;
      const rest = flying.restingAt();
      retarget(flying.bound?.(rest) ?? rest);
    });
    for (const el of layers) {
      watcher.observe(el, { attributes: true, attributeFilter: ["class", "data-state"] });
    }
    nextFlight = { drag: flying, target: to, motion, layers, scrimEl, watcher };
    flight = nextFlight;
    if (!motion.isRunning() || !panelEl.isConnected) land();
  };

  const release = (active: Holding, outcome: "complete" | "cancel" | "clear", velocity: number) => {
    const { drag, position } = active;
    const completed = outcome === "complete";
    if (!completed) clearFirstFrameHook();
    const scrimEl = active.scrimEl ?? getScrimEl();
    const reduced = prefersReducedMotion();
    const restAt = completed ? drag.completeAt() : drag.cancelAt();
    const notify = (durationMs: number) => {
      if (completed) drag.onComplete(durationMs);
      else if (outcome === "cancel") drag.onCancel?.();
    };
    if (!reduced && outcome !== "clear") {
      const from = drag.bound?.(position) ?? position;
      const durationMs = settleMs(SPRING_FLICK, from - restAt, velocity, ARRIVED_PX);
      const progress = anchoredScrim(active);
      const scrimFrom = progress === undefined ? undefined : { progress, velocity: 0 };
      fly(drag, from, velocity, restAt, SPRING_FLICK, () => notify(durationMs), true, scrimFrom);
      return;
    }
    panelEl.getBoundingClientRect();
    delete panelEl.dataset.swiping;
    delete scrimEl?.dataset.swiping;
    panelEl.getBoundingClientRect();
    notify(REDUCED_RELEASE_MS);
    if (outcome !== "clear" && restAt !== 0) afterReducedRelease();
    else panelEl.style.transform = "";
    resetScrim(scrimEl);
  };

  const commit = (pending: Pending, slack: number, nowMs: number) => {
    const { drag, pointerId, startX, startY, lastPendingTimeMs } = pending;
    const active: Holding = {
      phase: "holding",
      drag,
      pointerId,
      anchor: (drag.axis === "x" ? startX : startY) + drag.direction * slack,
      base: 0,
      position: 0,
      seed: null,
    };
    pointer = active;
    firstFrameHook = drag.afterFirstFrame;
    const held = flight;
    const live = held?.motion.state();
    const base = drag.start(live?.value[0]);
    active.position = active.base = base;
    if (held) retire(held);
    const scrimEl = getScrimEl();
    if (scrimEl) {
      active.scrimEl = scrimEl;
      let startOpacity = live?.value[1];
      if (startOpacity !== undefined) startOpacity = clampUnit(startOpacity);
      else if (held && !held.scrimEl) startOpacity = readLiveOpacity(scrimEl);
      if (startOpacity !== undefined && Math.abs(startOpacity - drag.scrimAt(base)) > 0.01) {
        active.scrimAnchor = {
          startOpacity,
          completeAt: drag.completeAt(),
          cancelAt: drag.cancelAt(),
        };
      }
      scrimEl.dataset.swiping = "true";
    }
    panelEl.dataset.swiping = "true";
    for (const el of held?.layers ?? []) el.style.transition = "";
    const settling = finishRelease;
    settling?.();
    if (settling || held) drag.render(base, true, anchoredScrim(active));
    if (drag.clearsSelection) window.getSelection()?.removeAllRanges();
    try {
      hostEl.setPointerCapture(pointerId);
    } catch {
      void 0;
    }
    const elapsed = nowMs - lastPendingTimeMs;
    const seedDt = elapsed > 0 ? clamp(elapsed, COMMIT_SEED_MIN_DT_MS, COMMIT_SEED_MAX_DT_MS) : 0;
    tracker.reset();
    tracker.add(base, 0, nowMs - seedDt);
    if (seedDt) active.seed = { commitTimeMs: nowMs, peakPos: base, peakTimeMs: nowMs };
    return active;
  };

  const follow = (active: Holding, e: PointerEvent, now: number) => {
    const { drag, base, anchor, seed } = active;
    const position = base + ((drag.axis === "x" ? e.clientX : e.clientY) - anchor);
    if (e.type === "pointerup" && position === active.position) return;
    active.position = position;
    if (seed) {
      const delta = (position - seed.peakPos) * drag.direction;
      if (now - seed.commitTimeMs > VELOCITY_WINDOW_MS) {
        active.seed = null;
      } else if (delta >= 0) {
        seed.peakPos = position;
        seed.peakTimeMs = now;
      } else if (now > seed.peakTimeMs && -delta >= COMMIT_SEED_REVERSAL_PX) {
        tracker.reset();
        tracker.add(seed.peakPos, 0, seed.peakTimeMs);
        active.seed = null;
      }
    }
    tracker.add(position, 0, now);
    painting = active;
    if (!frame && e.type !== "pointerup") frame = requestAnimationFrame(paint);
  };

  const releaseCapture = (pointerId: number) => {
    try {
      hostEl.releasePointerCapture(pointerId);
    } catch {
      void 0;
    }
  };

  const cancelDrag = (mode: "abort" | "stop" | "dispose") => {
    const active = pointer;
    pointer = null;
    clearFirstFrameHook();
    if (mode === "dispose") {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      painting = null;
    }
    if (active?.phase !== "holding") return;
    if (mode !== "dispose") flush();
    releaseCapture(active.pointerId);
    release(active, mode === "abort" ? "cancel" : "clear", 0);
  };

  const abort = () => {
    if (pointer) cancelDrag("abort");
  };

  const canCommit = ({ drag, target, startTimeMs }: Pending, along: number, now?: number) =>
    (drag.canCommit?.() ?? true) &&
    (now ?? performance.now()) - startTimeMs <=
      (drag.maxHoldBeforeCommitMs ?? Number.POSITIVE_INFINITY) &&
    !hasActiveSelection() &&
    !scrollerOwnsDrag(target, drag.scrollBoundary, drag.axis, along, startTimeMs, scrollerState);

  const onTouchMove = (e: TouchEvent) => {
    if (pointer?.drag.axis !== "x" || e.touches.length !== 1) return;
    if (pointer.phase === "pending") {
      const touch = e.touches[0];
      if (!touch) return;
      const { drag, startX, startY } = pointer;
      const dx = touch.clientX - startX;
      const directed = drag.bidirectional ? Math.abs(dx) : dx * drag.direction;
      if (
        directed < TOUCH_GUARD_MIN_PX ||
        directed < Math.abs(touch.clientY - startY) * drag.lockRatio ||
        !canCommit(pointer, dx)
      )
        return;
    }
    if (e.cancelable) e.preventDefault();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (pointer) {
      if (!e.isPrimary) return;
      abort();
    }
    const drag = begin(e, flight !== null);
    if (!drag) return;
    const target = dragTarget(e);
    const catches = drag.catches?.();
    if (!catches && target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const now = performance.now();
    pointer = {
      phase: "pending",
      drag,
      pointerId: e.pointerId,
      target: target ?? hostEl,
      startX: e.clientX,
      startY: e.clientY,
      startTimeMs: now,
      lastPendingTimeMs: now,
    };
    if (catches) {
      follow(commit(pointer, 0, now), e, now);
      flush();
      drag.onCatch?.();
    }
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
    if (!pointer || e.pointerId !== pointer.pointerId) return;
    const now = performance.now();
    if (pointer.phase === "holding") {
      follow(pointer, e, now);
      return;
    }
    const { drag, startX, startY } = pointer;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const [along, across] = drag.axis === "x" ? [dx, dy] : [dy, dx];
    const directed = drag.bidirectional ? Math.abs(along) : along * drag.direction;
    const verdict = classifyAxisDrag(directed, across, drag.lockRatio);
    if (verdict === "pending") {
      pointer.lastPendingTimeMs = now;
      return;
    }
    if (verdict === "abort" || !canCommit(pointer, along, now)) {
      pointer = null;
      return;
    }
    const slack = along * drag.direction < 0 ? -DRAG_HYSTERESIS_PX : DRAG_HYSTERESIS_PX;
    follow(commit(pointer, slack, now), e, now);
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (!pointer || e.pointerId !== pointer.pointerId) return;
    const active = pointer;
    pointer = null;
    if (active.phase !== "holding") return;
    const { drag } = active;
    const now = performance.now();
    if (e.type === "pointerup") follow(active, e, now);
    else clearFirstFrameHook();
    flush();
    releaseCapture(active.pointerId);
    stopSuppressing = suppressGhostClick(hostEl);
    const rawVelocity = tracker.velocity(now).vx;
    const reverseTravel = -(tracker.displacement(now).dx * drag.direction);
    const velocity =
      rawVelocity * drag.direction < 0 && reverseTravel < FLICK_MIN_PX ? 0 : rawVelocity;
    const completed = e.type === "pointerup" && drag.shouldComplete(active.position, velocity);
    release(active, completed ? "complete" : "cancel", velocity);
  };

  const { signal } = listeners;
  hostEl.addEventListener("scroll", onScroll, { capture: true, passive: true, signal });
  hostEl.addEventListener("pointerdown", onPointerDown, { signal });
  if (guardTouchMove) {
    hostEl.addEventListener("touchmove", onTouchMove, { passive: false, signal });
  }
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerEnd, { signal });
  window.addEventListener("pointercancel", onPointerEnd, { signal });
  window.addEventListener("blur", abort, { signal });
  document.addEventListener(
    "selectionchange",
    () => {
      if (pointer?.phase === "pending" && hasActiveSelection()) pointer = null;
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
      if (pointer?.phase === "holding" && e.target === hostEl && e.pointerId === pointer.pointerId)
        abort();
    },
    { signal },
  );

  return {
    dispose: () => {
      flightToken++;
      listeners.abort();
      stopSuppressing?.();
      cancelDrag("dispose");
      if (flight) land();
      else if (!panelEl.style.transform) finishRelease?.();
    },
    glide: (gliding: AxisDrag, from: number, to: number, includeScrim = true) => {
      if (flight) retarget(to);
      else if (Math.abs(to - from) > REST_PX.restDelta) {
        fly(gliding, from, 0, to, SPRING_UI, undefined, includeScrim);
      }
    },
    stop: () => {
      flightToken++;
      cancelDrag("stop");
      land();
    },
    isFlying: () => flight !== null,
    isHolding: () => pointer?.phase === "holding",
  };
}
