import { readPx } from "../motion/gestureMath";
import { createSignal, onCleanup, untrack } from "solid-js";
import {
  createMeasureCache,
  type createCarouselTrack,
  type createMediaViewerFlight,
  type createZoomSpring,
} from "./mediaViewerFlip";
import {
  isRectVisible,
  poseTransform,
  sourceFitOf,
  type Rect,
  type Size,
  type SourceFrame,
} from "./mediaViewerGeometry";
import {
  isMediaViewerVideo,
  type MediaViewerGallery,
  type MediaViewerItem,
} from "./mediaViewerGallery";
import { FIT_VIEW, type PanState, type Point, type Viewport } from "./zoom";

interface StageGeometry {
  center: Point;
  viewport: Viewport;
  trackWidth: number;
}

export function measureSource(source: HTMLImageElement): SourceFrame | null {
  if (!source.isConnected) return null;
  const box = source.getBoundingClientRect();
  const cs = getComputedStyle(source);
  const left = readPx(cs.borderLeftWidth) + readPx(cs.paddingLeft);
  const top = readPx(cs.borderTopWidth) + readPx(cs.paddingTop);
  const right = readPx(cs.borderRightWidth) + readPx(cs.paddingRight);
  const bottom = readPx(cs.borderBottomWidth) + readPx(cs.paddingBottom);
  const rect: Rect = {
    left: box.left + left,
    top: box.top + top,
    width: box.width - left - right,
    height: box.height - top - bottom,
  };
  if (!isRectVisible(rect, { width: window.innerWidth, height: window.innerHeight })) return null;
  return {
    rect,
    fit: sourceFitOf(cs.objectFit),
    radius: Math.max(0, readPx(cs.borderTopLeftRadius) - readPx(cs.borderLeftWidth)),
  };
}

export function naturalOf(el: HTMLImageElement | null | undefined): Size | null {
  return el && el.naturalWidth > 0 && el.naturalHeight > 0
    ? { width: el.naturalWidth, height: el.naturalHeight }
    : null;
}

export function sameGalleryItems(
  a: readonly MediaViewerItem[],
  b: readonly MediaViewerItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      isMediaViewerVideo(left) !== isMediaViewerVideo(right) ||
      left.src !== right.src ||
      left.sourceEl !== right.sourceEl ||
      left.file !== right.file
    )
      return false;
  }
  return true;
}

export function clampIndex(index: number, count: number): number {
  return Math.max(0, Math.min(Math.max(0, count - 1), index));
}

export function clearFlightInlineStyles(el: HTMLImageElement | undefined): void {
  if (!el) return;
  el.style.clipPath = "";
  el.style.borderRadius = "";
  el.style.opacity = "";
}

export function resetSlideImg(el: HTMLImageElement | undefined): void {
  if (!el) return;
  el.style.transform = poseTransform(FIT_VIEW);
  clearFlightInlineStyles(el);
}

interface MediaViewerStageDeps {
  activeIndex: () => number;
  activeItem: () => MediaViewerItem | null;
}

type MediaViewerStage = ReturnType<typeof createMediaViewerStage>;

