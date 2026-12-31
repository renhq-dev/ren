import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { createEnterPhase } from "../motion/presence";
import { isImeKeyEvent } from "../interaction/inputGuards";
import { prefersReducedMotion } from "../platform/media";
import {
  createCarouselTrack,
  createMediaViewerFlight,
  createZoomSpring,
  type ZoomSpringGlideOptions,
} from "./mediaViewerFlip";
import { poseTransform, visibleSlideIndices } from "./mediaViewerGeometry";
import {
  isMediaViewerVideo,
  type MediaViewerGallery,
  type MediaViewerItem,
} from "./mediaViewerGallery";
import { pinRemoteImageUrl } from "./remoteMedia";
import { onVisualViewportResize } from "../platform/viewport";
import { onVisibilityChange } from "../platform/wake";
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
  createMediaViewerStage,
  resetSlideImg,
  sameGalleryItems,
  type MediaViewerRuntime,
} from "./mediaViewerStage";
import { createMediaViewerTransitions } from "./mediaViewerTransitions";
import { createMediaViewerGestures } from "./mediaViewerGestures";

type MediaViewerPanDirection = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

interface MediaViewerControllerInput {
  image: () => MediaViewerItem | null;
  items: () => readonly MediaViewerItem[] | undefined;
  index: () => number | undefined;
  onIndexChange?: (index: number) => void;
  onClose: () => void;
  onSlideReset?: () => void;
}

export function createMediaViewerController(input: MediaViewerControllerInput) {
  const [shown, setShown] = createSignal<MediaViewerGallery | null>(null);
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

  const pose = { current: FIT_VIEW };

  const isOpen = createMemo(() => input.image() !== null);
  const activeItems = createMemo(() => shown()?.items ?? []);
  const activeIndex = createMemo(() => shown()?.index ?? 0);
  const activeItem = createMemo(() => activeItems().at(activeIndex()) ?? null);
  const isActiveVideo = createMemo(() => isMediaViewerVideo(activeItem()));
  const visibleSlides = createMemo(() => visibleSlideIndices(activeIndex(), activeItems().length));

  createEffect(activeItems, (items) => {
    if (items.length === 0) return undefined;
    const releases = items
      .filter((item) => !isMediaViewerVideo(item))
      .map((item) => pinRemoteImageUrl(item.src));
    return () => {
      for (const release of releases) release();
    };
  });

  const activeIsVideo = () => isMediaViewerVideo(untrack(activeItem));

  const stage = createMediaViewerStage({ activeIndex, activeItem });

  const requestClose = () => {
    if (untrack(isOpen)) input.onClose();
  };

  const setPose = (next: PanState) => {
    pose.current = next;
    const el = stage.activeImgEl();
    if (el) el.style.transform = poseTransform(next);
  };

  const commitView = (next: PanState) => {
    setPose(next);
    setView(next);
  };

  const flight = createMediaViewerFlight(
    (frame) => {
      const el = stage.activeImgEl();
      if (el) {
        pose.current = { scale: frame.pose.scale, x: frame.pose.x, y: frame.pose.y };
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
    return pose.current;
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
    if (isSettled(pose.current, v)) {
      commitView(pose.current);
      return;
    }
    glideTo(settleView(pose.current, v));
  };

  const runtime: MediaViewerRuntime = {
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
    view,
    chromeHidden,
    pose,
    setPose,
    commitView,
    setShown,
    setClosing,
    setDragging,
    setSwiping,
    setChromeHidden,
    setAwaitingFile,
    setHoldsPage,
    onIndexChange: input.onIndexChange,
    onSlideReset: input.onSlideReset,
  };

  const transitions = createMediaViewerTransitions(runtime, {
    hasActiveGesture: () => gestures.hasActiveGesture(),
    resetGesture: () => gestures.resetGesture(),
    clearForClose: () => gestures.clearForClose(),
    clearTapTimer: () => gestures.clearTapTimer(),
  });

  const gestures = createMediaViewerGestures(
    runtime,
    { stopMotion, glideTo, settle },
    transitions,
    requestClose,
  );

  createEffect(
    () => {
      const nextImage = input.image();
      const nextItems = input.items();
      const nextIndexProp = input.index();
      return { nextImage, nextItems, nextIndexProp };
    },
    ({ nextImage, nextItems, nextIndexProp }) => {
      const current = untrack(shown);
      if (!nextImage) {
        if (current && !untrack(closing)) transitions.beginClose();
        else setHoldsPage(false);
        return;
      }
      const items = nextItems && nextItems.length > 0 ? [...nextItems] : [nextImage];
      const index = clampIndex(nextIndexProp ?? 0, items.length);
      if (current && !untrack(closing) && sameGalleryItems(current.items, items)) {
        if (index !== current.index) transitions.jumpToSlide(index);
        return;
      }
      if (current && index !== current.index) resetSlideImg(stage.activeImgEl());
      setClosing(false);
      setHoldsPage(true);
      setShown({ items, index });
      setOpenToken((n) => n + 1);
    },
  );

  createEffect(
    openToken,
    (token) => {
      if (token > 0 && untrack(shown) && !untrack(closing)) transitions.openImage();
    },
    { defer: true },
  );

  const onWindowBlur = () => gestures.cancelActivePointers();

  window.addEventListener("resize", stage.invalidateStage);
  window.addEventListener("blur", onWindowBlur);
  const stopVisibility = onVisibilityChange((hidden) => {
    if (hidden) gestures.cancelActivePointers();
  });
  const stopViewport = onVisualViewportResize(stage.invalidateStage);

  onCleanup(() => {
    transitions.stopAll();
    stage.pauseVideos();
    transitions.restoreConcealer();
    window.removeEventListener("resize", stage.invalidateStage);
    window.removeEventListener("blur", onWindowBlur);
    stopVisibility();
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

  const canPan = (direction: MediaViewerPanDirection): boolean => {
    stage.viewportVersion();
    const current = view();
    if (!isZoomed(current)) return false;
    const next = panByKey(current, direction, stage.viewport());
    return Boolean(
      next && (Math.abs(next.x - current.x) > 0.5 || Math.abs(next.y - current.y) > 0.5),
    );
  };

  const panBy = (direction: MediaViewerPanDirection, animate = true) => {
    if (!canZoom()) return;
    const targetView = zoomSpring.isRunning() ? untrack(view) : pose.current;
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
          if (video.paused) void video.play().catch(() => {});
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
      const targetView = zoomSpring.isRunning() ? untrack(view) : pose.current;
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
