import { onCleanup, untrack } from "solid-js";
import { prefersReducedMotion } from "../motion/gestures";
import {
  carouselBoundaryVelocity,
  carouselOffset,
  carouselStride,
  dismissDragPose,
  gestureOnDrag,
  gestureOnPointerDown,
  invertCarouselOffset,
  lightboxWheel,
  planCarouselSnap,
  poseToSpringRect,
  shouldDismissLightboxDrag,
  TAP_SLOP_PX,
  targetSpringRect,
  transformSpringRect,
  type createCarouselTrack,
  type createLightboxFlight,
  type createZoomSpring,
  type Gesture,
  type SwipeGrab,
  type ZoomSpringGlideOptions,
} from "./lightboxFlip";
import type { LightboxGallery, LightboxImage } from "./lightboxGallery";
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
} from "./zoom";
import { clearFlightInlineStyles, resetSlideImg, type LightboxStage } from "./lightboxStage";
import type { DismissCarry } from "./lightboxTransitions";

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
      startMid: { x: number; y: number };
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

const DOUBLE_TAP_MS = 300;
const COAST_MIN_PX_MS = 0.1;

function gestureKind(active: ActiveGesture): Gesture {
  return active.kind === "idle" ? "none" : active.kind;
}

interface LightboxGesturesDeps {
  stage: LightboxStage;
  flight: ReturnType<typeof createLightboxFlight>;
  carousel: ReturnType<typeof createCarouselTrack>;
  zoomSpring: ReturnType<typeof createZoomSpring>;
  activeItems: () => readonly LightboxImage[];
  activeIndex: () => number;
  activeIsVideo: () => boolean;
  closing: () => boolean;
  view: () => PanState;
  chromeHidden: () => boolean;
  getPose: () => PanState;
  setPoseValue: (next: PanState) => void;
  setPose: (next: PanState) => void;
  commitView: (next: PanState) => void;
  stopMotion: () => PanState;
  glideTo: (target: PanState, glideOptions?: ZoomSpringGlideOptions) => void;
  settle: () => void;
  restoreBackdrop: () => void;
  revealPending: () => boolean;
  canChangeSlide: () => boolean;
  setShown: (
    next: LightboxGallery | null | ((cur: LightboxGallery | null) => LightboxGallery | null),
  ) => void;
  setDragging: (value: boolean) => void;
  setSwiping: (value: boolean) => void;
  setChromeHidden: (value: boolean) => void;
  setDismissCarry: (carry: DismissCarry | null) => void;
  awaitActiveFile: () => void;
  syncActiveConcealer: () => void;
  finishFlightRest: () => void;
  requestClose: () => void;
  onIndexChange?: (index: number) => void;
  onSlideReset?: () => void;
}

