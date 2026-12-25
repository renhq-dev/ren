import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { createEnterPhase } from "../interaction/dialog";
import { prefersReducedMotion } from "../motion/gestures";
import {
  carouselBoundaryVelocity,
  carouselOffset,
  carouselStride,
  createCarouselTrack,
  createDecodeGate,
  createLightboxFlight,
  createMeasureCache,
  createSourceConcealer,
  createZoomSpring,
  dismissDragPose,
  gestureOnDrag,
  gestureOnPointerDown,
  invertCarouselOffset,
  isRectVisible,
  lightboxWheel,
  planCarouselSnap,
  poseToSpringRect,
  poseTransform,
  shouldDismissLightboxDrag,
  sourceFitOf,
  sourceSpringRect,
  TAP_SLOP_PX,
  targetSpringRect,
  transformSpringRect,
  visibleSlideIndices,
  type Gesture,
  type Rect,
  type Size,
  type SourceFrame,
  type SwipeGrab,
  type ZoomSpringGlideOptions,
} from "./lightboxFlip";
import { isLightboxVideo, type LightboxGallery, type LightboxImage } from "./lightboxGallery";
import { pinRemoteImageUrl } from "./remoteMedia";
import {
  projectMomentum,
  SPRING_FLICK,
  SPRING_UI,
  VelocityTracker,
  type SpringRectValue,
} from "../motion/spring";
import { onVisualViewportResize } from "../platform/viewport";
import {
  clampPan,
  DOUBLE_TAP_SCALE,
  elasticPan,
  FIT_VIEW,
  isSettled,
  isZoomed,
  KEY_ZOOM_STEP,
  panByKey,
  pinchZoomElastic,
  pinchZoomFromStart,
  planPanRelease,
  settleView,
  type PanState,
  type Viewport,
} from "./zoom";

interface LightboxControllerInput {
  image: () => LightboxImage | null;
  items: () => readonly LightboxImage[] | undefined;
  index: () => number | undefined;
  onIndexChange?: (index: number) => void;
  onClose: () => void;
  onSlideReset?: () => void;
}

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

interface StageGeometry {
  center: { x: number; y: number };
  viewport: Viewport;
}

interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

interface DismissCarry {
  velocity: { vx: number; vy: number };
  caughtRect: SpringRectValue | null;
  grabPose: PanState;
}

const DOUBLE_TAP_MS = 300;
const LOAD_WAIT_MS = 400;
const CLOSE_SAFETY_MS = 1500;
const COAST_MIN_PX_MS = 0.1;

function readPx(value: string): number {
  return Number.parseFloat(value) || 0;
}

function measureSource(source: HTMLImageElement): SourceFrame | null {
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

function naturalOf(el: HTMLImageElement | null | undefined): Size | null {
  return el && el.naturalWidth > 0 && el.naturalHeight > 0
    ? { width: el.naturalWidth, height: el.naturalHeight }
    : null;
}

function sameGalleryItems(a: readonly LightboxImage[], b: readonly LightboxImage[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      isLightboxVideo(a[i]) !== isLightboxVideo(b[i]) ||
      a[i].src !== b[i].src ||
      a[i].sourceEl !== b[i].sourceEl ||
      a[i].file !== b[i].file
    )
      return false;
  }
  return true;
}

function clampIndex(index: number, count: number): number {
  return Math.max(0, Math.min(Math.max(0, count - 1), index));
}

function clearFlightInlineStyles(el: HTMLImageElement | undefined): void {
  if (!el) return;
  el.style.clipPath = "";
  el.style.borderRadius = "";
  el.style.opacity = "";
}

function resetSlideImg(el: HTMLImageElement | undefined): void {
  if (!el) return;
  el.style.transform = poseTransform(FIT_VIEW);
  clearFlightInlineStyles(el);
}

