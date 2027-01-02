import { onSettled, untrack } from "solid-js";
import { prefersReducedMotion } from "../platform/media";
import { createDecodeGate, createSourceConcealer } from "./mediaViewerFlip";
import {
  poseToSpringRect,
  sourceSpringRect,
  targetSpringRect,
  transformSpringRect,
} from "./mediaViewerGeometry";
import { SPRING_FLICK, SPRING_UI, type SpringRectValue, type Velocity } from "../motion/spring";
import { FIT_VIEW, type PanState } from "./zoom";
import {
  clampIndex,
  clearFlightInlineStyles,
  measureSource,
  naturalOf,
  resetSlideImg,
  type MediaViewerRuntime,
} from "./mediaViewerStage";

interface DismissCarry {
  velocity: Velocity;
  caughtRect: SpringRectValue | null;
  grabPose: PanState;
}

const LOAD_WAIT_MS = 400;
const CLOSE_SAFETY_MS = 1500;

interface MediaViewerGestureHooks {
  hasActiveGesture: () => boolean;
  resetGesture: () => void;
  clearForClose: () => void;
  clearTapTimer: () => void;
}

export type MediaViewerTransitions = ReturnType<typeof createMediaViewerTransitions>;

const NOOP_GESTURES: MediaViewerGestureHooks = {
  hasActiveGesture: () => false,
  resetGesture: () => {},
  clearForClose: () => {},
  clearTapTimer: () => {},
};

