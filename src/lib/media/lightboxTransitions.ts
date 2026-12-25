import { untrack } from "solid-js";
import { prefersReducedMotion } from "../motion/gestures";
import {
  createDecodeGate,
  createSourceConcealer,
  sourceSpringRect,
  targetSpringRect,
  transformSpringRect,
  poseToSpringRect,
  type createCarouselTrack,
  type createLightboxFlight,
  type createZoomSpring,
} from "./lightboxFlip";
import type { LightboxGallery, LightboxImage } from "./lightboxGallery";
import { SPRING_FLICK, SPRING_UI, type SpringRectValue } from "../motion/spring";
import { FIT_VIEW, type PanState } from "./zoom";
import {
  clampIndex,
  clearFlightInlineStyles,
  measureSource,
  naturalOf,
  resetSlideImg,
  type LightboxStage,
} from "./lightboxStage";

export interface DismissCarry {
  velocity: { vx: number; vy: number };
  caughtRect: SpringRectValue | null;
  grabPose: PanState;
}

const LOAD_WAIT_MS = 400;
const CLOSE_SAFETY_MS = 1500;

interface LightboxTransitionsDeps {
  stage: LightboxStage;
  flight: ReturnType<typeof createLightboxFlight>;
  carousel: ReturnType<typeof createCarouselTrack>;
  zoomSpring: ReturnType<typeof createZoomSpring>;
  activeItems: () => readonly LightboxImage[];
  activeIndex: () => number;
  activeItem: () => LightboxImage | null;
  activeIsVideo: () => boolean;
  closing: () => boolean;
  swiping: () => boolean;
  awaitingFile: () => boolean;
  getPose: () => PanState;
  setPoseValue: (next: PanState) => void;
  commitView: (next: PanState) => void;
  setShown: (
    next: LightboxGallery | null | ((cur: LightboxGallery | null) => LightboxGallery | null),
  ) => void;
  setClosing: (value: boolean) => void;
  setDragging: (value: boolean) => void;
  setSwiping: (value: boolean) => void;
  setChromeHidden: (value: boolean) => void;
  setAwaitingFile: (value: boolean) => void;
  setHoldsPage: (value: boolean) => void;
  hasActiveGesture: () => boolean;
  resetGesture: () => void;
  clearGestureForClose: () => void;
  clearTapTimer: () => void;
  onIndexChange?: (index: number) => void;
  onSlideReset?: () => void;
}

