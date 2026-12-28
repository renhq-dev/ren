import { onCleanup, untrack } from "solid-js";
import { prefersReducedMotion } from "../platform/media";
import type { ZoomSpringGlideOptions } from "./mediaViewerFlip";
import {
  carouselBoundaryVelocity,
  carouselOffset,
  carouselStride,
  dismissDragPose,
  gestureOnDrag,
  gestureOnPointerDown,
  invertCarouselOffset,
  mediaViewerWheel,
  planCarouselSnap,
  poseToSpringRect,
  shouldDismissMediaViewerDrag,
  TAP_SLOP_PX,
  targetSpringRect,
  transformSpringRect,
  type Gesture,
  type SwipeGrab,
} from "./mediaViewerGeometry";
import {
  projectMomentum,
  SPRING_FLICK,
  VelocityTracker,
  type SpringRectValue,
} from "../motion/spring";
import {
  clampPan,
  DOUBLE_TAP_SCALE,
  elasticPan,
  FIT_VIEW,
  isSettled,
  isZoomed,
  pinchZoomElastic,
  pinchZoomFromStart,
  planPanRelease,
  settleView,
  type PanState,
  type Point,
} from "./zoom";
import {
  clearFlightInlineStyles,
  resetSlideImg,
  type MediaViewerRuntime,
} from "./mediaViewerStage";
import type { MediaViewerTransitions } from "./mediaViewerTransitions";

type ActiveGesture =
  | { kind: "idle" }
  | { kind: "ignore" }
  | {
      kind: "pending";
      startX: number;
      startY: number;
      startPose: PanState;
      moved: boolean;
      downOnImage: boolean;
      pressRevealed: boolean;
      canChangeSlide: boolean;
    }
  | {
      kind: "pan";
      startX: number;
      startY: number;
      startPose: PanState;
      rawX: number;
      rawY: number;
    }
  | {
      kind: "pinch";
      startView: PanState;
      startDist: number;
      startMid: Point;
    }
  | {
      kind: "swipe";
      startX: number;
      startY: number;
      grab: SwipeGrab;
      dx: number;
      dy: number;
      baseScrim: number;
      caughtRect: SpringRectValue | null;
    }
  | {
      kind: "carousel";
      startX: number;
      startOffset: number;
      rawDx: number;
      dragOffset: number;
    };

interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

const WHEEL_IDLE_MS = 120;
const DOUBLE_TAP_MS = 300;
const COAST_MIN_PX_MS = 0.1;

function gestureKind(active: ActiveGesture): Gesture {
  return active.kind === "idle" ? "none" : active.kind;
}

interface MediaViewerMotionHooks {
  stopMotion: () => PanState;
  glideTo: (target: PanState, glideOptions?: ZoomSpringGlideOptions) => void;
  settle: () => void;
}