export function createMediaViewerStage(deps: MediaViewerStageDeps) {
  let overlayEl: HTMLDivElement | undefined;
  let backdropEl: HTMLDivElement | undefined;
  let stageEl: HTMLDivElement | undefined;
  let trackEl: HTMLDivElement | undefined;
  let cachedSettledRadius: number | null = null;
  const [viewportVersion, setViewportVersion] = createSignal(0);

  const slideImgs = new Map<number, HTMLImageElement>();
  const slideVideos = new Map<number, HTMLVideoElement>();
  const slideNaturals = new Map<number, Size>();

  const activeImgEl = (): HTMLImageElement | undefined => slideImgs.get(untrack(deps.activeIndex));
  const activeVideoEl = (): HTMLVideoElement | undefined =>
    slideVideos.get(untrack(deps.activeIndex));

  const pauseVideos = (exceptIndex?: number) => {
    for (const [index, video] of slideVideos) {
      if (index === exceptIndex) continue;
      try {
        video.pause();
      } catch {
        void 0;
      }
    }
  };

  const resolveActiveSource = (): HTMLImageElement | null => {
    const el = untrack(deps.activeItem)?.sourceEl;
    return el?.isConnected ? el : null;
  };

  const activeNatural = (): Size | null => {
    const index = untrack(deps.activeIndex);
    return slideNaturals.get(index) ?? naturalOf(activeImgEl()) ?? naturalOf(resolveActiveSource());
  };

  const measureStage = (): StageGeometry => {
    const rect = stageEl?.getBoundingClientRect();
    const vw = stageEl?.clientWidth || window.innerWidth;
    const vh = stageEl?.clientHeight || window.innerHeight;
    const el = activeImgEl();
    return {
      center: rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
      trackWidth: trackEl?.clientWidth || window.innerWidth,
      viewport: { vw, vh, cw: el?.offsetWidth || vw, ch: el?.offsetHeight || vh },
    };
  };

  const stageGeometry = createMeasureCache(measureStage);
  const viewport = () => stageGeometry.get().viewport;
  const stageCenter = () => stageGeometry.get().center;

  const invalidateStage = () => {
    cachedSettledRadius = null;
    stageGeometry.invalidate();
    setViewportVersion((n) => n + 1);
  };

  const applyNaturalTo = (el: HTMLImageElement | undefined, index: number, size: Size | null) => {
    if (size) slideNaturals.set(index, size);
    else slideNaturals.delete(index);
    if (index === untrack(deps.activeIndex)) {
      stageGeometry.invalidate();
      setViewportVersion((n) => n + 1);
    }
    if (!el) return;
    if (size) {
      el.style.setProperty("--nw", String(size.width));
      el.style.setProperty("--nh", String(size.height));
      el.dataset.sized = "true";
    } else {
      el.style.removeProperty("--nw");
      el.style.removeProperty("--nh");
      delete el.dataset.sized;
    }
  };

  const toStageOffset = (clientX: number, clientY: number) => {
    const center = stageCenter();
    return { x: clientX - center.x, y: clientY - center.y };
  };

  const targetRect = (): Rect => {
    const { center } = measureStage();
    const el = activeImgEl();
    const width = el?.offsetWidth ?? 0;
    const height = el?.offsetHeight ?? 0;
    return { left: center.x - width / 2, top: center.y - height / 2, width, height };
  };

  const settledRadius = () => {
    if (cachedSettledRadius !== null) return cachedSettledRadius;
    const el = activeImgEl();
    if (!el) return 0;
    const value = readPx(getComputedStyle(el).borderTopLeftRadius);
    if (!el.style.borderRadius) cachedSettledRadius = value;
    return value;
  };

  const captureSettledRadius = (el: HTMLImageElement) => {
    cachedSettledRadius = readPx(getComputedStyle(el).borderTopLeftRadius);
  };

  const closingRadius = (el: HTMLImageElement) =>
    cachedSettledRadius ?? readPx(getComputedStyle(el).borderTopLeftRadius);

  const isPointInsideImage = (clientX: number, clientY: number): boolean => {
    const rect = activeImgEl()?.getBoundingClientRect();
    if (!rect) return false;
    return (
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
    );
  };

  const restoreFocusFromSlide = () => {
    const active = document.activeElement;
    if (active && trackEl?.contains(active)) overlayEl?.focus({ preventScroll: true });
  };

  const clearSlides = () => {
    slideImgs.clear();
    slideVideos.clear();
    slideNaturals.clear();
  };

  const bindSlideImg = (
    el: HTMLImageElement,
    index: number,
    sourceEl: HTMLImageElement | null | undefined,
  ) => {
    slideImgs.set(index, el);
    const nat = naturalOf(el) ?? naturalOf(sourceEl);
    if (nat) applyNaturalTo(el, index, nat);
    onCleanup(() => {
      if (slideImgs.get(index) === el) slideImgs.delete(index);
    });
  };

  const bindSlideVideo = (el: HTMLVideoElement, index: number) => {
    slideVideos.set(index, el);
    onCleanup(() => {
      try {
        el.pause();
      } catch {
        void 0;
      }
      if (slideVideos.get(index) === el) slideVideos.delete(index);
    });
  };

  return {
    overlayEl: () => overlayEl,
    backdropEl: () => backdropEl,
    trackEl: () => trackEl,
    setOverlayEl: (el: HTMLDivElement) => {
      overlayEl = el;
      onCleanup(() => {
        if (overlayEl === el) overlayEl = undefined;
      });
    },
    setBackdropEl: (el: HTMLDivElement) => {
      backdropEl = el;
      onCleanup(() => {
        if (backdropEl === el) backdropEl = undefined;
      });
    },
    setStageEl: (el: HTMLDivElement) => {
      stageEl = el;
      onCleanup(() => {
        if (stageEl === el) stageEl = undefined;
      });
    },
    setTrackEl: (el: HTMLDivElement) => {
      trackEl = el;
      onCleanup(() => {
        if (trackEl === el) trackEl = undefined;
      });
    },
    activeImgEl,
    activeVideoEl,
    pauseVideos,
    resolveActiveSource,
    activeNatural,
    applyNaturalTo,
    stageGeometry,
    viewportVersion,
    viewport,
    stageCenter,
    invalidateStage,
    toStageOffset,
    targetRect,
    settledRadius,
    captureSettledRadius,
    closingRadius,
    isPointInsideImage,
    restoreFocusFromSlide,
    clearSlides,
    bindSlideImg,
    bindSlideVideo,
  };
}

export interface MediaViewerRuntime extends MediaViewerStageDeps {
  stage: MediaViewerStage;
  flight: ReturnType<typeof createMediaViewerFlight>;
  carousel: ReturnType<typeof createCarouselTrack>;
  zoomSpring: ReturnType<typeof createZoomSpring>;
  activeItems: () => readonly MediaViewerItem[];
  activeIsVideo: () => boolean;
  closing: () => boolean;
  swiping: () => boolean;
  awaitingFile: () => boolean;
  view: () => PanState;
  chromeHidden: () => boolean;
  pose: { current: PanState };
  setPose: (next: PanState) => void;
  commitView: (next: PanState) => void;
  setShown: (
    next:
      | MediaViewerGallery
      | null
      | ((cur: MediaViewerGallery | null) => MediaViewerGallery | null),
  ) => void;
  setClosing: (value: boolean) => void;
  setDragging: (value: boolean) => void;
  setSwiping: (value: boolean) => void;
  setChromeHidden: (value: boolean) => void;
  setAwaitingFile: (value: boolean) => void;
  setHoldsPage: (value: boolean) => void;
  onIndexChange?: ((index: number) => void) | undefined;
  onSlideReset?: (() => void) | undefined;
}