export function createLightboxTransitions(deps: LightboxTransitionsDeps) {
  const { stage, flight, carousel, zoomSpring } = deps;
  const concealer = createSourceConcealer();
  const decoder = createDecodeGate();

  let pendingFlight: HTMLImageElement | null = null;
  let dismissCarry: DismissCarry | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;

  const revealPending = () =>
    untrack(deps.awaitingFile) || pendingFlight !== null || decoder.pending();
  const canChangeSlide = () => untrack(deps.awaitingFile) || !revealPending();

  const restoreBackdrop = () => {
    const backdropEl = stage.backdropEl();
    if (!backdropEl || untrack(deps.closing) || untrack(deps.swiping) || revealPending()) return;
    if (backdropEl.style.opacity === "" || backdropEl.style.opacity === "1") return;
    backdropEl.style.opacity = "";
  };

  const clearTimers = () => {
    clearTimeout(closeTimer);
    deps.clearTapTimer();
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
    deps.commitView(FIT_VIEW);
  };

  const revealFallback = () => {
    const el = stage.activeImgEl();
    const backdropEl = stage.backdropEl();
    if (!el || !backdropEl) return;
    if (prefersReducedMotion()) {
      clearFlightInlineStyles(el);
      backdropEl.style.opacity = "";
      deps.commitView(FIT_VIEW);
      return;
    }
    const target = stage.targetRect();
    if (target.width <= 0 || target.height <= 0) {
      clearFlightInlineStyles(el);
      backdropEl.style.opacity = "";
      deps.commitView(FIT_VIEW);
      return;
    }
    flight.fadeIn(targetSpringRect(target, stage.settledRadius()), target, {
      onRest: finishFlightRest,
    });
  };

  const awaitFile = (el: HTMLImageElement, scrimFrom: number) => {
    stage.applyNaturalTo(el, untrack(deps.activeIndex), null);
    deps.setAwaitingFile(true);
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
    if (deps.activeIsVideo()) {
      deps.setAwaitingFile(false);
      deps.setChromeHidden(false);
      if (document.activeElement === document.body)
        stage.overlayEl()?.focus({ preventScroll: true });
      return;
    }
    const el = stage.activeImgEl();
    const nat = naturalOf(el);
    if (nat) stage.applyNaturalTo(el, untrack(deps.activeIndex), nat);
    const loaded = el !== undefined && el.complete && el.naturalWidth > 0;
    deps.setAwaitingFile(untrack(deps.activeItem)?.file !== undefined && !loaded);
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
    deps.setAwaitingFile(false);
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
    if (deps.hasActiveGesture() || !flyIn(source)) revealFallback();
  };

  const openImage = () => {
    const scrimFrom = flight.isRunning() ? flight.snapshot().scrim : 0;
    stopAll();
    stage.pauseVideos();
    concealer.restore();
    deps.resetGesture();
    deps.setChromeHidden(false);
    deps.onSlideReset?.();
    carousel.setOffset(0);
    const backdropEl = stage.backdropEl();
    if (deps.activeIsVideo()) {
      deps.setAwaitingFile(false);
      if (backdropEl) backdropEl.style.opacity = "";
      deps.commitView(FIT_VIEW);
      return;
    }
    const el = stage.activeImgEl();
    if (!el || !backdropEl) return;
    clearFlightInlineStyles(el);
    stage.captureSettledRadius(el);
    deps.commitView(FIT_VIEW);
    if (untrack(deps.activeItem)?.file) {
      awaitFile(el, scrimFrom);
      return;
    }
    deps.setAwaitingFile(false);
    const source = stage.resolveActiveSource();
    const nat = naturalOf(el) ?? naturalOf(source);
    stage.applyNaturalTo(el, untrack(deps.activeIndex), nat);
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

  const jumpToSlide = (nextIndex: number) => {
    const items = untrack(deps.activeItems);
    const clamped = clampIndex(nextIndex, items.length);
    if (clamped === untrack(deps.activeIndex)) return;
    stopAll();
    stage.pauseVideos(clamped);
    stage.restoreFocusFromSlide();
    deps.resetGesture();
    const prevEl = stage.activeImgEl();
    resetSlideImg(prevEl);
    carousel.setOffset(0);
    deps.setShown((cur) => (cur ? { ...cur, index: clamped } : null));
    awaitActiveFile();
    deps.onIndexChange?.(clamped);
    deps.onSlideReset?.();
    deps.commitView(FIT_VIEW);
    stage.stageGeometry.invalidate();
    const backdropEl = stage.backdropEl();
    if (backdropEl) backdropEl.style.opacity = "";
    syncActiveConcealer();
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
    deps.setHoldsPage(false);
    deps.setShown(null);
    deps.setClosing(false);
  };

  const beginClose = () => {
    stage.pauseVideos();
    const el = stage.activeImgEl();
    const backdrop = stage.backdropEl();
    const item = untrack(deps.activeItem);
    const waiting = !untrack(deps.awaitingFile) && (pendingFlight !== null || decoder.pending());
    const flightPhase = flight.phase();
    const trackState = carousel.stop();
    if (zoomSpring.isRunning()) deps.setPoseValue(zoomSpring.stop());
    clearTimers();
    decoder.cancel();
    pendingFlight = null;
    deps.setClosing(true);
    deps.setDragging(false);
    deps.setSwiping(false);
    deps.clearGestureForClose();
    stage.stageGeometry.release();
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

    deps.setHoldsPage(false);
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
      const pose = deps.getPose();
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
      if (untrack(deps.closing)) finishClose();
    }, CLOSE_SAFETY_MS);
  };

  const onSlideImageLoad = (index: number, el: HTMLImageElement) => {
    const nat = naturalOf(el);
    if (nat) stage.applyNaturalTo(el, index, nat);
    if (index !== untrack(deps.activeIndex)) return;
    if (untrack(deps.awaitingFile)) {
      if (!untrack(deps.closing)) decoder.run(el, revealFile);
      return;
    }
    const source = pendingFlight;
    if (!source) return;
    pendingFlight = null;
    clearTimeout(loadTimer);
    loadTimer = undefined;
    if (untrack(deps.closing)) revealFallback();
    else if (deps.hasActiveGesture()) reveal(source);
    else decoder.run(el, () => reveal(source));
  };

  const onSlideImageError = (index: number, el: HTMLImageElement) => {
    if (index !== untrack(deps.activeIndex)) return;
    pendingFlight = null;
    decoder.cancel();
    clearTimeout(loadTimer);
    loadTimer = undefined;
    concealer.restore();
    flight.stop();
    if (!untrack(deps.closing)) {
      clearFlightInlineStyles(el);
      const backdropEl = stage.backdropEl();
      if (backdropEl) backdropEl.style.opacity = "";
      deps.commitView(FIT_VIEW);
    }
  };

  return {
    revealPending,
    canChangeSlide,
    restoreBackdrop,
    stopAll,
    syncActiveConcealer,
    finishFlightRest,
    awaitActiveFile,
    openImage,
    jumpToSlide,
    beginClose,
    onSlideImageLoad,
    onSlideImageError,
    setDismissCarry: (carry: DismissCarry | null) => {
      dismissCarry = carry;
    },
    restoreConcealer: () => concealer.restore(),
  };
}
