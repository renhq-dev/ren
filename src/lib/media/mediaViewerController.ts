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

type ZoomAction = "in" | "out" | "fit";
const zoomKeys = new Map<string, ZoomAction>([
  ["+", "in"],
  ["=", "in"],
  ["-", "out"],
  ["_", "out"],
  ["0", "fit"],
]);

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

  window.addEventListener("resize", stage.invalidateStage);
  window.addEventListener("blur", gestures.cancelActivePointers);
  const stopVisibility = onVisibilityChange((hidden) => {
    if (hidden) gestures.cancelActivePointers();
  });
  const stopViewport = onVisualViewportResize(stage.invalidateStage);

  onCleanup(() => {
    transitions.stopAll();
    stage.pauseVideos();
    transitions.restoreConcealer();
    window.removeEventListener("resize", stage.invalidateStage);
    window.removeEventListener("blur", gestures.cancelActivePointers);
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

  const zoom = (action: ZoomAction, animate: boolean) => {
    if (!canZoom()) return false;
    if (action === "fit") {
      if (animate) glideTo(FIT_VIEW);
      else commitImmediate(FIT_VIEW);
    } else {
      gestures.zoomAtCenter(action === "in" ? KEY_ZOOM_STEP : 1 / KEY_ZOOM_STEP, animate);
    }
    return true;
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
    if (!canZoom()) return false;
    const targetView = zoomSpring.isRunning() ? untrack(view) : pose.current;
    if (!isZoomed(targetView)) return false;
    const next = panByKey(targetView, direction, stage.viewport());
    if (!next) return false;
    if (animate) glideTo(next);
    else commitImmediate(next);
    return true;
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
    const target = e.target instanceof Element ? e.target : null;
    if (e.key === " ") {
      if (target?.closest("button, a, input, textarea, select, video")) return;
      e.preventDefault();
      if (e.repeat) return;
      if (!activeIsVideo()) {
        requestClose();
        return;
      }
      const video = stage.activeVideoEl();
      if (video?.paused) void video.play().catch(() => {});
      else video?.pause();
      return;
    }
    if (target?.closest("video")) return;
    const { key } = e;
    if (
      !e.shiftKey &&
      (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown") &&
      panBy(key, false)
    ) {
      e.preventDefault();
      return;
    }
    if (!transitions.canChangeSlide()) return;
    if (!e.shiftKey && (key === "ArrowLeft" || key === "ArrowRight") && activeItems().length > 1) {
      e.preventDefault();
      transitions.jumpToSlide(untrack(activeIndex) + (key === "ArrowLeft" ? -1 : 1));
      return;
    }
    const action = zoomKeys.get(key);
    if (action && zoom(action, false)) e.preventDefault();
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
    zoom,
    canPan,
    panBy,
    overlayRef: stage.overlayEl,
    setOverlayEl: stage.setOverlayEl,
    setBackdropEl: stage.setBackdropEl,
    setTrackEl: stage.setTrackEl,
    bindControls: (el: HTMLDivElement) => {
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