function gestureKind(active: ActiveGesture): Gesture {
  return active.kind === "idle" ? "none" : active.kind;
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

  let overlayEl: HTMLDivElement | undefined;
  let backdropEl: HTMLDivElement | undefined;
  let stageEl: HTMLDivElement | undefined;
  let trackEl: HTMLDivElement | undefined;

  const slideImgs = new Map<number, HTMLImageElement>();
  const slideVideos = new Map<number, HTMLVideoElement>();
  const slideNaturals = new Map<number, Size>();
  const concealer = createSourceConcealer();
  const decoder = createDecodeGate();
  const pointers = new Map<number, { x: number; y: number }>();
  const velocityTracker = new VelocityTracker();

  let pose: PanState = FIT_VIEW;
  let activeGesture: ActiveGesture = { kind: "idle" };
  let pressRevealed = true;
  let pendingFlight: HTMLImageElement | null = null;
  let dismissCarry: DismissCarry | null = null;
  let cachedSettledRadius: number | null = null;
  let lastTapTime = 0;
  let webkitPinch: { active: boolean; scale: number } = { active: false, scale: 1 };
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;

  const isOpen = createMemo(() => input.image() !== null);
  const activeItems = createMemo(() => shown()?.items ?? []);
  const activeIndex = createMemo(() => shown()?.index ?? 0);
  const activeItem = createMemo(() => activeItems()[activeIndex()] ?? null);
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
  const activeImgEl = (): HTMLImageElement | undefined => slideImgs.get(untrack(activeIndex));
  const activeVideoEl = (): HTMLVideoElement | undefined => slideVideos.get(untrack(activeIndex));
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
    const el = untrack(activeItem)?.sourceEl;
    return el && el.isConnected ? el : null;
  };
  const activeNatural = (): Size | null => {
    const index = untrack(activeIndex);
    return slideNaturals.get(index) ?? naturalOf(activeImgEl()) ?? naturalOf(resolveActiveSource());
  };

  const requestClose = () => {
    if (untrack(isOpen)) input.onClose();
  };

  const setPose = (next: PanState) => {
    pose = next;
    const el = activeImgEl();
    if (el) el.style.transform = poseTransform(next);
  };

  const commitView = (next: PanState) => {
    setPose(next);
    setView(next);
  };

  const applyNaturalTo = (el: HTMLImageElement | undefined, index: number, size: Size | null) => {
    if (size) slideNaturals.set(index, size);
    else slideNaturals.delete(index);
    if (index === untrack(activeIndex)) stageGeometry.invalidate();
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

  const flight = createLightboxFlight(
    (frame) => {
      const el = activeImgEl();
      if (el) {
        pose = { scale: frame.pose.scale, x: frame.pose.x, y: frame.pose.y };
        el.style.transform = poseTransform(frame.pose);
        el.style.clipPath = frame.clip ?? "";
        el.style.borderRadius =
          frame.borderRadius !== null ? `${frame.borderRadius.toFixed(2)}px` : "";
        el.style.opacity = frame.opacity >= 0.999 ? "" : frame.opacity.toFixed(3);
      }
      if (backdropEl) {
        backdropEl.style.opacity = frame.scrim >= 0.999 ? "" : frame.scrim.toFixed(3);
      }
    },
    { targets: () => ({ img: activeImgEl(), backdrop: backdropEl }) },
  );

  const carousel = createCarouselTrack(
    (offsetPx) => {
      if (!trackEl) return;
      trackEl.style.transform =
        Math.abs(offsetPx) < 0.01 ? "" : `translate3d(${offsetPx.toFixed(2)}px, 0, 0)`;
    },
    { target: () => trackEl },
  );

  const zoomSpring = createZoomSpring((next) => setPose(next), { target: () => activeImgEl() });

  const measureStage = (): StageGeometry => {
    const rect = stageEl?.getBoundingClientRect();
    const vw = stageEl?.clientWidth || window.innerWidth;
    const vh = stageEl?.clientHeight || window.innerHeight;
    const el = activeImgEl();
    return {
      center: rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
      viewport: { vw, vh, cw: el?.offsetWidth || vw, ch: el?.offsetHeight || vh },
    };
  };

  const stageGeometry = createMeasureCache(measureStage);
  const viewport = () => stageGeometry.get().viewport;
  const stageCenter = () => stageGeometry.get().center;
  const invalidateStage = () => {
    cachedSettledRadius = null;
    stageGeometry.invalidate();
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

  const revealPending = () => untrack(awaitingFile) || pendingFlight !== null || decoder.pending();
  const canChangeSlide = () => untrack(awaitingFile) || !revealPending();

  const restoreBackdrop = () => {
    if (!backdropEl || untrack(closing) || untrack(swiping) || revealPending()) return;
    if (backdropEl.style.opacity === "" || backdropEl.style.opacity === "1") return;
    backdropEl.style.opacity = "";
  };

  const stopMotion = (): PanState => {
    const el = activeImgEl();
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
    restoreBackdrop();
    if (prefersReducedMotion()) {
      commitView(target);
      return;
    }
    setView(target);
    zoomSpring.glide(from, target, () => commitView(target), glideOptions);
  };

  const settle = () => {
    restoreBackdrop();
    const v = viewport();
    if (isSettled(pose, v)) {
      commitView(pose);
      return;
    }
    glideTo(settleView(pose, v));
  };

  const clearTimers = () => {
    clearTimeout(closeTimer);
    clearTimeout(tapTimer);
    clearTimeout(loadTimer);
    closeTimer = tapTimer = loadTimer = undefined;
  };

  const stopAll = () => {
    flight.stop();
    carousel.stop();
    zoomSpring.stop();
    clearTimers();
    decoder.cancel();
    pendingFlight = null;
  };

  const resetGesture = () => {
    pointers.clear();
    velocityTracker.reset();
    activeGesture = { kind: "idle" };
    pressRevealed = true;
    lastTapTime = 0;
    webkitPinch = { active: false, scale: 1 };
    dismissCarry = null;
    stageGeometry.release();
    setDragging(false);
    setSwiping(false);
  };

  const syncActiveConcealer = () => {
    const source = resolveActiveSource();
    if (source && measureSource(source)) concealer.hide(source);
    else concealer.restore();
  };

  const finishFlightRest = () => {
    clearFlightInlineStyles(activeImgEl());
    commitView(FIT_VIEW);
  };

  const revealFallback = () => {
    const el = activeImgEl();
    if (!el || !backdropEl) return;
    if (prefersReducedMotion()) {
      clearFlightInlineStyles(el);
      backdropEl.style.opacity = "";
      commitView(FIT_VIEW);
      return;
    }
    const target = targetRect();
    if (target.width <= 0 || target.height <= 0) {
      clearFlightInlineStyles(el);
      backdropEl.style.opacity = "";
      commitView(FIT_VIEW);
      return;
    }
    flight.fadeIn(targetSpringRect(target, settledRadius()), target, { onRest: finishFlightRest });
  };

  const awaitFile = (el: HTMLImageElement, scrimFrom: number) => {
    applyNaturalTo(el, untrack(activeIndex), null);
    setAwaitingFile(true);
    if (prefersReducedMotion()) {
      if (backdropEl) backdropEl.style.opacity = "";
      return;
    }
    const target = targetRect();
    flight.fadeIn(targetSpringRect(target, 0), target, { scrimFrom, onRest: finishFlightRest });
  };

  const awaitActiveFile = () => {
    decoder.cancel();
    if (activeIsVideo()) {
      setAwaitingFile(false);
      setChromeHidden(false);
      if (document.activeElement === document.body) overlayEl?.focus({ preventScroll: true });
      return;
    }
    const el = activeImgEl();
    const nat = naturalOf(el);
    if (nat) applyNaturalTo(el, untrack(activeIndex), nat);
    const loaded = el !== undefined && el.complete && el.naturalWidth > 0;
    setAwaitingFile(untrack(activeItem)?.file !== undefined && !loaded);
    if (document.activeElement === document.body) overlayEl?.focus({ preventScroll: true });
  };

  const revealFile = () => {
    const el = activeImgEl();
    if (!el || !backdropEl) return;
    const scrimFrom = flight.isRunning() ? flight.stop().scrim : 1;
    const target = targetRect();
    if (prefersReducedMotion() || target.width <= 0 || target.height <= 0) {
      backdropEl.style.opacity = "";
      finishFlightRest();
    } else {
      flight.fadeIn(targetSpringRect(target, settledRadius()), target, {
        scrimFrom,
        onRest: finishFlightRest,
      });
    }
    setAwaitingFile(false);
  };

  const flyIn = (source: HTMLImageElement): boolean => {
    const el = activeImgEl();
    const nat = activeNatural();
    if (!el || !nat) return false;
    const frame = measureSource(source);
    if (!frame) return false;
    const target = targetRect();
    if (target.width <= 0 || target.height <= 0) return false;
    concealer.hide(source);
    clearFlightInlineStyles(el);
    flight.openFrom(
      sourceSpringRect(frame, nat),
      targetSpringRect(target, settledRadius()),
      target,
      {
        preset: SPRING_UI,
        onRest: finishFlightRest,
      },
    );
    return true;
  };

  const reveal = (source: HTMLImageElement) => {
    if (activeGesture.kind !== "idle" || !flyIn(source)) revealFallback();
  };

  const openImage = () => {
    const scrimFrom = flight.isRunning() ? flight.snapshot().scrim : 0;
    stopAll();
    pauseVideos();
    concealer.restore();
    resetGesture();
    setChromeHidden(false);
    input.onSlideReset?.();
    carousel.setOffset(0);
    if (activeIsVideo()) {
      setAwaitingFile(false);
      if (backdropEl) backdropEl.style.opacity = "";
      commitView(FIT_VIEW);
      return;
    }
    const el = activeImgEl();
    if (!el || !backdropEl) return;
    clearFlightInlineStyles(el);
    cachedSettledRadius = readPx(getComputedStyle(el).borderTopLeftRadius);
    commitView(FIT_VIEW);
    if (untrack(activeItem)?.file) {
      awaitFile(el, scrimFrom);
      return;
    }
    setAwaitingFile(false);
    const source = resolveActiveSource();
    const nat = naturalOf(el) ?? naturalOf(source);
    applyNaturalTo(el, untrack(activeIndex), nat);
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

  const restoreFocusFromSlide = () => {
    const active = document.activeElement;
    if (active && trackEl?.contains(active)) overlayEl?.focus({ preventScroll: true });
  };

  const jumpToSlide = (nextIndex: number) => {
    const items = untrack(activeItems);
    const clamped = clampIndex(nextIndex, items.length);
    if (clamped === untrack(activeIndex)) return;
    stopAll();
    pauseVideos(clamped);
    restoreFocusFromSlide();
    resetGesture();
    const prevEl = activeImgEl();
    resetSlideImg(prevEl);
    carousel.setOffset(0);
    setShown((cur) => (cur ? { ...cur, index: clamped } : null));
    awaitActiveFile();
    input.onIndexChange?.(clamped);
    input.onSlideReset?.();
    commitView(FIT_VIEW);
    stageGeometry.invalidate();
    if (backdropEl) backdropEl.style.opacity = "";
    syncActiveConcealer();
  };

  const finishClose = () => {
    clearTimeout(closeTimer);
    closeTimer = undefined;
    flight.stop();
    carousel.stop();
    zoomSpring.stop();
    pauseVideos();
    concealer.restore();
    slideImgs.clear();
    slideVideos.clear();
    slideNaturals.clear();
    setHoldsPage(false);
    setShown(null);
    setClosing(false);
  };

  const beginClose = () => {
    pauseVideos();
    const el = activeImgEl();
    const backdrop = backdropEl;
    const item = untrack(activeItem);
    const waiting = !untrack(awaitingFile) && (pendingFlight !== null || decoder.pending());
    const flightPhase = flight.phase();
    const trackState = carousel.stop();
    if (zoomSpring.isRunning()) pose = zoomSpring.stop();
    clearTimers();
    decoder.cancel();
    pendingFlight = null;
    setClosing(true);
    setDragging(false);
    setSwiping(false);
    pointers.clear();
    stageGeometry.release();
    activeGesture = { kind: "idle" };
    if (!el || !backdrop || !item) {
      finishClose();
      return;
    }

    const reduced = prefersReducedMotion();
    const radius = cachedSettledRadius ?? readPx(getComputedStyle(el).borderTopLeftRadius);
    const target = targetRect();
    const nat = activeNatural();
    const source = resolveActiveSource();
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

    setHoldsPage(false);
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
      if (untrack(closing)) finishClose();
    }, CLOSE_SAFETY_MS);
  };

  createEffect(() => {
    const nextImage = input.image();
    const nextItems = input.items();
    const nextIndexProp = input.index();
    untrack(() => {
      if (!nextImage) {
        if (shown() && !closing()) beginClose();
        else setHoldsPage(false);
        return;
      }
      const items = nextItems && nextItems.length > 0 ? [...nextItems] : [nextImage];
      const index = clampIndex(nextIndexProp ?? 0, items.length);
      const current = shown();
      if (current && !closing() && sameGalleryItems(current.items, items)) {
        if (index !== current.index) jumpToSlide(index);
        return;
      }
      if (current && index !== current.index) resetSlideImg(activeImgEl());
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
        if (token > 0 && untrack(shown) && !untrack(closing)) openImage();
      },
      { defer: true },
    ),
  );

  const finishCarousel = (
    ended: Extract<ActiveGesture, { kind: "carousel" }>,
    commitable: boolean,
  ) => {
    const { vx } = velocityTracker.velocity(performance.now());
    const items = untrack(activeItems);
    const idx = untrack(activeIndex);
    const stride = carouselStride(trackEl?.clientWidth || window.innerWidth);
    const delta = commitable
      ? planCarouselSnap(ended.dragOffset, vx, stride, idx, items.length)
      : 0;
    if (delta !== 0) {
      const prevEl = activeImgEl();
      if (flight.isRunning()) flight.stop();
      resetSlideImg(prevEl);
      if (backdropEl) backdropEl.style.opacity = "";
      const nextIndex = idx + delta;
      pauseVideos(nextIndex);
      restoreFocusFromSlide();
      const rebased = ended.dragOffset + delta * stride;
      setShown((cur) => (cur ? { ...cur, index: nextIndex } : null));
      awaitActiveFile();
      input.onIndexChange?.(nextIndex);
      input.onSlideReset?.();
      commitView(FIT_VIEW);
      stageGeometry.invalidate();
      syncActiveConcealer();
      carousel.rebaseAndSettle(rebased, vx);
      return;
    }
    const boundedVx = carouselBoundaryVelocity(ended.rawDx, vx, idx, items.length, stride);
    carousel.animateTo(0, boundedVx);
    if (!flight.isRunning()) settle();
  };

  const finishSwipe = (ended: Extract<ActiveGesture, { kind: "swipe" }>, dismissable: boolean) => {
    const { vx, vy } = velocityTracker.velocity(performance.now());
    if (dismissable && shouldDismissLightboxDrag(ended.dy, vy, viewport().vh)) {
      dismissCarry = {
        velocity: { vx, vy },
        caughtRect: ended.caughtRect,
        grabPose: ended.grab.pose,
      };
      requestClose();
      return;
    }
    setSwiping(false);
    const target = targetRect();
    const radius = settledRadius();
    const scrimFrom = backdropEl ? Number(backdropEl.style.opacity || "1") : 1;
    if (prefersReducedMotion() || target.width <= 0 || target.height <= 0) {
      clearFlightInlineStyles(activeImgEl());
      if (backdropEl) backdropEl.style.opacity = "";
      commitView(FIT_VIEW);
      return;
    }
    const fromRect = ended.caughtRect
      ? transformSpringRect(ended.caughtRect, ended.grab.pose, pose)
      : poseToSpringRect(pose, target, radius);
    flight.snapBack(
      fromRect,
      targetSpringRect(target, radius),
      target,
      { vx, vy },
      scrimFrom,
      finishFlightRest,
    );
  };

  const finishPan = (ended: Extract<ActiveGesture, { kind: "pan" }>) => {
    const v = viewport();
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
      glideTo({ scale: pose.scale, ...projected }, { vx, vy, preset: SPRING_FLICK });
    } else if (plan.kind === "rebound") {
      const clamped = clampPan(panRaw.x, panRaw.y, pose.scale, v.vw, v.vh, v.cw, v.ch);
      glideTo({ scale: pose.scale, ...clamped });
    } else if (plan.kind === "settle") {
      settle();
    } else {
      commitView(pose);
    }
  };

  const cancelActivePointers = () => {
    if (pointers.size === 0 && activeGesture.kind === "idle") return;
    const ended = activeGesture;
    pointers.clear();
    velocityTracker.reset();
    activeGesture = { kind: "idle" };
    stageGeometry.release();
    setDragging(false);
    if (ended.kind === "swipe") finishSwipe(ended, false);
    else if (ended.kind === "carousel") finishCarousel(ended, false);
    else if (ended.kind === "pan" || ended.kind === "pinch") settle();
  };

  const onWindowBlur = () => cancelActivePointers();
  const onVisibilityChange = () => {
    if (document.hidden) cancelActivePointers();
  };

  window.addEventListener("resize", invalidateStage);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("visibilitychange", onVisibilityChange);
  const stopViewport = onVisualViewportResize(invalidateStage);

  onCleanup(() => {
    stopAll();
    pauseVideos();
    concealer.restore();
    window.removeEventListener("resize", invalidateStage);
    window.removeEventListener("blur", onWindowBlur);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    stopViewport();
  });

  const onSlideImageLoad = (index: number, el: HTMLImageElement) => {
    const nat = naturalOf(el);
    if (nat) applyNaturalTo(el, index, nat);
    if (index !== untrack(activeIndex)) return;
    if (untrack(awaitingFile)) {
      if (!untrack(closing)) decoder.run(el, revealFile);
      return;
    }
    const source = pendingFlight;
    if (!source) return;
    pendingFlight = null;
    clearTimeout(loadTimer);
    loadTimer = undefined;
    if (untrack(closing)) revealFallback();
    else if (activeGesture.kind !== "idle") reveal(source);
    else decoder.run(el, () => reveal(source));
  };

  const onSlideImageError = (index: number, el: HTMLImageElement) => {
    if (index !== untrack(activeIndex)) return;
    pendingFlight = null;
    decoder.cancel();
    clearTimeout(loadTimer);
    loadTimer = undefined;
    concealer.restore();
    flight.stop();
    if (!untrack(closing)) {
      clearFlightInlineStyles(el);
      if (backdropEl) backdropEl.style.opacity = "";
      commitView(FIT_VIEW);
    }
  };

  const isPointInsideImage = (clientX: number, clientY: number): boolean => {
    const rect = activeImgEl()?.getBoundingClientRect();
    if (!rect) return false;
    return (
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
    );
  };

  const zoomAt = (
    factor: number,
    clientX: number,
    clientY: number,
    animate: boolean,
    from?: PanState,
  ) => {
    const stopped = stopMotion();
    restoreBackdrop();
    const v = viewport();
    const base = from ?? stopped;
    const current = base.scale < 1 ? settleView(base, v) : base;
    const off = toStageOffset(clientX, clientY);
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
    if (animate) glideTo(next);
    else commitView(next);
  };

  const zoomAtCenter = (factor: number) => {
    const center = stageCenter();
    const from = zoomSpring.isRunning() ? untrack(view) : undefined;
    zoomAt(factor, center.x, center.y, true, from);
  };

  const toggleDoubleTap = (clientX: number, clientY: number) => {
    const current = stopMotion();
    restoreBackdrop();
    if (isZoomed(current)) glideTo(FIT_VIEW);
    else zoomAt(DOUBLE_TAP_SCALE / Math.max(1, current.scale), clientX, clientY, true);
  };

  const pointerPair = () => {
    const [a, b] = Array.from(pointers.values());
    return a && b ? [a, b] : null;
  };

  const startPinch = () => {
    const pair = pointerPair();
    if (!pair) return;
    const [a, b] = pair;
    stageGeometry.capture();
    activeGesture = {
      kind: "pinch",
      startView: pose.scale < 1 ? settleView(pose, viewport()) : pose,
      startDist: Math.hypot(b.x - a.x, b.y - a.y),
      startMid: toStageOffset((a.x + b.x) / 2, (a.y + b.y) / 2),
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (untrack(closing)) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest("button, video")) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      void 0;
    }
    const caughtCarousel = carousel.isRunning() ? carousel.stop() : { offset: 0, velocity: 0 };
    if (zoomSpring.isRunning()) commitView(zoomSpring.stop());
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const videoSlide = activeIsVideo();
    const revealed = videoSlide || (!revealPending() && (pointers.size === 1 || pressRevealed));
    const rawNext = gestureOnPointerDown(pointers.size, gestureKind(activeGesture), revealed);
    const next = videoSlide && rawNext === "pinch" ? "ignore" : rawNext;

    if (next === "pinch") {
      if (activeGesture.kind === "swipe") {
        setSwiping(false);
        restoreBackdrop();
      }
      stopMotion();
      restoreBackdrop();
      carousel.setOffset(0);
      startPinch();
      setDragging(true);
    } else if (next === "ignore") {
      carousel.setOffset(0);
      activeGesture = { kind: "ignore" };
    } else if (pointers.size === 1) {
      pressRevealed = revealed;
      stageGeometry.capture();
      velocityTracker.reset();
      velocityTracker.add(e.clientX, e.clientY, performance.now());
      if (
        canChangeSlide() &&
        !isZoomed(pose) &&
        untrack(activeItems).length > 1 &&
        Math.abs(caughtCarousel.offset) >= 1
      ) {
        const stride = carouselStride(trackEl?.clientWidth || window.innerWidth);
        const startOffset = invertCarouselOffset(
          caughtCarousel.offset,
          untrack(activeIndex),
          untrack(activeItems).length,
          stride,
        );
        activeGesture = {
          kind: "carousel",
          startX: e.clientX,
          startOffset,
          rawDx: startOffset,
          dragOffset: caughtCarousel.offset,
        };
        clearTimeout(tapTimer);
        tapTimer = undefined;
        setDragging(true);
      } else {
        activeGesture = {
          kind: "pending",
          startX: e.clientX,
          startY: e.clientY,
          startPose: pose,
          moved: false,
          downOnImage: !videoSlide && revealed && isPointInsideImage(e.clientX, e.clientY),
          pressRevealed: revealed,
          canChangeSlide: canChangeSlide(),
        };
        if (isZoomed(pose)) setDragging(true);
      }
    }
  };

  const applySwipeDrag = (swipe: Extract<ActiveGesture, { kind: "swipe" }>) => {
    const dragged = dismissDragPose(swipe.grab, swipe.dx, swipe.dy, viewport().vh, swipe.baseScrim);
    setPose(dragged.pose);
    if (backdropEl) backdropEl.style.opacity = dragged.scrim.toFixed(3);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2 && activeGesture.kind === "pinch" && activeGesture.startDist > 0) {
      const pair = pointerPair();
      if (!pair) return;
      const [a, b] = pair;
      const mid = toStageOffset((a.x + b.x) / 2, (a.y + b.y) / 2);
      setPose(
        pinchZoomElastic(
          activeGesture.startView,
          activeGesture.startMid.x,
          activeGesture.startMid.y,
          mid.x,
          mid.y,
          Math.hypot(b.x - a.x, b.y - a.y) / activeGesture.startDist,
          viewport(),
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
      setPose({
        scale: activeGesture.startPose.scale,
        ...elasticPan(
          activeGesture.rawX,
          activeGesture.rawY,
          activeGesture.startPose.scale,
          viewport(),
        ),
      });
      return;
    }

    if (activeGesture.kind === "carousel") {
      const stride = carouselStride(trackEl?.clientWidth || window.innerWidth);
      activeGesture.rawDx = activeGesture.startOffset + (e.clientX - activeGesture.startX);
      activeGesture.dragOffset = carouselOffset(
        activeGesture.rawDx,
        untrack(activeIndex),
        untrack(activeItems).length,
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
      hasMultiple: untrack(activeItems).length > 1,
    });
    if (!activeGesture.pressRevealed && next !== "carousel") return;
    if (activeIsVideo() && next !== "carousel") return;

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
      setPose({
        scale: activeGesture.startPose.scale,
        ...elasticPan(rawX, rawY, activeGesture.startPose.scale, viewport()),
      });
      return;
    }

    if (next === "carousel") {
      clearTimeout(tapTimer);
      tapTimer = undefined;
      setDragging(true);
      const stride = carouselStride(trackEl?.clientWidth || window.innerWidth);
      const dragOffset = carouselOffset(
        dx,
        untrack(activeIndex),
        untrack(activeItems).length,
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
      clearTimeout(tapTimer);
      tapTimer = undefined;
      const center = stageCenter();
      let baseScrim: number;
      let caughtRect: SpringRectValue | null;
      let grabPose: PanState;
      if (flight.isRunning()) {
        const caught = flight.stop();
        const el = activeImgEl();
        if (el) {
          el.style.clipPath = caught.clip ?? "";
          el.style.borderRadius =
            caught.borderRadius !== null ? `${caught.borderRadius.toFixed(2)}px` : "";
          el.style.opacity = "";
        }
        pose = { scale: caught.pose.scale, x: caught.pose.x, y: caught.pose.y };
        baseScrim = caught.scrim;
        caughtRect = caught.rect;
        grabPose = pose;
      } else {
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
      setSwiping(true);
      setDragging(true);
      applySwipeDrag(swipe);
    }
  };

  const handleTap = (e: PointerEvent, downOnImage: boolean) => {
    if (!downOnImage && !isZoomed(pose)) {
      clearTimeout(tapTimer);
      tapTimer = undefined;
      requestClose();
      return;
    }
    const now = performance.now();
    if (tapTimer && now - lastTapTime < DOUBLE_TAP_MS) {
      clearTimeout(tapTimer);
      tapTimer = undefined;
      lastTapTime = 0;
      toggleDoubleTap(e.clientX, e.clientY);
      return;
    }
    lastTapTime = now;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      tapTimer = undefined;
      const hide = !untrack(chromeHidden);
      if (
        hide &&
        document.activeElement !== overlayEl &&
        overlayEl?.contains(document.activeElement)
      )
        overlayEl.focus({ preventScroll: true });
      setChromeHidden(hide);
    }, DOUBLE_TAP_MS);
    if (!flight.isRunning()) settle();
  };

  const releasePointer = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);

    if (pointers.size >= 2) {
      if (activeGesture.kind === "pinch" && !revealPending() && pressRevealed) startPinch();
      return;
    }
    if (pointers.size === 1) {
      if (activeGesture.kind !== "pinch") return;
      const v = viewport();
      if (!isSettled(pose, v)) {
        settle();
        activeGesture = { kind: "ignore" };
        setDragging(false);
        return;
      }
      commitView(pose);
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
    stageGeometry.release();
    setDragging(false);
    if (ended.kind === "swipe") finishSwipe(ended, !cancelled);
    else if (ended.kind === "carousel") finishCarousel(ended, !cancelled);
    else if (ended.kind === "pan") finishPan(ended);
    else if (ended.kind === "pending" && !ended.moved && !cancelled)
      handleTap(e, ended.downOnImage);
    else if (!flight.isRunning()) settle();
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (untrack(closing) || pointers.size > 0 || activeIsVideo()) return;
    const intent = lightboxWheel(e, isZoomed(pose), !revealPending());
    if (intent.kind === "none") return;
    if (intent.kind === "pinch") {
      if (!webkitPinch.active) zoomAt(intent.factor, e.clientX, e.clientY, false);
    } else if (intent.kind === "step") {
      zoomAt(intent.factor, e.clientX, e.clientY, true);
    } else {
      const current = stopMotion();
      restoreBackdrop();
      commitView(
        settleView({ ...current, x: current.x + intent.dx, y: current.y + intent.dy }, viewport()),
      );
    }
  };

  const onWebkitGestureStart = (e: Event) => {
    e.preventDefault();
    if (pointers.size > 0 || revealPending() || activeIsVideo()) return;
    webkitPinch = { active: true, scale: 1 };
    stopMotion();
    restoreBackdrop();
  };

  const onWebkitGestureChange = (e: Event) => {
    e.preventDefault();
    if (!webkitPinch.active || pointers.size > 0 || untrack(closing) || activeIsVideo()) return;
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
    stageEl = el;
    el.addEventListener("gesturestart", onWebkitGestureStart);
    el.addEventListener("gesturechange", onWebkitGestureChange);
    el.addEventListener("gestureend", onWebkitGestureEnd);
    onCleanup(() => {
      el.removeEventListener("gesturestart", onWebkitGestureStart);
      el.removeEventListener("gesturechange", onWebkitGestureChange);
      el.removeEventListener("gestureend", onWebkitGestureEnd);
    });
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

  const stepSlide = (delta: -1 | 1) => {
    if (untrack(closing) || !canChangeSlide()) return;
    jumpToSlide(untrack(activeIndex) + delta);
  };

  const canZoom = () => !untrack(closing) && !activeIsVideo() && !revealPending();

  const zoomIn = () => {
    if (!canZoom()) return;
    zoomAtCenter(KEY_ZOOM_STEP);
  };

  const zoomOut = () => {
    if (!canZoom()) return;
    zoomAtCenter(1 / KEY_ZOOM_STEP);
  };

  const resetZoom = () => {
    if (!canZoom()) return;
    glideTo(FIT_VIEW);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || untrack(closing)) return;
    const target = e.target as HTMLElement | null;
    const videoTarget = Boolean(target?.closest("video"));
    const videoSlide = activeIsVideo();
    if (e.key === " ") {
      if (target?.closest("button, a, input, textarea, select, video")) return;
      e.preventDefault();
      if (e.repeat) return;
      if (videoSlide) {
        const video = activeVideoEl();
        if (video) {
          if (video.paused) void video.play?.();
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
      !revealPending() &&
      (e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown")
    ) {
      const targetView = zoomSpring.isRunning() ? untrack(view) : pose;
      if (isZoomed(targetView)) {
        stopMotion();
        const next = panByKey(targetView, e.key, viewport());
        if (next) {
          e.preventDefault();
          restoreBackdrop();
          commitView(next);
          return;
        }
      }
    }
    if (!canChangeSlide()) return;
    if (!e.shiftKey && e.key === "ArrowLeft" && activeItems().length > 1) {
      e.preventDefault();
      jumpToSlide(untrack(activeIndex) - 1);
      return;
    }
    if (!e.shiftKey && e.key === "ArrowRight" && activeItems().length > 1) {
      e.preventDefault();
      jumpToSlide(untrack(activeIndex) + 1);
      return;
    }
    if (videoSlide || revealPending()) return;
    if (e.key === "+" || e.key === "=") zoomAtCenter(KEY_ZOOM_STEP);
    else if (e.key === "-" || e.key === "_") zoomAtCenter(1 / KEY_ZOOM_STEP);
    else if (e.key === "0") glideTo(FIT_VIEW);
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
    overlayRef: () => overlayEl,
    setOverlayEl: (el: HTMLDivElement) => {
      overlayEl = el;
    },
    setBackdropEl: (el: HTMLDivElement) => {
      backdropEl = el;
    },
    setTrackEl: (el: HTMLDivElement) => {
      trackEl = el;
    },
    setActionsEl: (el: HTMLDivElement) => {
      el.addEventListener("pointerdown", () => setChromeHidden(false));
    },
    setNavEl: (el: HTMLDivElement) => {
      el.addEventListener("pointerdown", () => setChromeHidden(false));
    },
    setZoomEl: (el: HTMLDivElement) => {
      el.addEventListener("pointerdown", () => setChromeHidden(false));
    },
    bindStage,
    bindSlideImg,
    bindSlideVideo,
    onSlideImageLoad,
    onSlideImageError,
    onPointerDown,
    onPointerMove,
    releasePointer,
    onWheel,
    onKeyDown,
  };
}
