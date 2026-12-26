import { clampUnit } from "../math";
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
  type SpringLayer,
  type SpringPreset,
  type SpringState,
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

export interface AxisDragSurface {
  hostEl: HTMLElement;
  panelEl: HTMLElement;
  getScrimEl: () => HTMLElement | undefined;
  onScrimClaim?: (() => void) | undefined;
  begin: (e: PointerEvent, inFlight: boolean) => AxisDrag | null;
  onFlightRest?: (() => void) | undefined;
  guardTouchMove?: boolean | undefined;
}

export interface BottomSheetDragHandle {
  detachScrim: () => { progress: number; velocity: number } | null;
}

export interface AxisDragControl {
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

export function bindAxisDrag({
  hostEl,
  panelEl,
  getScrimEl,
  onScrimClaim,
  begin,
  onFlightRest,
  guardTouchMove,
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
  let flightToken = 0;
  let pointerId = 0;
  let startX = 0;
  let startY = 0;
  let startTimeMs = 0;
  let lastPendingTimeMs = 0;
  let commitSeed: { commitTimeMs: number; peakPos: number; peakTimeMs: number } | null = null;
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

  const clearFirstFrameHook = () => {
    firstFrameHook = undefined;
    if (settleFrame) {
      cancelAnimationFrame(settleFrame);
      settleFrame = 0;
    }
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
    const startToken = ++flightToken;
    beforeStart?.();
    if (flightToken !== startToken) {
      delete panelEl.dataset.gliding;
      if (scrimEl) delete scrimEl.dataset.gliding;
      for (const el of layers) el.style.transition = "";
      return;
    }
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
    if (!completed) clearFirstFrameHook();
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

  const commit = (committing: AxisDrag, slack: number, nowMs = performance.now()) => {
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
    const elapsed = nowMs - lastPendingTimeMs;
    const seedDt =
      elapsed > 0 ? Math.min(COMMIT_SEED_MAX_DT_MS, Math.max(COMMIT_SEED_MIN_DT_MS, elapsed)) : 0;
    tracker.reset();
    tracker.add(base, 0, nowMs - seedDt);
    commitSeed = seedDt > 0 ? { commitTimeMs: nowMs, peakPos: base, peakTimeMs: nowMs } : null;
  };

  const recordSample = (active: AxisDrag, nextPosition: number, nowMs: number) => {
    position = nextPosition;
    if (commitSeed) {
      if (nowMs - commitSeed.commitTimeMs > VELOCITY_WINDOW_MS) {
        commitSeed = null;
      } else {
        const deltaFromPeak = (position - commitSeed.peakPos) * active.direction;
        if (deltaFromPeak >= 0) {
          commitSeed.peakPos = position;
          commitSeed.peakTimeMs = nowMs;
        } else if (nowMs > commitSeed.peakTimeMs && -deltaFromPeak >= COMMIT_SEED_REVERSAL_PX) {
          tracker.reset();
          tracker.add(commitSeed.peakPos, 0, commitSeed.peakTimeMs);
          commitSeed = null;
        }
      }
    }
    tracker.add(position, 0, nowMs);
  };

  const follow = (following: AxisDrag, e: PointerEvent, nowMs = performance.now()) => {
    recordSample(
      following,
      base + ((following.axis === "x" ? e.clientX : e.clientY) - anchor),
      nowMs,
    );
    painting = following;
    if (!frame) frame = requestAnimationFrame(paint);
  };

  const releaseCapture = () => {
    try {
      hostEl.releasePointerCapture(pointerId);
    } catch {
      void 0;
    }
  };

  const abort = () => {
    const aborted = drag;
    commitSeed = null;
    if (!aborted) return;
    drag = null;
    clearFirstFrameHook();
    if (!committed) return;
    flush();
    releaseCapture();
    release(aborted, false, 0);
  };

  const onTouchMove = (e: TouchEvent) => {
    if (drag?.axis !== "x") return;
    if (e.touches.length !== 1) return;
    if (committed) {
      if (e.cancelable) e.preventDefault();
      return;
    }
    const touch = e.touches[0];
    if (!touch) return;
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;
    const directed = drag.bidirectional ? Math.abs(dx) : dx * drag.direction;
    if (
      directed >= TOUCH_GUARD_MIN_PX &&
      directed >= Math.abs(dy) * drag.lockRatio &&
      (!drag.canCommit || drag.canCommit()) &&
      performance.now() - startTimeMs <= (drag.maxHoldBeforeCommitMs ?? Number.POSITIVE_INFINITY) &&
      !hasActiveSelection() &&
      !scrollerOwnsDrag(startTarget, drag.scrollBoundary, "x", dx, startTimeMs, scrollerState)
    ) {
      if (e.cancelable) e.preventDefault();
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (drag) {
      if (!e.isPrimary) return;
      abort();
    }
    commitSeed = null;
    const target = e.target as Element | null;
    const next = begin(e, flight !== null);
    if (
      !next?.catches?.() &&
      typeof target?.closest === "function" &&
      target.closest('input, textarea, select, [contenteditable="true"]')
    )
      return;
    drag = next;
    committed = false;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    startTimeMs = performance.now();
    lastPendingTimeMs = startTimeMs;
    startTarget = target ?? hostEl;
    tracker.reset();
    if (!drag) return;
    if (drag.catches?.()) {
      commit(drag, 0, startTimeMs);
      follow(drag, e, startTimeMs);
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
    if (!drag || e.pointerId !== pointerId) return;
    const now = performance.now();
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const [along, across] = drag.axis === "x" ? [dx, dy] : [dy, dx];

    if (!committed) {
      const directed = drag.bidirectional ? Math.abs(along) : along * drag.direction;
      const verdict = classifyAxisDrag(directed, across, drag.lockRatio);
      if (verdict === "pending") {
        lastPendingTimeMs = now;
        return;
      }
      if (
        verdict === "abort" ||
        (drag.canCommit && !drag.canCommit()) ||
        now - startTimeMs > (drag.maxHoldBeforeCommitMs ?? Number.POSITIVE_INFINITY) ||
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
      commit(drag, slack, now);
    }
    follow(drag, e, now);
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (!drag || e.pointerId !== pointerId) return;
    const released = drag;
    drag = null;
    if (!committed) {
      commitSeed = null;
      return;
    }
    const now = performance.now();
    if (e.type === "pointerup") {
      const nextPosition = base + ((released.axis === "x" ? e.clientX : e.clientY) - anchor);
      if (nextPosition !== position) {
        recordSample(released, nextPosition, now);
        painting = released;
      }
    } else {
      clearFirstFrameHook();
    }
    commitSeed = null;
    flush();
    releaseCapture();
    stopSuppressing = suppressGhostClick(hostEl);
    const rawVelocity = tracker.velocity(now).vx;
    const reverseTravel = -(tracker.displacement(now).dx * released.direction);
    const velocity =
      rawVelocity * released.direction < 0 && reverseTravel < FLICK_MIN_PX ? 0 : rawVelocity;
    const completed = e.type === "pointerup" && released.shouldComplete(position, velocity);
    release(released, completed, velocity);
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
      if (drag && !committed && hasActiveSelection()) {
        drag = null;
      }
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
      flightToken++;
      listeners.abort();
      commitSeed = null;
      stopSuppressing?.();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      clearFirstFrameHook();
      painting = null;
      if (drag && committed) {
        releaseCapture();
        release(drag, false, 0, true);
      }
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
      flightToken++;
      commitSeed = null;
      clearFirstFrameHook();
      if (drag && committed) {
        flush();
        releaseCapture();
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