export function createMediaViewerGestures(
  runtime: MediaViewerRuntime,
  motion: MediaViewerMotionHooks,
  transitions: MediaViewerTransitions,
  requestClose: () => void,
) {
  const { stage, flight, carousel, zoomSpring } = runtime;
  const pointers = new Map<number, Point>();
  const velocityTracker = new VelocityTracker();

  let activeGesture: ActiveGesture = { kind: "idle" };
  let pressRevealed = true;
  let lastTapTime = 0;
  let trackpad:
    | { kind: "pinch"; scale: number }
    | { kind: "wheel"; timer: ReturnType<typeof setTimeout> }
    | null = null;
  let moveFrame: number | undefined;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTapTimer = () => {
    clearTimeout(tapTimer);
    tapTimer = undefined;
  };

  const finishTrackpad = (commit = true) => {
    if (!trackpad) return;
    if (trackpad.kind === "wheel") clearTimeout(trackpad.timer);
    trackpad = null;
    if (commit && !zoomSpring.isRunning()) runtime.commitView(runtime.pose.current);
    stage.stageGeometry.release();
  };

  const cancelMove = () => {
    if (moveFrame !== undefined) cancelAnimationFrame(moveFrame);
    moveFrame = undefined;
  };

  const clearForClose = () => {
    cancelMove();
    finishTrackpad(false);
    pointers.clear();
    activeGesture = { kind: "idle" };
    stage.stageGeometry.release();
  };

  onCleanup(clearForClose);

  const resetGesture = () => {
    clearForClose();
    velocityTracker.reset();
    pressRevealed = true;
    lastTapTime = 0;
    transitions.setDismissCarry(null);
    runtime.setDragging(false);
    runtime.setSwiping(false);
  };

  const finishCarousel = (
    ended: Extract<ActiveGesture, { kind: "carousel" }>,
    commitable: boolean,
  ) => {
    const { vx } = velocityTracker.velocity(performance.now());
    const items = untrack(runtime.activeItems);
    const idx = untrack(runtime.activeIndex);
    const stride = carouselStride(stage.stageGeometry.get().trackWidth);
    const delta = commitable
      ? planCarouselSnap(ended.dragOffset, vx, stride, idx, items.length)
      : 0;
    if (delta !== 0) {
      const prevEl = stage.activeImgEl();
      if (flight.isRunning()) flight.stop();
      resetSlideImg(prevEl);
      const backdropEl = stage.backdropEl();
      if (backdropEl) backdropEl.style.opacity = "";
      const nextIndex = idx + delta;
      stage.pauseVideos(nextIndex);
      stage.restoreFocusFromSlide();
      const rebased = ended.dragOffset + delta * stride;
      runtime.setShown((cur) => (cur ? { ...cur, index: nextIndex } : null));
      transitions.awaitActiveFile();
      runtime.onIndexChange?.(nextIndex);
      runtime.onSlideReset?.();
      runtime.commitView(FIT_VIEW);
      stage.stageGeometry.invalidate();
      transitions.syncActiveConcealer();
      carousel.rebaseAndSettle(rebased, vx);
      return;
    }
    const boundedVx = carouselBoundaryVelocity(ended.rawDx, vx, idx, items.length, stride);
    carousel.animateTo(0, boundedVx);
    if (!flight.isRunning()) motion.settle();
  };

  const finishSwipe = (ended: Extract<ActiveGesture, { kind: "swipe" }>, dismissable: boolean) => {
    const { vx, vy } = velocityTracker.velocity(performance.now());
    if (dismissable && shouldDismissMediaViewerDrag(ended.dy, vy, stage.viewport().vh)) {
      transitions.setDismissCarry({
        velocity: { vx, vy },
        caughtRect: ended.caughtRect,
        grabPose: ended.grab.pose,
      });
      requestClose();
      return;
    }
    runtime.setSwiping(false);
    const target = stage.targetRect();
    const radius = stage.settledRadius();
    const backdropEl = stage.backdropEl();
    const scrimFrom = backdropEl ? Number(backdropEl.style.opacity || "1") : 1;
    if (prefersReducedMotion() || target.width <= 0 || target.height <= 0) {
      clearFlightInlineStyles(stage.activeImgEl());
      if (backdropEl) backdropEl.style.opacity = "";
      runtime.commitView(FIT_VIEW);
      return;
    }
    const pose = runtime.pose.current;
    const fromRect = ended.caughtRect
      ? transformSpringRect(ended.caughtRect, ended.grab.pose, pose)
      : poseToSpringRect(pose, target, radius);
    flight.snapBack(
      fromRect,
      targetSpringRect(target, radius),
      target,
      { vx, vy },
      scrimFrom,
      transitions.finishFlightRest,
    );
  };

  const finishPan = (ended: Extract<ActiveGesture, { kind: "pan" }>) => {
    const v = stage.viewport();
    const pose = runtime.pose.current;
    const rawVel = prefersReducedMotion()
      ? { vx: 0, vy: 0 }
      : velocityTracker.velocity(performance.now());
    const panRaw = { x: ended.rawX, y: ended.rawY };
    const plan = planPanRelease(
      panRaw,
      { x: rawVel.vx / 1000, y: rawVel.vy / 1000 },
      pose.scale,
      v,
      COAST_MIN_PX_MS,
    );
    if (plan.kind === "coast") {
      const vx = plan.vx * 1000;
      const vy = plan.vy * 1000;
      const projected = clampPan(
        projectMomentum(pose.x, vx),
        projectMomentum(pose.y, vy),
        pose.scale,
        v.vw,
        v.vh,
        v.cw,
        v.ch,
      );
      motion.glideTo({ scale: pose.scale, ...projected }, { vx, vy, preset: SPRING_FLICK });
    } else if (plan.kind === "rebound") {
      const clamped = clampPan(panRaw.x, panRaw.y, pose.scale, v.vw, v.vh, v.cw, v.ch);
      motion.glideTo({ scale: pose.scale, ...clamped });
    } else if (plan.kind === "settle") {
      motion.settle();
    } else {
      runtime.commitView(pose);
    }
  };

  const cancelActivePointers = () => {
    finishTrackpad();
    clearTapTimer();
    if (pointers.size === 0 && activeGesture.kind === "idle") return;
    const ended = activeGesture;
    flushMove();
    clearForClose();
    velocityTracker.reset();
    runtime.setDragging(false);
    if (ended.kind === "swipe") finishSwipe(ended, false);
    else if (ended.kind === "carousel") finishCarousel(ended, false);
    else if (ended.kind === "pan" || ended.kind === "pinch") motion.settle();
  };

  const zoomAt = (
    factor: number,
    clientX: number,
    clientY: number,
    apply: (next: PanState) => void,
    from?: PanState,
  ) => {
    const stopped = motion.stopMotion();
    transitions.restoreBackdrop();
    const v = stage.viewport();
    const base = from ?? stopped;
    const current = base.scale < 1 ? settleView(base, v) : base;
    const off = stage.toStageOffset(clientX, clientY);
    const next = pinchZoomFromStart(
      current,
      off.x,
      off.y,
      off.x,
      off.y,
      factor,
      v.vw,
      v.vh,
      v.cw,
      v.ch,
    );
    apply(next);
  };

  const zoomAtCenter = (factor: number, animate = true) => {
    const center = stage.stageCenter();
    const from = zoomSpring.isRunning() ? untrack(runtime.view) : undefined;
    zoomAt(factor, center.x, center.y, animate ? motion.glideTo : runtime.commitView, from);
  };

  const toggleDoubleTap = (clientX: number, clientY: number) => {
    const current = motion.stopMotion();
    transitions.restoreBackdrop();
    if (isZoomed(current)) motion.glideTo(FIT_VIEW);
    else zoomAt(DOUBLE_TAP_SCALE / Math.max(1, current.scale), clientX, clientY, motion.glideTo);
  };

  const pointerPair = (): [Point, Point] | null => {
    const active = Array.from(pointers.values());
    const a = active.at(0);
    const b = active.at(1);
    return a && b ? [a, b] : null;
  };

  const startPinch = () => {
    const pair = pointerPair();
    if (!pair) return;
    const [a, b] = pair;
    stage.stageGeometry.capture();
    const pose = runtime.pose.current;
    activeGesture = {
      kind: "pinch",
      startView: pose.scale < 1 ? settleView(pose, stage.viewport()) : pose,
      startDist: Math.hypot(b.x - a.x, b.y - a.y),
      startMid: stage.toStageOffset((a.x + b.x) / 2, (a.y + b.y) / 2),
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (untrack(runtime.closing)) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest("button, video")) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      void 0;
    }
    finishTrackpad();
    flushMove();
    const caughtCarousel = carousel.isRunning() ? carousel.stop() : { offset: 0, velocity: 0 };
    if (zoomSpring.isRunning()) runtime.commitView(zoomSpring.stop());
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const videoSlide = runtime.activeIsVideo();
    const revealed =
      videoSlide || (!transitions.revealPending() && (pointers.size === 1 || pressRevealed));
    const rawNext = gestureOnPointerDown(pointers.size, gestureKind(activeGesture), revealed);
    const next = videoSlide && rawNext === "pinch" ? "ignore" : rawNext;

    if (next === "pinch") {
      if (activeGesture.kind === "swipe") {
        runtime.setSwiping(false);
        transitions.restoreBackdrop();
      }
      motion.stopMotion();
      transitions.restoreBackdrop();
      carousel.setOffset(0);
      startPinch();
      runtime.setDragging(true);
    } else if (next === "ignore") {
      carousel.setOffset(0);
      activeGesture = { kind: "ignore" };
    } else if (pointers.size === 1) {
      pressRevealed = revealed;
      stage.stageGeometry.capture();
      velocityTracker.reset();
      velocityTracker.add(e.clientX, e.clientY, performance.now());
      const pose = runtime.pose.current;
      if (
        transitions.canChangeSlide() &&
        !isZoomed(pose) &&
        untrack(runtime.activeItems).length > 1 &&
        Math.abs(caughtCarousel.offset) >= 1
      ) {
        const stride = carouselStride(stage.stageGeometry.get().trackWidth);
        const startOffset = invertCarouselOffset(
          caughtCarousel.offset,
          untrack(runtime.activeIndex),
          untrack(runtime.activeItems).length,
          stride,
        );
        activeGesture = {
          kind: "carousel",
          startX: e.clientX,
          startOffset,
          rawDx: startOffset,
          dragOffset: caughtCarousel.offset,
        };
        clearTapTimer();
        runtime.setDragging(true);
      } else {
        activeGesture = {
          kind: "pending",
          startX: e.clientX,
          startY: e.clientY,
          startPose: pose,
          moved: false,
          downOnImage: !videoSlide && revealed && stage.isPointInsideImage(e.clientX, e.clientY),
          pressRevealed: revealed,
          canChangeSlide: transitions.canChangeSlide(),
        };
        if (isZoomed(pose)) runtime.setDragging(true);
      }
    }
  };

  const applySwipeDrag = (swipe: Extract<ActiveGesture, { kind: "swipe" }>) => {
    const dragged = dismissDragPose(
      swipe.grab,
      swipe.dx,
      swipe.dy,
      stage.viewport().vh,
      swipe.baseScrim,
    );
    runtime.setPose(dragged.pose);
    const backdropEl = stage.backdropEl();
    if (backdropEl) backdropEl.style.opacity = dragged.scrim.toFixed(3);
  };

  const renderMove = () => {
    moveFrame = undefined;
    if (pointers.size === 2 && activeGesture.kind === "pinch" && activeGesture.startDist > 0) {
      const pair = pointerPair();
      if (!pair) return;
      const [a, b] = pair;
      const mid = stage.toStageOffset((a.x + b.x) / 2, (a.y + b.y) / 2);
      runtime.setPose(
        pinchZoomElastic(
          activeGesture.startView,
          activeGesture.startMid.x,
          activeGesture.startMid.y,
          mid.x,
          mid.y,
          Math.hypot(b.x - a.x, b.y - a.y) / activeGesture.startDist,
          stage.viewport(),
        ),
      );
      return;
    }

    if (activeGesture.kind === "pan") {
      runtime.setPose({
        scale: activeGesture.startPose.scale,
        ...elasticPan(
          activeGesture.rawX,
          activeGesture.rawY,
          activeGesture.startPose.scale,
          stage.viewport(),
        ),
      });
      return;
    }

    if (activeGesture.kind === "carousel") {
      const stride = carouselStride(stage.stageGeometry.get().trackWidth);
      activeGesture.dragOffset = carouselOffset(
        activeGesture.rawDx,
        untrack(runtime.activeIndex),
        untrack(runtime.activeItems).length,
        stride,
      );
      carousel.setOffset(activeGesture.dragOffset);
      return;
    }

    if (activeGesture.kind === "swipe") applySwipeDrag(activeGesture);
  };

  const flushMove = () => {
    if (moveFrame === undefined) return;
    cancelMove();
    renderMove();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activeGesture.kind === "idle" || activeGesture.kind === "ignore") return;
    moveFrame ??= requestAnimationFrame(renderMove);
    if (pointers.size !== 1 || activeGesture.kind === "pinch") return;
    velocityTracker.add(e.clientX, e.clientY, performance.now());

    const dx = e.clientX - activeGesture.startX;
    if (activeGesture.kind === "carousel") {
      activeGesture.rawDx = activeGesture.startOffset + dx;
      return;
    }
    const dy = e.clientY - activeGesture.startY;
    if (activeGesture.kind === "pan") {
      activeGesture.rawX = activeGesture.startPose.x + dx;
      activeGesture.rawY = activeGesture.startPose.y + dy;
      return;
    }
    if (activeGesture.kind === "swipe") {
      activeGesture.dx = dx;
      activeGesture.dy = dy;
      return;
    }
    if (Math.hypot(dx, dy) > TAP_SLOP_PX) activeGesture.moved = true;
    const zoomed = isZoomed(activeGesture.startPose);
    const next = gestureOnDrag("pending", {
      dx,
      dy,
      zoomed,
      revealed: activeGesture.pressRevealed || activeGesture.canChangeSlide,
      hasMultiple: untrack(runtime.activeItems).length > 1,
    });
    if (!activeGesture.pressRevealed && next !== "carousel") return;
    if (runtime.activeIsVideo() && next !== "carousel") return;

    if (next === "pan") {
      const rawX = activeGesture.startPose.x + dx;
      const rawY = activeGesture.startPose.y + dy;
      activeGesture = {
        kind: "pan",
        startX: activeGesture.startX,
        startY: activeGesture.startY,
        startPose: activeGesture.startPose,
        rawX,
        rawY,
      };
      return;
    }

    if (next === "carousel") {
      clearTapTimer();
      runtime.setDragging(true);
      activeGesture = {
        kind: "carousel",
        startX: activeGesture.startX,
        startOffset: 0,
        rawDx: dx,
        dragOffset: 0,
      };
      return;
    }

    if (next === "swipe") {
      clearTapTimer();
      const center = stage.stageCenter();
      let baseScrim: number;
      let caughtRect: SpringRectValue | null;
      let grabPose: PanState;
      if (flight.isRunning()) {
        const caught = flight.stop();
        const el = stage.activeImgEl();
        if (el) {
          el.style.clipPath = caught.clip ?? "";
          el.style.borderRadius =
            caught.borderRadius !== null ? `${caught.borderRadius.toFixed(2)}px` : "";
          el.style.opacity = "";
        }
        const caughtPose = { scale: caught.pose.scale, x: caught.pose.x, y: caught.pose.y };
        runtime.pose.current = caughtPose;
        baseScrim = caught.scrim;
        caughtRect = caught.rect;
        grabPose = caughtPose;
      } else {
        const backdropEl = stage.backdropEl();
        baseScrim = backdropEl ? Number(backdropEl.style.opacity || "1") : 1;
        caughtRect = null;
        grabPose = activeGesture.startPose;
      }
      activeGesture = {
        kind: "swipe",
        startX: activeGesture.startX,
        startY: activeGesture.startY,
        grab: {
          pose: grabPose,
          anchorX: activeGesture.startX - (center.x + grabPose.x),
          anchorY: activeGesture.startY - (center.y + grabPose.y),
        },
        dx,
        dy,
        baseScrim,
        caughtRect,
      };
      runtime.setSwiping(true);
      runtime.setDragging(true);
    }
  };

  const handleTap = (e: PointerEvent, downOnImage: boolean) => {
    if (!downOnImage && !isZoomed(runtime.pose.current)) {
      clearTapTimer();
      requestClose();
      return;
    }
    const now = performance.now();
    if (tapTimer && now - lastTapTime < DOUBLE_TAP_MS) {
      clearTapTimer();
      lastTapTime = 0;
      toggleDoubleTap(e.clientX, e.clientY);
      return;
    }
    lastTapTime = now;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      tapTimer = undefined;
      const hide = !untrack(runtime.chromeHidden);
      const overlayEl = stage.overlayEl();
      if (
        hide &&
        document.activeElement !== overlayEl &&
        overlayEl?.contains(document.activeElement)
      )
        overlayEl.focus({ preventScroll: true });
      runtime.setChromeHidden(hide);
    }, DOUBLE_TAP_MS);
    if (!flight.isRunning()) motion.settle();
  };

  const releasePointer = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    flushMove();
    pointers.delete(e.pointerId);

    if (pointers.size >= 2) {
      if (activeGesture.kind === "pinch" && !transitions.revealPending() && pressRevealed)
        startPinch();
      return;
    }
    if (pointers.size === 1) {
      if (activeGesture.kind !== "pinch") return;
      const pose = runtime.pose.current;
      const v = stage.viewport();
      if (!isSettled(pose, v)) {
        motion.settle();
        activeGesture = { kind: "ignore" };
        runtime.setDragging(false);
        return;
      }
      runtime.commitView(pose);
      const [rest] = Array.from(pointers.values());
      if (!rest) return;
      velocityTracker.reset();
      velocityTracker.add(rest.x, rest.y, performance.now());
      activeGesture = isZoomed(pose)
        ? {
            kind: "pan",
            startX: rest.x,
            startY: rest.y,
            startPose: pose,
            rawX: pose.x,
            rawY: pose.y,
          }
        : { kind: "ignore" };
      return;
    }

    const ended = activeGesture;
    activeGesture = { kind: "idle" };
    runtime.setDragging(false);
    if (ended.kind === "swipe") finishSwipe(ended, !cancelled);
    else if (ended.kind === "carousel") finishCarousel(ended, !cancelled);
    else if (ended.kind === "pan") finishPan(ended);
    else if (ended.kind === "pending" && !ended.moved && !cancelled)
      handleTap(e, ended.downOnImage);
    else if (!flight.isRunning()) motion.settle();
    stage.stageGeometry.release();
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (untrack(runtime.closing) || pointers.size > 0 || runtime.activeIsVideo()) return;
    const intent = mediaViewerWheel(
      e,
      isZoomed(runtime.pose.current),
      !transitions.revealPending(),
    );
    if (intent.kind === "none" || trackpad?.kind === "pinch") return;
    if (trackpad) clearTimeout(trackpad.timer);
    else stage.stageGeometry.capture();
    trackpad = { kind: "wheel", timer: setTimeout(finishTrackpad, WHEEL_IDLE_MS) };
    if (intent.kind === "pinch") {
      zoomAt(intent.factor, e.clientX, e.clientY, runtime.setPose);
    } else if (intent.kind === "step") {
      zoomAt(intent.factor, e.clientX, e.clientY, motion.glideTo);
    } else {
      const current = motion.stopMotion();
      transitions.restoreBackdrop();
      runtime.setPose(
        settleView(
          { ...current, x: current.x + intent.dx, y: current.y + intent.dy },
          stage.viewport(),
        ),
      );
    }
  };

  const onWebkitGestureStart = (e: Event) => {
    e.preventDefault();
    if (
      untrack(runtime.closing) ||
      pointers.size > 0 ||
      transitions.revealPending() ||
      runtime.activeIsVideo()
    )
      return;
    finishTrackpad();
    stage.stageGeometry.capture();
    trackpad = { kind: "pinch", scale: 1 };
    motion.stopMotion();
    transitions.restoreBackdrop();
  };

  const onWebkitGestureChange = (e: Event) => {
    e.preventDefault();
    if (
      trackpad?.kind !== "pinch" ||
      pointers.size > 0 ||
      untrack(runtime.closing) ||
      runtime.activeIsVideo()
    )
      return;
    const g = e as WebKitGestureEvent;
    if (!(g.scale > 0)) return;
    zoomAt(g.scale / trackpad.scale, g.clientX, g.clientY, runtime.setPose);
    trackpad.scale = g.scale;
  };

  const onWebkitGestureEnd = (e: Event) => {
    if (trackpad?.kind !== "pinch") return;
    e.preventDefault();
    finishTrackpad();
  };

  const bindStage = (el: HTMLDivElement) => {
    stage.setStageEl(el);
    el.addEventListener("gesturestart", onWebkitGestureStart);
    el.addEventListener("gesturechange", onWebkitGestureChange);
    window.addEventListener("gestureend", onWebkitGestureEnd, true);
    onCleanup(() => {
      el.removeEventListener("gesturestart", onWebkitGestureStart);
      el.removeEventListener("gesturechange", onWebkitGestureChange);
      window.removeEventListener("gestureend", onWebkitGestureEnd, true);
    });
  };

  return {
    hasActiveGesture: () => activeGesture.kind !== "idle",
    clearTapTimer,
    resetGesture,
    clearForClose,
    cancelActivePointers,
    zoomAtCenter,
    onPointerDown,
    onPointerMove,
    releasePointer,
    onWheel,
    bindStage,
  };
}