export function createMediaViewerTransitions(
  runtime: MediaViewerRuntime,
  initialGestures: MediaViewerGestureHooks = NOOP_GESTURES,
) {
  let gestures = initialGestures;
  const { stage, flight, carousel, zoomSpring } = runtime;
  const concealer = createSourceConcealer();
  const decoder = createDecodeGate();

  let pendingFlight: HTMLImageElement | null = null;
  let dismissCarry: DismissCarry | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;

  const revealPending = () =>
    untrack(runtime.awaitingFile) || pendingFlight !== null || decoder.pending();
  const canChangeSlide = () => untrack(runtime.awaitingFile) || !revealPending();

  const restoreBackdrop = () => {
    const backdropEl = stage.backdropEl();
    if (!backdropEl || untrack(runtime.closing) || untrack(runtime.swiping) || revealPending())
      return;
    if (backdropEl.style.opacity === "" || backdropEl.style.opacity === "1") return;
    backdropEl.style.opacity = "";
  };

  const clearTimers = () => {
    clearTimeout(closeTimer);
    gestures.clearTapTimer();
    clearTimeout(loadTimer);
    closeTimer = loadTimer = undefined;
  };

  const stopAll = () => {
    flight.stop();
    carousel.stop();
    zoomSpring.stop();
    clearTimers();
    decoder.cancel();
    pendingFlight = null;
  };

  const syncActiveConcealer = () => {
    const source = stage.resolveActiveSource();
    if (source && measureSource(source)) concealer.hide(source);
    else concealer.restore();
  };

  const finishFlightRest = () => {
    clearFlightInlineStyles(stage.activeImgEl());
    runtime.commitView(FIT_VIEW);
  };

  const revealFallback = () => {
    const el = stage.activeImgEl();
    const backdropEl = stage.backdropEl();
    if (!el || !backdropEl) return;
    if (prefersReducedMotion()) {
      clearFlightInlineStyles(el);
      backdropEl.style.opacity = "";
      runtime.commitView(FIT_VIEW);
      return;
    }
    const target = stage.targetRect();
    if (target.width <= 0 || target.height <= 0) {
      clearFlightInlineStyles(el);
      backdropEl.style.opacity = "";
      runtime.commitView(FIT_VIEW);
      return;
    }
    flight.fadeIn(targetSpringRect(target, stage.settledRadius()), target, {
      onRest: finishFlightRest,
    });
  };

  const awaitFile = (el: HTMLImageElement, scrimFrom: number) => {
    stage.applyNaturalTo(el, untrack(runtime.activeIndex), null);
    runtime.setAwaitingFile(true);
    if (prefersReducedMotion()) {
      const backdropEl = stage.backdropEl();
      if (backdropEl) backdropEl.style.opacity = "";
      return;
    }
    const target = stage.targetRect();
    flight.fadeIn(targetSpringRect(target, 0), target, { scrimFrom, onRest: finishFlightRest });
  };

  const awaitActiveFile = () => {
    decoder.cancel();
    if (runtime.activeIsVideo()) {
      runtime.setAwaitingFile(false);
      runtime.setChromeHidden(false);
      if (document.activeElement === document.body)
        stage.overlayEl()?.focus({ preventScroll: true });
      return;
    }
    const el = stage.activeImgEl();
    const nat = naturalOf(el);
    if (nat) stage.applyNaturalTo(el, untrack(runtime.activeIndex), nat);
    const loaded = el !== undefined && el.complete && el.naturalWidth > 0;
    runtime.setAwaitingFile(untrack(runtime.activeItem)?.file !== undefined && !loaded);
    if (document.activeElement === document.body) stage.overlayEl()?.focus({ preventScroll: true });
  };

  const revealFile = () => {
    const el = stage.activeImgEl();
    const backdropEl = stage.backdropEl();
    if (!el || !backdropEl) return;
    const scrimFrom = flight.isRunning() ? flight.stop().scrim : 1;
    const target = stage.targetRect();
    if (prefersReducedMotion() || target.width <= 0 || target.height <= 0) {
      backdropEl.style.opacity = "";
      finishFlightRest();
    } else {
      flight.fadeIn(targetSpringRect(target, stage.settledRadius()), target, {
        scrimFrom,
        onRest: finishFlightRest,
      });
    }
    runtime.setAwaitingFile(false);
  };

  const flyIn = (source: HTMLImageElement): boolean => {
    const el = stage.activeImgEl();
    const nat = stage.activeNatural();
    if (!el || !nat) return false;
    const frame = measureSource(source);
    if (!frame) return false;
    const target = stage.targetRect();
    if (target.width <= 0 || target.height <= 0) return false;
    concealer.hide(source);
    clearFlightInlineStyles(el);
    flight.openFrom(
      sourceSpringRect(frame, nat),
      targetSpringRect(target, stage.settledRadius()),
      target,
      {
        preset: SPRING_UI,
        onRest: finishFlightRest,
      },
    );
    return true;
  };

  const reveal = (source: HTMLImageElement) => {
    if (gestures.hasActiveGesture() || !flyIn(source)) revealFallback();
  };

  const openImage = () => {
    const scrimFrom = flight.isRunning() ? flight.snapshot().scrim : 0;
    stopAll();
    stage.pauseVideos();
    concealer.restore();
    gestures.resetGesture();
    runtime.setChromeHidden(false);
    runtime.onSlideReset?.();
    carousel.setOffset(0);
    const backdropEl = stage.backdropEl();
    if (runtime.activeIsVideo()) {
      runtime.setAwaitingFile(false);
      if (backdropEl) backdropEl.style.opacity = "";
      runtime.commitView(FIT_VIEW);
      return;
    }
    const el = stage.activeImgEl();
    if (!el || !backdropEl) return;
    clearFlightInlineStyles(el);
    stage.captureSettledRadius(el);
    runtime.commitView(FIT_VIEW);
    if (untrack(runtime.activeItem)?.file) {
      awaitFile(el, scrimFrom);
      return;
    }
    runtime.setAwaitingFile(false);
    const source = stage.resolveActiveSource();
    const nat = naturalOf(el) ?? naturalOf(source);
    stage.applyNaturalTo(el, untrack(runtime.activeIndex), nat);
    if (prefersReducedMotion()) {
      if (source && measureSource(source)) concealer.hide(source);
      backdropEl.style.opacity = "";
      el.style.opacity = "";
      return;
    }
    if (!source || !nat) {
      revealFallback();
      return;
    }
    el.style.opacity = "0";
    backdropEl.style.opacity = "0";
    if (el.complete && el.naturalWidth > 0) {
      decoder.run(el, () => reveal(source));
      return;
    }
    pendingFlight = source;
    loadTimer = setTimeout(() => {
      if (pendingFlight !== source) return;
      pendingFlight = null;
      revealFallback();
    }, LOAD_WAIT_MS);
  };

  const settleSlide = () => {
    runtime.onSlideReset?.();
    onSettled(() => {
      awaitActiveFile();
      runtime.commitView(FIT_VIEW);
      stage.stageGeometry.invalidate();
      syncActiveConcealer();
    });
  };

  const activateSlide = (index: number) => {
    runtime.setShown((cur) => (cur ? { ...cur, index } : null));
    runtime.onIndexChange?.(index);
    settleSlide();
  };

  const resetSlide = (previous: number, next: number) => {
    stopAll();
    stage.pauseVideos(next);
    stage.restoreFocusFromSlide();
    gestures.resetGesture();
    resetSlideImg(stage.slideImgAt(previous));
    carousel.setOffset(0);
    const backdropEl = stage.backdropEl();
    if (backdropEl) backdropEl.style.opacity = "";
  };

  const syncSlide = (previous: number, next: number) => {
    resetSlide(previous, next);
    settleSlide();
  };

  const jumpToSlide = (nextIndex: number) => {
    const items = untrack(runtime.activeItems);
    const clamped = clampIndex(nextIndex, items.length);
    const previous = untrack(runtime.activeIndex);
    if (clamped === previous) return;
    resetSlide(previous, clamped);
    activateSlide(clamped);
  };

  const finishClose = () => {
    clearTimeout(closeTimer);
    closeTimer = undefined;
    flight.stop();
    carousel.stop();
    zoomSpring.stop();
    stage.pauseVideos();
    concealer.restore();
    stage.clearSlides();
    runtime.setShown(null);
  };

  const beginClose = () => {
    stage.pauseVideos();
    const el = stage.activeImgEl();
    const backdrop = stage.backdropEl();
    const item = untrack(runtime.activeItem);
    const waiting = !untrack(runtime.awaitingFile) && (pendingFlight !== null || decoder.pending());
    const flightPhase = flight.phase();
    const trackState = carousel.stop();
    if (zoomSpring.isRunning()) runtime.pose.current = zoomSpring.stop();
    clearTimers();
    decoder.cancel();
    pendingFlight = null;
    runtime.setDragging(false);
    runtime.setSwiping(false);
    gestures.clearForClose();
    if (!el || !backdrop || !item) {
      finishClose();
      return;
    }

    const reduced = prefersReducedMotion();
    const radius = stage.closingRadius(el);
    const target = stage.targetRect();
    const nat = stage.activeNatural();
    const source = stage.resolveActiveSource();
    const frame =
      !waiting &&
      !reduced &&
      source &&
      nat &&
      el.naturalWidth > 0 &&
      target.width > 0 &&
      target.height > 0
        ? measureSource(source)
        : null;
    const destination = frame && nat ? sourceSpringRect(frame, nat) : null;
    const liveBackdrop = Number(backdrop.style.opacity || "1");
    const liveOpacity = Number(el.style.opacity || "1");
    const carry = dismissCarry;
    dismissCarry = null;

    const trackEl = stage.trackEl();
    if (trackEl) trackEl.style.transform = "";
    if (waiting || reduced) {
      finishClose();
      return;
    }

    if (destination && source) concealer.hide(source);

    const interruptingFlight = (flightPhase === "opening" || flightPhase === "snapping") && !carry;
    if (interruptingFlight) {
      const velocity =
        Math.abs(trackState.velocity) > 1 ? { vx: trackState.velocity, vy: 0 } : undefined;
      flight.closeTo(destination, target, {
        offsetX: Math.abs(trackState.offset) >= 0.5 ? trackState.offset : undefined,
        velocity,
        preset: velocity ? SPRING_FLICK : SPRING_UI,
        onRest: finishClose,
      });
    } else {
      const pose = runtime.pose.current;
      const foldedPose =
        Math.abs(trackState.offset) >= 0.5 ? { ...pose, x: pose.x + trackState.offset } : pose;
      const baseRect = carry?.caughtRect
        ? transformSpringRect(carry.caughtRect, carry.grabPose, foldedPose)
        : poseToSpringRect(foldedPose, target, radius);
      const velocity = carry
        ? { vx: carry.velocity.vx + trackState.velocity, vy: carry.velocity.vy }
        : Math.abs(trackState.velocity) > 1
          ? { vx: trackState.velocity, vy: 0 }
          : undefined;
      flight.closeTo(destination, target, {
        currentRect: baseRect,
        velocity,
        scrimFrom: liveBackdrop,
        opacityFrom: liveOpacity,
        preset: velocity ? SPRING_FLICK : SPRING_UI,
        onRest: finishClose,
      });
    }

    closeTimer = setTimeout(() => {
      if (untrack(runtime.closing)) finishClose();
    }, CLOSE_SAFETY_MS);
  };

  const onSlideImageLoad = (index: number, el: HTMLImageElement) => {
    const nat = naturalOf(el);
    if (nat) stage.applyNaturalTo(el, index, nat);
    if (index !== untrack(runtime.activeIndex)) return;
    if (untrack(runtime.awaitingFile)) {
      if (!untrack(runtime.closing)) decoder.run(el, revealFile);
      return;
    }
    const source = pendingFlight;
    if (!source) return;
    pendingFlight = null;
    clearTimeout(loadTimer);
    loadTimer = undefined;
    if (untrack(runtime.closing)) revealFallback();
    else if (gestures.hasActiveGesture()) reveal(source);
    else decoder.run(el, () => reveal(source));
  };

  const onSlideImageError = (index: number, el: HTMLImageElement) => {
    if (index !== untrack(runtime.activeIndex) || untrack(runtime.closing)) return;
    pendingFlight = null;
    decoder.cancel();
    clearTimeout(loadTimer);
    loadTimer = undefined;
    concealer.restore();
    flight.stop();
    clearFlightInlineStyles(el);
    const backdropEl = stage.backdropEl();
    if (backdropEl) backdropEl.style.opacity = "";
    runtime.commitView(FIT_VIEW);
  };

  return {
    revealPending,
    canChangeSlide,
    restoreBackdrop,
    stopAll,
    activateSlide,
    finishFlightRest,
    openImage,
    jumpToSlide,
    syncSlide,
    beginClose,
    onSlideImageLoad,
    onSlideImageError,
    setDismissCarry: (carry: DismissCarry | null) => {
      dismissCarry = carry;
    },
    restoreConcealer: () => concealer.restore(),
    bindGestures: (next: MediaViewerGestureHooks) => {
      gestures = next;
    },
  };
}