export function createLightboxGestures(deps: LightboxGesturesDeps) {
  const { stage, flight, carousel, zoomSpring } = deps;
  const pointers = new Map<number, { x: number; y: number }>();
  const velocityTracker = new VelocityTracker();

  let activeGesture: ActiveGesture = { kind: "idle" };
  let pressRevealed = true;
  let lastTapTime = 0;
  let webkitPinch: { active: boolean; scale: number } = { active: false, scale: 1 };
  let tapTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTapTimer = () => {
    clearTimeout(tapTimer);
    tapTimer = undefined;
  };

  const resetGesture = () => {
    pointers.clear();
    velocityTracker.reset();
    activeGesture = { kind: "idle" };
    pressRevealed = true;
    lastTapTime = 0;
    webkitPinch = { active: false, scale: 1 };
    deps.setDismissCarry(null);
    stage.stageGeometry.release();
    deps.setDragging(false);
    deps.setSwiping(false);
  };

  const clearForClose = () => {
    pointers.clear();
    activeGesture = { kind: "idle" };
  };

  const finishCarousel = (
    ended: Extract<ActiveGesture, { kind: "carousel" }>,
    commitable: boolean,
  ) => {
    const { vx } = velocityTracker.velocity(performance.now());
    const items = untrack(deps.activeItems);
    const idx = untrack(deps.activeIndex);
    const stride = carouselStride(stage.trackEl()?.clientWidth || window.innerWidth);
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
      deps.setShown((cur) => (cur ? { ...cur, index: nextIndex } : null));
      deps.awaitActiveFile();
      deps.onIndexChange?.(nextIndex);
      deps.onSlideReset?.();
      deps.commitView(FIT_VIEW);
      stage.stageGeometry.invalidate();
      deps.syncActiveConcealer();
      carousel.rebaseAndSettle(rebased, vx);
      return;
    }
    const boundedVx = carouselBoundaryVelocity(ended.rawDx, vx, idx, items.length, stride);
    carousel.animateTo(0, boundedVx);
    if (!flight.isRunning()) deps.settle();
  };

  const finishSwipe = (ended: Extract<ActiveGesture, { kind: "swipe" }>, dismissable: boolean) => {
    const { vx, vy } = velocityTracker.velocity(performance.now());
    if (dismissable && shouldDismissLightboxDrag(ended.dy, vy, stage.viewport().vh)) {
      deps.setDismissCarry({
        velocity: { vx, vy },
        caughtRect: ended.caughtRect,
        grabPose: ended.grab.pose,
      });
      deps.requestClose();
      return;
    }
    deps.setSwiping(false);
    const target = stage.targetRect();
    const radius = stage.settledRadius();
    const backdropEl = stage.backdropEl();
    const scrimFrom = backdropEl ? Number(backdropEl.style.opacity || "1") : 1;
    if (prefersReducedMotion() || target.width <= 0 || target.height <= 0) {
      clearFlightInlineStyles(stage.activeImgEl());
      if (backdropEl) backdropEl.style.opacity = "";
      deps.commitView(FIT_VIEW);
      return;
    }
    const pose = deps.getPose();
    const fromRect = ended.caughtRect
      ? transformSpringRect(ended.caughtRect, ended.grab.pose, pose)
      : poseToSpringRect(pose, target, radius);
    flight.snapBack(
      fromRect,
      targetSpringRect(target, radius),
      target,
      { vx, vy },
      scrimFrom,
      deps.finishFlightRest,
    );
  };

  const finishPan = (ended: Extract<ActiveGesture, { kind: "pan" }>) => {
    const v = stage.viewport();
    const pose = deps.getPose();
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
      deps.glideTo({ scale: pose.scale, ...projected }, { vx, vy, preset: SPRING_FLICK });
    } else if (plan.kind === "rebound") {
      const clamped = clampPan(panRaw.x, panRaw.y, pose.scale, v.vw, v.vh, v.cw, v.ch);
      deps.glideTo({ scale: pose.scale, ...clamped });
    } else if (plan.kind === "settle") {
      deps.settle();
    } else {
      deps.commitView(pose);
    }
  };

  const cancelActivePointers = () => {
    if (pointers.size === 0 && activeGesture.kind === "idle") return;
    const ended = activeGesture;
    pointers.clear();
    velocityTracker.reset();
    activeGesture = { kind: "idle" };
    stage.stageGeometry.release();
    deps.setDragging(false);
    if (ended.kind === "swipe") finishSwipe(ended, false);
    else if (ended.kind === "carousel") finishCarousel(ended, false);
    else if (ended.kind === "pan" || ended.kind === "pinch") deps.settle();
  };

  const zoomAt = (
    factor: number,
    clientX: number,
    clientY: number,
    animate: boolean,
    from?: PanState,
  ) => {
    const stopped = deps.stopMotion();
    deps.restoreBackdrop();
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
    if (animate) deps.glideTo(next);
    else deps.commitView(next);
  };

  const zoomAtCenter = (factor: number, animate = true) => {
    const center = stage.stageCenter();
    const from = zoomSpring.isRunning() ? untrack(deps.view) : undefined;
    zoomAt(factor, center.x, center.y, animate, from);
  };

  const toggleDoubleTap = (clientX: number, clientY: number) => {
    const current = deps.stopMotion();
    deps.restoreBackdrop();
    if (isZoomed(current)) deps.glideTo(FIT_VIEW);
    else zoomAt(DOUBLE_TAP_SCALE / Math.max(1, current.scale), clientX, clientY, true);
  };

  const pointerPair = () => {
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
    const pose = deps.getPose();
    activeGesture = {
      kind: "pinch",
      startView: pose.scale < 1 ? settleView(pose, stage.viewport()) : pose,
      startDist: Math.hypot(b.x - a.x, b.y - a.y),
      startMid: stage.toStageOffset((a.x + b.x) / 2, (a.y + b.y) / 2),
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (untrack(deps.closing)) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest("button, video")) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      void 0;
    }
    const caughtCarousel = carousel.isRunning() ? carousel.stop() : { offset: 0, velocity: 0 };
    if (zoomSpring.isRunning()) deps.commitView(zoomSpring.stop());
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const videoSlide = deps.activeIsVideo();
    const revealed =
      videoSlide || (!deps.revealPending() && (pointers.size === 1 || pressRevealed));
    const rawNext = gestureOnPointerDown(pointers.size, gestureKind(activeGesture), revealed);
    const next = videoSlide && rawNext === "pinch" ? "ignore" : rawNext;

    if (next === "pinch") {
      if (activeGesture.kind === "swipe") {
        deps.setSwiping(false);
        deps.restoreBackdrop();
      }
      deps.stopMotion();
      deps.restoreBackdrop();
      carousel.setOffset(0);
      startPinch();
      deps.setDragging(true);
    } else if (next === "ignore") {
      carousel.setOffset(0);
      activeGesture = { kind: "ignore" };
    } else if (pointers.size === 1) {
      pressRevealed = revealed;
      stage.stageGeometry.capture();
      velocityTracker.reset();
      velocityTracker.add(e.clientX, e.clientY, performance.now());
      const pose = deps.getPose();
      if (
        deps.canChangeSlide() &&
        !isZoomed(pose) &&
        untrack(deps.activeItems).length > 1 &&
        Math.abs(caughtCarousel.offset) >= 1
      ) {
        const stride = carouselStride(stage.trackEl()?.clientWidth || window.innerWidth);
        const startOffset = invertCarouselOffset(
          caughtCarousel.offset,
          untrack(deps.activeIndex),
          untrack(deps.activeItems).length,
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
        deps.setDragging(true);
      } else {
        activeGesture = {
          kind: "pending",
          startX: e.clientX,
          startY: e.clientY,
          startPose: pose,
          moved: false,
          downOnImage: !videoSlide && revealed && stage.isPointInsideImage(e.clientX, e.clientY),
          pressRevealed: revealed,
          canChangeSlide: deps.canChangeSlide(),
        };
        if (isZoomed(pose)) deps.setDragging(true);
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
    deps.setPose(dragged.pose);
    const backdropEl = stage.backdropEl();
    if (backdropEl) backdropEl.style.opacity = dragged.scrim.toFixed(3);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2 && activeGesture.kind === "pinch" && activeGesture.startDist > 0) {
      const pair = pointerPair();
      if (!pair) return;
      const [a, b] = pair;
      const mid = stage.toStageOffset((a.x + b.x) / 2, (a.y + b.y) / 2);
      deps.setPose(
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

    if (
      pointers.size !== 1 ||
      activeGesture.kind === "idle" ||
      activeGesture.kind === "ignore" ||
      activeGesture.kind === "pinch"
    ) {
      return;
    }
    velocityTracker.add(e.clientX, e.clientY, performance.now());

    if (activeGesture.kind === "pan") {
      activeGesture.rawX = activeGesture.startPose.x + (e.clientX - activeGesture.startX);
      activeGesture.rawY = activeGesture.startPose.y + (e.clientY - activeGesture.startY);
      deps.setPose({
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
      const stride = carouselStride(stage.trackEl()?.clientWidth || window.innerWidth);
      activeGesture.rawDx = activeGesture.startOffset + (e.clientX - activeGesture.startX);
      activeGesture.dragOffset = carouselOffset(
        activeGesture.rawDx,
        untrack(deps.activeIndex),
        untrack(deps.activeItems).length,
        stride,
      );
      carousel.setOffset(activeGesture.dragOffset);
      return;
    }

    if (activeGesture.kind === "swipe") {
      activeGesture.dx = e.clientX - activeGesture.startX;
      activeGesture.dy = e.clientY - activeGesture.startY;
      applySwipeDrag(activeGesture);
      return;
    }

    const dx = e.clientX - activeGesture.startX;
    const dy = e.clientY - activeGesture.startY;
    if (Math.hypot(dx, dy) > TAP_SLOP_PX) activeGesture.moved = true;
    const zoomed = isZoomed(activeGesture.startPose);
    const next = gestureOnDrag("pending", {
      dx,
      dy,
      zoomed,
      revealed: activeGesture.pressRevealed || activeGesture.canChangeSlide,
      hasMultiple: untrack(deps.activeItems).length > 1,
    });
    if (!activeGesture.pressRevealed && next !== "carousel") return;
    if (deps.activeIsVideo() && next !== "carousel") return;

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
      deps.setPose({
        scale: activeGesture.startPose.scale,
        ...elasticPan(rawX, rawY, activeGesture.startPose.scale, stage.viewport()),
      });
      return;
    }

    if (next === "carousel") {
      clearTapTimer();
      deps.setDragging(true);
      const stride = carouselStride(stage.trackEl()?.clientWidth || window.innerWidth);
      const dragOffset = carouselOffset(
        dx,
        untrack(deps.activeIndex),
        untrack(deps.activeItems).length,
        stride,
      );
      activeGesture = {
        kind: "carousel",
        startX: activeGesture.startX,
        startOffset: 0,
        rawDx: dx,
        dragOffset,
      };
      carousel.setOffset(dragOffset);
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
        deps.setPoseValue(caughtPose);
        baseScrim = caught.scrim;
        caughtRect = caught.rect;
        grabPose = caughtPose;
      } else {
        const backdropEl = stage.backdropEl();
        baseScrim = backdropEl ? Number(backdropEl.style.opacity || "1") : 1;
        caughtRect = null;
        grabPose = activeGesture.startPose;
      }
      const swipe: Extract<ActiveGesture, { kind: "swipe" }> = {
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
      activeGesture = swipe;
      deps.setSwiping(true);
      deps.setDragging(true);
      applySwipeDrag(swipe);
    }
  };

  const handleTap = (e: PointerEvent, downOnImage: boolean) => {
    if (!downOnImage && !isZoomed(deps.getPose())) {
      clearTapTimer();
      deps.requestClose();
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
      const hide = !untrack(deps.chromeHidden);
      const overlayEl = stage.overlayEl();
      if (
        hide &&
        document.activeElement !== overlayEl &&
        overlayEl?.contains(document.activeElement)
      )
        overlayEl.focus({ preventScroll: true });
      deps.setChromeHidden(hide);
    }, DOUBLE_TAP_MS);
    if (!flight.isRunning()) deps.settle();
  };

  const releasePointer = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);

    if (pointers.size >= 2) {
      if (activeGesture.kind === "pinch" && !deps.revealPending() && pressRevealed) startPinch();
      return;
    }
    if (pointers.size === 1) {
      if (activeGesture.kind !== "pinch") return;
      const pose = deps.getPose();
      const v = stage.viewport();
      if (!isSettled(pose, v)) {
        deps.settle();
        activeGesture = { kind: "ignore" };
        deps.setDragging(false);
        return;
      }
      deps.commitView(pose);
      const [rest] = Array.from(pointers.values());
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
    stage.stageGeometry.release();
    deps.setDragging(false);
    if (ended.kind === "swipe") finishSwipe(ended, !cancelled);
    else if (ended.kind === "carousel") finishCarousel(ended, !cancelled);
    else if (ended.kind === "pan") finishPan(ended);
    else if (ended.kind === "pending" && !ended.moved && !cancelled)
      handleTap(e, ended.downOnImage);
    else if (!flight.isRunning()) deps.settle();
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (untrack(deps.closing) || pointers.size > 0 || deps.activeIsVideo()) return;
    const intent = lightboxWheel(e, isZoomed(deps.getPose()), !deps.revealPending());
    if (intent.kind === "none") return;
    if (intent.kind === "pinch") {
      if (!webkitPinch.active) zoomAt(intent.factor, e.clientX, e.clientY, false);
    } else if (intent.kind === "step") {
      zoomAt(intent.factor, e.clientX, e.clientY, true);
    } else {
      const current = deps.stopMotion();
      deps.restoreBackdrop();
      deps.commitView(
        settleView(
          { ...current, x: current.x + intent.dx, y: current.y + intent.dy },
          stage.viewport(),
        ),
      );
    }
  };

  const onWebkitGestureStart = (e: Event) => {
    e.preventDefault();
    if (pointers.size > 0 || deps.revealPending() || deps.activeIsVideo()) return;
    webkitPinch = { active: true, scale: 1 };
    deps.stopMotion();
    deps.restoreBackdrop();
  };

  const onWebkitGestureChange = (e: Event) => {
    e.preventDefault();
    if (!webkitPinch.active || pointers.size > 0 || untrack(deps.closing) || deps.activeIsVideo())
      return;
    const g = e as WebKitGestureEvent;
    if (!(g.scale > 0)) return;
    zoomAt(g.scale / webkitPinch.scale, g.clientX, g.clientY, false);
    webkitPinch.scale = g.scale;
  };

  const onWebkitGestureEnd = (e: Event) => {
    e.preventDefault();
    webkitPinch.active = false;
  };

  const bindStage = (el: HTMLDivElement) => {
    stage.setStageEl(el);
    el.addEventListener("gesturestart", onWebkitGestureStart);
    el.addEventListener("gesturechange", onWebkitGestureChange);
    el.addEventListener("gestureend", onWebkitGestureEnd);
    onCleanup(() => {
      el.removeEventListener("gesturestart", onWebkitGestureStart);
      el.removeEventListener("gesturechange", onWebkitGestureChange);
      el.removeEventListener("gestureend", onWebkitGestureEnd);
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
