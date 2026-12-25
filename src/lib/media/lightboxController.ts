import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { createEnterPhase } from "../interaction/dialog";
import { isImeKeyEvent } from "../interaction/keyGuards";
import { prefersReducedMotion } from "../motion/gestures";
import {
  createCarouselTrack,
  createLightboxFlight,
  createZoomSpring,
  poseTransform,
  visibleSlideIndices,
  type ZoomSpringGlideOptions,
} from "./lightboxFlip";
import { isLightboxVideo, type LightboxGallery, type LightboxImage } from "./lightboxGallery";
import { pinRemoteImageUrl } from "./remoteMedia";
import { onVisualViewportResize } from "../platform/viewport";
import {
  FIT_VIEW,
  isSettled,
  isZoomed,
  KEY_ZOOM_STEP,
  panByKey,
  settleView,
  type PanState,
} from "./zoom";
import {
  clampIndex,
  clearFlightInlineStyles,
  createLightboxStage,
  resetSlideImg,
  sameGalleryItems,
} from "./lightboxStage";
import { createLightboxTransitions } from "./lightboxTransitions";
import { createLightboxGestures } from "./lightboxGestures";

export type LightboxPanDirection = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

interface LightboxControllerInput {
  image: () => LightboxImage | null;
  items: () => readonly LightboxImage[] | undefined;
  index: () => number | undefined;
  onIndexChange?: (index: number) => void;
  onClose: () => void;
  onSlideReset?: () => void;
}

export function createLightboxController(input: LightboxControllerInput) {
  const [shown, setShown] = createSignal<LightboxGallery | null>(null);
  const [openToken, setOpenToken] = createSignal(0);
  const [closing, setClosing] = createSignal(false);
  const [view, setView] = createSignal<PanState>(FIT_VIEW);
  const [dragging, setDragging] = createSignal(false);
  const [swiping, setSwiping] = createSignal(false);
  const [chromeHidden, setChromeHidden] = createSignal(false);
  const [awaitingFile, setAwaitingFile] = createSignal(false);
  const [holdsPage, setHoldsPage] = createSignal(false);

  const entered = createEnterPhase({
    mounted: () => shown() !== null,
    visible: () => !closing(),
    immediate: () => false,
  });

  let pose: PanState = FIT_VIEW;

  const isOpen = createMemo(() => input.image() !== null);
  const activeItems = createMemo(() => shown()?.items ?? []);
  const activeIndex = createMemo(() => shown()?.index ?? 0);
  const activeItem = createMemo(() => activeItems().at(activeIndex()) ?? null);
  const isActiveVideo = createMemo(() => isLightboxVideo(activeItem()));
  const visibleSlides = createMemo(() => visibleSlideIndices(activeIndex(), activeItems().length));

  createEffect(() => {
    const items = activeItems();
    if (items.length === 0) return;
    const releases = items
      .filter((item) => !isLightboxVideo(item))
      .map((item) => pinRemoteImageUrl(item.src));
    onCleanup(() => {
      for (const release of releases) release();
    });
  });

  const activeIsVideo = () => isLightboxVideo(untrack(activeItem));

  const stage = createLightboxStage({ activeIndex, activeItem });

  const requestClose = () => {
    if (untrack(isOpen)) input.onClose();
  };

  const setPose = (next: PanState) => {
    pose = next;
    const el = stage.activeImgEl();
    if (el) el.style.transform = poseTransform(next);
  };

  const commitView = (next: PanState) => {
    setPose(next);
    setView(next);
  };

  const flight = createLightboxFlight(
    (frame) => {
      const el = stage.activeImgEl();
      if (el) {
        pose = { scale: frame.pose.scale, x: frame.pose.x, y: frame.pose.y };
        el.style.transform = poseTransform(frame.pose);
        el.style.clipPath = frame.clip ?? "";
        el.style.borderRadius =
          frame.borderRadius !== null ? `${frame.borderRadius.toFixed(2)}px` : "";
        el.style.opacity = frame.opacity >= 0.999 ? "" : frame.opacity.toFixed(3);
      }
      const backdropEl = stage.backdropEl();
      if (backdropEl) {
        backdropEl.style.opacity = frame.scrim >= 0.999 ? "" : frame.scrim.toFixed(3);
      }
    },
    { targets: () => ({ img: stage.activeImgEl(), backdrop: stage.backdropEl() }) },
  );

  const carousel = createCarouselTrack(
    (offsetPx) => {
      const trackEl = stage.trackEl();
      if (!trackEl) return;
      trackEl.style.transform =
        Math.abs(offsetPx) < 0.01 ? "" : `translate3d(${offsetPx.toFixed(2)}px, 0, 0)`;
    },
    { target: () => stage.trackEl() },
  );

  const zoomSpring = createZoomSpring((next) => setPose(next), {
    target: () => stage.activeImgEl(),
  });

  const stopMotion = (): PanState => {
    const el = stage.activeImgEl();
    if (flight.isRunning()) {
      const snap = flight.stop();
      clearFlightInlineStyles(el);
      commitView({ scale: snap.pose.scale, x: snap.pose.x, y: snap.pose.y });
    } else if (el && (el.style.clipPath || el.style.borderRadius)) {
      clearFlightInlineStyles(el);
    }
    if (zoomSpring.isRunning()) commitView(zoomSpring.stop());
    return pose;
  };

  const glideTo = (target: PanState, glideOptions?: ZoomSpringGlideOptions) => {
    const from = stopMotion();
    transitions.restoreBackdrop();
    if (prefersReducedMotion()) {
      commitView(target);
      return;
    }
    setView(target);
    zoomSpring.glide(from, target, () => commitView(target), glideOptions);
  };

  const settle = () => {
    transitions.restoreBackdrop();
    const v = stage.viewport();
    if (isSettled(pose, v)) {
      commitView(pose);
      return;
    }
    glideTo(settleView(pose, v));
  };

  const transitions = createLightboxTransitions({
    stage,
    flight,
    carousel,
    zoomSpring,
    activeItems,
    activeIndex,
    activeItem,
    activeIsVideo,
    closing,
    swiping,
    awaitingFile,
    getPose: () => pose,
    setPoseValue: (next) => {
      pose = next;
    },
    commitView,
    setShown,
    setClosing,
    setDragging,
    setSwiping,
    setChromeHidden,
    setAwaitingFile,
    setHoldsPage,
    hasActiveGesture: () => gestures.hasActiveGesture(),
    resetGesture: () => gestures.resetGesture(),
    clearGestureForClose: () => gestures.clearForClose(),
    clearTapTimer: () => gestures.clearTapTimer(),
    onIndexChange: input.onIndexChange,
    onSlideReset: input.onSlideReset,
  });

  const gestures = createLightboxGestures({
    stage,
    flight,
    carousel,
    zoomSpring,
    activeItems,
    activeIndex,
    activeIsVideo,
    closing,
    view,
    chromeHidden,
    getPose: () => pose,
    setPoseValue: (next) => {
      pose = next;
    },
    setPose,
    commitView,
    stopMotion,
    glideTo,
    settle,
    restoreBackdrop: transitions.restoreBackdrop,
    revealPending: transitions.revealPending,
    canChangeSlide: transitions.canChangeSlide,
    setShown,
    setDragging,
    setSwiping,
    setChromeHidden,
    setDismissCarry: transitions.setDismissCarry,
    awaitActiveFile: transitions.awaitActiveFile,
    syncActiveConcealer: transitions.syncActiveConcealer,
    finishFlightRest: transitions.finishFlightRest,
    requestClose,
    onIndexChange: input.onIndexChange,
    onSlideReset: input.onSlideReset,
  });

  createEffect(() => {
    const nextImage = input.image();
    const nextItems = input.items();
    const nextIndexProp = input.index();
    untrack(() => {
      if (!nextImage) {
        if (shown() && !closing()) transitions.beginClose();
        else setHoldsPage(false);
        return;
      }
      const items = nextItems && nextItems.length > 0 ? [...nextItems] : [nextImage];
      const index = clampIndex(nextIndexProp ?? 0, items.length);
      const current = shown();
      if (current && !closing() && sameGalleryItems(current.items, items)) {
        if (index !== current.index) transitions.jumpToSlide(index);
        return;
      }
      if (current && index !== current.index) resetSlideImg(stage.activeImgEl());
      setClosing(false);
      setHoldsPage(true);
      setShown({ items, index });
      setOpenToken((n) => n + 1);
    });
  });

  createEffect(
    on(
      openToken,
      (token) => {
        if (token > 0 && untrack(shown) && !untrack(closing)) transitions.openImage();
      },
      { defer: true },
    ),
  );

  const onWindowBlur = () => gestures.cancelActivePointers();
  const onVisibilityChange = () => {
    if (document.hidden) gestures.cancelActivePointers();
  };

  window.addEventListener("resize", stage.invalidateStage);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("visibilitychange", onVisibilityChange);
  const stopViewport = onVisualViewportResize(stage.invalidateStage);

  onCleanup(() => {
    transitions.stopAll();
    stage.pauseVideos();
    transitions.restoreConcealer();
    window.removeEventListener("resize", stage.invalidateStage);
    window.removeEventListener("blur", onWindowBlur);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    stopViewport();
  });

  const stepSlide = (delta: -1 | 1) => {
    if (untrack(closing) || !transitions.canChangeSlide()) return;
    transitions.jumpToSlide(untrack(activeIndex) + delta);
  };

  const canZoom = () => !untrack(closing) && !activeIsVideo() && !transitions.revealPending();

  const commitImmediate = (next: PanState) => {
    stopMotion();
    transitions.restoreBackdrop();
    commitView(next);
  };

  const zoomIn = (animate = true) => {
    if (!canZoom()) return;
    gestures.zoomAtCenter(KEY_ZOOM_STEP, animate);
  };

  const zoomOut = (animate = true) => {
    if (!canZoom()) return;
    gestures.zoomAtCenter(1 / KEY_ZOOM_STEP, animate);
  };

  const resetZoom = (animate = true) => {
    if (!canZoom()) return;
    if (animate) glideTo(FIT_VIEW);
    else commitImmediate(FIT_VIEW);
  };

  const canPan = (direction: LightboxPanDirection): boolean => {
    stage.viewportVersion();
    const current = view();
    if (!isZoomed(current)) return false;
    const next = panByKey(current, direction, stage.viewport());
    return Boolean(
      next && (Math.abs(next.x - current.x) > 0.5 || Math.abs(next.y - current.y) > 0.5),
    );
  };

  const panBy = (direction: LightboxPanDirection, animate = true) => {
    if (!canZoom()) return;
    const targetView = zoomSpring.isRunning() ? untrack(view) : pose;
    if (!isZoomed(targetView)) return;
    const next = panByKey(targetView, direction, stage.viewport());
    if (!next) return;
    if (animate) glideTo(next);
    else commitImmediate(next);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      untrack(closing)
    )
      return;
    const target = e.target as HTMLElement | null;
    const videoTarget = Boolean(target?.closest("video"));
    const videoSlide = activeIsVideo();
    if (e.key === " ") {
      if (target?.closest("button, a, input, textarea, select, video")) return;
      e.preventDefault();
      if (e.repeat) return;
      if (videoSlide) {
        const video = stage.activeVideoEl();
        if (video) {
          if (video.paused && typeof video.play === "function") void video.play();
          else video.pause();
        }
        return;
      }
      requestClose();
      return;
    }
    if (videoTarget) return;
    if (
      !videoSlide &&
      !e.shiftKey &&
      !transitions.revealPending() &&
      (e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown")
    ) {
      const targetView = zoomSpring.isRunning() ? untrack(view) : pose;
      if (isZoomed(targetView)) {
        stopMotion();
        const next = panByKey(targetView, e.key, stage.viewport());
        if (next) {
          e.preventDefault();
          transitions.restoreBackdrop();
          commitView(next);
          return;
        }
      }
    }
    if (!transitions.canChangeSlide()) return;
    if (!e.shiftKey && e.key === "ArrowLeft" && activeItems().length > 1) {
      e.preventDefault();
      transitions.jumpToSlide(untrack(activeIndex) - 1);
      return;
    }
    if (!e.shiftKey && e.key === "ArrowRight" && activeItems().length > 1) {
      e.preventDefault();
      transitions.jumpToSlide(untrack(activeIndex) + 1);
      return;
    }
    if (videoSlide || transitions.revealPending()) return;
    if (e.key === "+" || e.key === "=") gestures.zoomAtCenter(KEY_ZOOM_STEP, false);
    else if (e.key === "-" || e.key === "_") gestures.zoomAtCenter(1 / KEY_ZOOM_STEP, false);
    else if (e.key === "0") commitImmediate(FIT_VIEW);
    else return;
    e.preventDefault();
  };

  return {
    activeItems,
    activeIndex,
    activeItem,
    isActiveVideo,
    visibleSlides,
    entered,
    closing,
    view,
    dragging,
    swiping,
    chromeHidden,
    awaitingFile,
    holdsPage,
    requestClose,
    stepSlide,
    zoomIn,
    zoomOut,
    resetZoom,
    canPan,
    panBy,
    overlayRef: stage.overlayEl,
    setOverlayEl: stage.setOverlayEl,
    setBackdropEl: stage.setBackdropEl,
    setTrackEl: stage.setTrackEl,
    setActionsEl: (el: HTMLDivElement) => {
      el.addEventListener("pointerdown", () => setChromeHidden(false));
    },
    setNavEl: (el: HTMLDivElement) => {
      el.addEventListener("pointerdown", () => setChromeHidden(false));
    },
    setZoomEl: (el: HTMLDivElement) => {
      el.addEventListener("pointerdown", () => setChromeHidden(false));
    },
    bindStage: gestures.bindStage,
    bindSlideImg: stage.bindSlideImg,
    bindSlideVideo: stage.bindSlideVideo,
    onSlideImageLoad: transitions.onSlideImageLoad,
    onSlideImageError: transitions.onSlideImageError,
    onPointerDown: gestures.onPointerDown,
    onPointerMove: gestures.onPointerMove,
    releasePointer: gestures.releasePointer,
    onWheel: gestures.onWheel,
    onKeyDown,
  };
}
