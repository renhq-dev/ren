import { createSignal } from "solid-js";
import { createKeyboardFlight, readFlightEasing } from "./keyboardFlight";
import {
  isCoarsePointer,
  PHONE_MEDIA_QUERY,
  prefersReducedMotion,
  subscribeMediaQuery,
  supportsMatchMedia,
  type MediaQueryHost,
} from "./media";
import { createByteLru } from "../byteLru";
import { onSurfaceChange, type Surface } from "../surface";

interface VisualViewportInput {
  innerHeight: number;
  vvHeight: number;
  vvOffsetTop: number;
  vvScale: number;
  baselineHeight?: number;
  hasEditableFocus?: boolean;
  isTouchViewport?: boolean;
  wasKeyboardOpen?: boolean;
}

interface VisualViewportState {
  height: number | null;
  offsetTop: number;
  keyboardOpen: boolean;
  fullKeyboardOpen: boolean;
  heightShrunk: boolean;
}

interface VisualViewportBounds {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PINCH_ZOOM_THRESHOLD = 1.02;
const ACTIVE_HEIGHT_DELTA_PX = 2;
const KEYBOARD_OPEN_DELTA_PX = 40;
const FULL_KEYBOARD_DELTA_PX = 150;
const MIN_VIEWPORT_HEIGHT_PX = 120;
const WIDTH_CHANGE_EPSILON_PX = 2;
const ROTATION_SWAP_TOLERANCE_PX = 80;
const MAX_CACHED_WIDTHS = 4;
const SETTLE_DELAYS_MS = [120, 320, 550] as const;
const NATIVE_KEYBOARD_EVENT = "ren-native-keyboard";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

const INACTIVE_STATE: VisualViewportState = {
  height: null,
  offsetTop: 0,
  keyboardOpen: false,
  fullKeyboardOpen: false,
  heightShrunk: false,
};

function isPinchZoomed(scale: number): boolean {
  return Number.isFinite(scale) && scale > PINCH_ZOOM_THRESHOLD;
}

const EDITABLE_TARGET_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as Partial<HTMLElement> | null;
  return Boolean(el?.isContentEditable || (el?.tagName && EDITABLE_TARGET_TAGS.has(el.tagName)));
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if (el.shadowRoot?.activeElement) return isEditableElement(el.shadowRoot.activeElement);
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA") {
    const ta = el as HTMLTextAreaElement;
    return !ta.readOnly && !ta.disabled;
  }
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    if (input.readOnly || input.disabled) return false;
    return !NON_TEXT_INPUT_TYPES.has((input.type || "text").toLowerCase());
  }
  return Boolean((el as Partial<HTMLElement>).isContentEditable);
}

export function computeVisualViewportState(input: VisualViewportInput): VisualViewportState {
  const {
    innerHeight,
    vvHeight,
    vvOffsetTop,
    vvScale,
    baselineHeight,
    hasEditableFocus = false,
    isTouchViewport: touch = false,
    wasKeyboardOpen = false,
  } = input;
  if (
    !Number.isFinite(innerHeight) ||
    !Number.isFinite(vvHeight) ||
    innerHeight <= 0 ||
    vvHeight <= 0 ||
    isPinchZoomed(vvScale)
  ) {
    return INACTIVE_STATE;
  }

  const layoutDelta = Math.max(0, innerHeight - vvHeight);
  const validBaseline =
    typeof baselineHeight === "number" && Number.isFinite(baselineHeight) && baselineHeight > 0
      ? baselineHeight
      : 0;
  const useBaselineShrink =
    touch && (hasEditableFocus || wasKeyboardOpen) && validBaseline > vvHeight;
  const baselineDelta = useBaselineShrink ? validBaseline - vvHeight : 0;
  const shrinkDelta = Math.max(layoutDelta, baselineDelta);
  const heightShrunk = shrinkDelta > ACTIVE_HEIGHT_DELTA_PX;
  const rawOffset = Number.isFinite(vvOffsetTop) ? Math.max(0, Math.round(vvOffsetTop)) : 0;

  if (!heightShrunk && rawOffset === 0) {
    return INACTIVE_STATE;
  }

  const layoutDiverged = layoutDelta > ACTIVE_HEIGHT_DELTA_PX || rawOffset > 0;
  const maxRefHeight = Math.max(innerHeight, validBaseline);
  const maxOffset = Math.max(0, Math.round(maxRefHeight - vvHeight));
  const offsetTop = maxOffset > 0 ? Math.min(rawOffset, maxOffset) : rawOffset;

  return {
    height: layoutDiverged ? Math.max(MIN_VIEWPORT_HEIGHT_PX, Math.round(vvHeight)) : null,
    offsetTop,
    keyboardOpen: shrinkDelta >= KEYBOARD_OPEN_DELTA_PX,
    fullKeyboardOpen: shrinkDelta >= FULL_KEYBOARD_DELTA_PX,
    heightShrunk,
  };
}

interface NativeKeyboard {
  inset: number;
  duration: number;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : null;
}

export function readNativeKeyboard(detail: unknown): NativeKeyboard | null {
  if (!detail || typeof detail !== "object") return null;
  const { inset, duration } = detail as Record<string, unknown>;
  const px = finiteNonNegative(inset);
  if (px === null) return null;
  return { inset: px, duration: finiteNonNegative(duration) ?? 0 };
}

function computeNativeKeyboardState(innerHeight: number, inset: number): VisualViewportState {
  return computeVisualViewportState({
    innerHeight,
    vvHeight: innerHeight - inset,
    vvOffsetTop: 0,
    vvScale: 1,
  });
}

function toVisualViewportBounds(
  vv: VisualViewport | null,
  state: VisualViewportState,
): VisualViewportBounds {
  const height =
    state.height ??
    (vv && state.heightShrunk ? Math.max(MIN_VIEWPORT_HEIGHT_PX, Math.round(vv.height)) : null);
  if (!vv || height === null) {
    return { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight };
  }
  return {
    top: state.offsetTop,
    left: Math.max(0, Math.round(vv.offsetLeft)),
    width: Math.max(1, Math.round(vv.width)),
    height,
  };
}

let activeStateReader: (() => VisualViewportState) | null = null;
const viewportResizeListeners = new Set<() => void>();
const [touchKeyboardOpen, setTouchKeyboardOpen] = createSignal(false);
export { touchKeyboardOpen };

function readFallbackState(vv: VisualViewport | null): VisualViewportState {
  if (!vv) return INACTIVE_STATE;
  return computeVisualViewportState({
    innerHeight: window.innerHeight,
    vvHeight: vv.height,
    vvOffsetTop: vv.offsetTop,
    vvScale: vv.scale,
  });
}

function notifyViewportResize() {
  for (const listener of viewportResizeListeners) listener();
}

function readCurrentState(vv: VisualViewport | null): VisualViewportState {
  return activeStateReader ? activeStateReader() : readFallbackState(vv);
}

export function getVisualViewportBounds(): VisualViewportBounds {
  if (typeof window === "undefined") {
    return { top: 0, left: 0, width: 1024, height: 768 };
  }
  const vv = window.visualViewport;
  return toVisualViewportBounds(vv, readCurrentState(vv));
}

export function onVisualViewportResize(listener: () => void): () => void {
  const vv = typeof window === "undefined" ? null : window.visualViewport;
  viewportResizeListeners.add(listener);
  vv?.addEventListener("resize", listener);
  return () => {
    viewportResizeListeners.delete(listener);
    vv?.removeEventListener("resize", listener);
  };
}

export function isTouchKeyboardOpen(): boolean {
  return isCoarsePointer() && readCurrentState(window.visualViewport).fullKeyboardOpen;
}

const PHONE_THEME_COLOR = "#151a20";
const PHONE_SHEET_THEME_COLOR = "#0b0d10";
const WIDE_THEME_COLOR = "#0d1116";
const AMOLED_THEME_COLOR = "#000000";

function parseHexRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

const PHONE_THEME_RGB = parseHexRgb(PHONE_THEME_COLOR);
const PHONE_SHEET_THEME_RGB = parseHexRgb(PHONE_SHEET_THEME_COLOR);

function formatHexRgb(r: number, g: number, b: number): string {
  const channel = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function blendPhoneThemeColor(scrimProgress: number): string {
  const t = Number.isFinite(scrimProgress) ? Math.max(0, Math.min(1, scrimProgress)) : 0;
  if (t <= 0) return PHONE_THEME_COLOR;
  if (t >= 1) return PHONE_SHEET_THEME_COLOR;
  return formatHexRgb(
    PHONE_THEME_RGB[0] + (PHONE_SHEET_THEME_RGB[0] - PHONE_THEME_RGB[0]) * t,
    PHONE_THEME_RGB[1] + (PHONE_SHEET_THEME_RGB[1] - PHONE_THEME_RGB[1]) * t,
    PHONE_THEME_RGB[2] + (PHONE_SHEET_THEME_RGB[2] - PHONE_THEME_RGB[2]) * t,
  );
}

export function resolveThemeColor(
  isPhone: boolean,
  scrimProgress = 0,
  surface: Surface = "slate",
): string {
  if (surface === "amoled") return AMOLED_THEME_COLOR;
  return isPhone ? blendPhoneThemeColor(scrimProgress) : WIDE_THEME_COLOR;
}

const sheetScrims = new Map<object, number>();
const themeColorSyncs = new Set<() => void>();

function activeSheetScrimProgress(): number {
  let max = 0;
  for (const progress of sheetScrims.values()) {
    if (progress > max) max = progress;
  }
  return max;
}

function notifyThemeColor(): void {
  for (const sync of themeColorSyncs) sync();
}

export function registerSheetThemeColor(): {
  setProgress: (progress: number) => void;
  dispose: () => void;
} {
  const token = {};
  return {
    setProgress: (progress: number) => {
      const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
      if (clamped <= 0) {
        if (!sheetScrims.delete(token)) return;
      } else {
        if (sheetScrims.get(token) === clamped) return;
        sheetScrims.set(token, clamped);
      }
      notifyThemeColor();
    },
    dispose: () => {
      if (sheetScrims.delete(token)) notifyThemeColor();
    },
  };
}

export function bindThemeColor(
  doc: {
    querySelector: (selector: string) => Element | null;
    documentElement?: { dataset?: { surface?: string } };
  },
  win: MediaQueryHost,
): () => void {
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta || !supportsMatchMedia(win)) return () => {};
  let isPhone = false;
  let last: string | null = null;
  let ready = false;
  const sync = () => {
    const activeSurface: Surface =
      doc.documentElement?.dataset?.surface === "amoled" ? "amoled" : "slate";
    const next = resolveThemeColor(isPhone, activeSheetScrimProgress(), activeSurface);
    if (next === last) return;
    last = next;
    meta.setAttribute("content", next);
  };
  const offPhone = subscribeMediaQuery(
    PHONE_MEDIA_QUERY,
    (matches) => {
      isPhone = matches;
      if (ready) sync();
    },
    { host: win, immediate: true },
  );
  themeColorSyncs.add(sync);
  const offSurface = onSurfaceChange(sync);
  ready = true;
  sync();
  return () => {
    themeColorSyncs.delete(sync);
    offSurface();
    offPhone();
  };
}

let safeTopProbe: HTMLElement | null = null;

export function getSafeTopInset(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  if (!safeTopProbe) {
    safeTopProbe = document.createElement("div");
    safeTopProbe.style.position = "fixed";
    safeTopProbe.style.top = "var(--safe-top, 0px)";
    safeTopProbe.style.visibility = "hidden";
    safeTopProbe.style.pointerEvents = "none";
    document.documentElement.appendChild(safeTopProbe);
  }
  const parsed = Number.parseFloat(getComputedStyle(safeTopProbe).top);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

function rootViewportHeight(inset: number): string {
  const px = Math.max(0, Math.round(inset));
  return px > 0 ? `max(${MIN_VIEWPORT_HEIGHT_PX}px, calc(100dvh - ${px}px))` : "100dvh";
}

interface BindVisualViewportOptions {
  instantKeyboard?: () => boolean;
}

export function bindVisualViewport(options: BindVisualViewportOptions = {}): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const root = document.documentElement;
  const appRoot = document.getElementById("root");
  const vv = window.visualViewport;
  const initialInset = Number.parseFloat(root.style.getPropertyValue("--kb-inset"));
  let nativeInset: number | null =
    root.dataset.nativeKeyboard === "true"
      ? Number.isFinite(initialInset)
        ? Math.max(0, initialInset)
        : 0
      : null;

  const writeAppRoot = (inset: number) => {
    if (!appRoot) return;
    appRoot.style.setProperty("--vv-height", rootViewportHeight(inset));
    if (Math.round(inset) >= KEYBOARD_OPEN_DELTA_PX) appRoot.dataset.keyboardOpen = "true";
    else delete appRoot.dataset.keyboardOpen;
  };

  const mirrorAppRoot = (keyboardOpen: boolean) => {
    if (!appRoot) return;
    appRoot.style.removeProperty("--vv-height");
    if (keyboardOpen) appRoot.dataset.keyboardOpen = "true";
    else delete appRoot.dataset.keyboardOpen;
  };

  const flight = createKeyboardFlight({
    write: writeAppRoot,
    afterCommit: notifyViewportResize,
    instant: () => prefersReducedMotion() || Boolean(options.instantKeyboard?.()),
    onFlyingChange: (flying) => {
      if (!appRoot) return;
      if (flying) appRoot.dataset.keyboardFlying = "true";
      else delete appRoot.dataset.keyboardFlying;
    },
  });

  let prevKeyboardOpen = false;
  let prevHeight: string | null = root.style.getPropertyValue("--vv-height") || null;
  let prevTop: string | null = root.style.getPropertyValue("--vv-top") || null;
  let shouldResetScrollOnClose = false;
  let baselineWidth = Math.round(vv?.width ?? window.innerWidth);
  let baselineHeight = Math.max(window.innerHeight, Math.round(vv?.height ?? 0));
  const baselineByWidth = createByteLru<number>({ maxEntries: MAX_CACHED_WIDTHS });
  if (baselineWidth > 0 && baselineHeight > 0) {
    baselineByWidth.set(String(baselineWidth), baselineHeight);
  }
  let frameRaf = 0;
  let resyncTimer = 0;
  const settleTimers: number[] = [];

  const rememberBaseline = (width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    baselineByWidth.set(String(width), height);
  };

  const clearSettle = () => {
    while (settleTimers.length > 0) {
      window.clearTimeout(settleTimers.pop());
    }
  };

  const clearResync = () => {
    if (resyncTimer) {
      window.clearTimeout(resyncTimer);
      resyncTimer = 0;
    }
  };

  const readState = (): VisualViewportState => {
    if (nativeInset !== null) return computeNativeKeyboardState(window.innerHeight, nativeInset);
    if (!vv) return INACTIVE_STATE;

    const scale = vv.scale;
    const zoomed = isPinchZoomed(scale);
    const curWidth = Math.round(vv.width || window.innerWidth);
    const curHeight = Math.round(vv.height);
    const curMaxHeight = Math.max(window.innerHeight, curHeight);
    const editableFocused = isEditableElement(document.activeElement ?? null);
    const touch = isCoarsePointer();

    if (!zoomed && Math.abs(curWidth - baselineWidth) > WIDTH_CHANGE_EPSILON_PX) {
      const prevWidth = baselineWidth;
      const prevBaseHeight = baselineHeight;
      baselineWidth = curWidth;
      const cachedHeight = baselineByWidth.get(String(curWidth));
      if (cachedHeight && cachedHeight >= curMaxHeight) {
        baselineHeight = cachedHeight;
      } else if (
        prevKeyboardOpen &&
        editableFocused &&
        touch &&
        prevBaseHeight > 0 &&
        curWidth >= prevBaseHeight - ROTATION_SWAP_TOLERANCE_PX &&
        prevWidth > curMaxHeight
      ) {
        baselineHeight = prevWidth;
      } else {
        baselineHeight = curMaxHeight;
      }
      rememberBaseline(baselineWidth, baselineHeight);
    } else if (!zoomed && curMaxHeight > baselineHeight) {
      baselineHeight = curMaxHeight;
      rememberBaseline(baselineWidth, baselineHeight);
    } else if (
      !zoomed &&
      !prevKeyboardOpen &&
      !editableFocused &&
      Math.abs(window.innerHeight - vv.height) <= ACTIVE_HEIGHT_DELTA_PX &&
      vv.offsetTop <= 0.5
    ) {
      baselineHeight = curMaxHeight;
      rememberBaseline(baselineWidth, baselineHeight);
    }

    return computeVisualViewportState({
      innerHeight: window.innerHeight,
      vvHeight: vv.height,
      vvOffsetTop: vv.offsetTop,
      vvScale: scale,
      baselineHeight,
      hasEditableFocus: editableFocused,
      isTouchViewport: touch,
      wasKeyboardOpen: prevKeyboardOpen,
    });
  };

  const apply = () => {
    const zoomed = Boolean(vv && isPinchZoomed(vv.scale));
    if (!zoomed && window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }

    let state = readState();

    if (shouldResetScrollOnClose && !state.keyboardOpen && !state.heightShrunk && !zoomed) {
      shouldResetScrollOnClose = false;
      if (vv && vv.offsetTop > 0.5) {
        window.scrollTo(0, 0);
        state = readState();
      }
    }

    const ownsHeight = nativeInset === null && state.height !== null;
    const nextHeight = ownsHeight ? `${state.height}px` : null;
    const nextTop = ownsHeight ? `${state.offsetTop}px` : null;

    if (nextHeight !== prevHeight) {
      if (nextHeight === null) root.style.removeProperty("--vv-height");
      else root.style.setProperty("--vv-height", nextHeight);
      prevHeight = nextHeight;
    }

    if (nextTop !== prevTop) {
      if (nextTop === null) root.style.removeProperty("--vv-top");
      else root.style.setProperty("--vv-top", nextTop);
      prevTop = nextTop;
    }

    setTouchKeyboardOpen(isCoarsePointer() && state.fullKeyboardOpen);

    if (state.keyboardOpen !== prevKeyboardOpen) {
      if (state.keyboardOpen) root.dataset.keyboardOpen = "true";
      else delete root.dataset.keyboardOpen;
      prevKeyboardOpen = state.keyboardOpen;
    }

    if (nativeInset === null) mirrorAppRoot(state.keyboardOpen);

    if (state.keyboardOpen && nativeInset === null) {
      shouldResetScrollOnClose = true;
      const editableFocused = isEditableElement(document.activeElement ?? null);
      if (
        !editableFocused &&
        vv &&
        !zoomed &&
        Math.abs(window.innerHeight - vv.height) <= ACTIVE_HEIGHT_DELTA_PX
      ) {
        if (!resyncTimer) {
          resyncTimer = window.setTimeout(() => {
            resyncTimer = 0;
            if (isPinchZoomed(vv.scale)) return;
            if (
              !isEditableElement(document.activeElement ?? null) &&
              Math.abs(window.innerHeight - vv.height) <= ACTIVE_HEIGHT_DELTA_PX
            ) {
              baselineHeight = Math.max(window.innerHeight, Math.round(vv.height));
              rememberBaseline(baselineWidth, baselineHeight);
              apply();
            }
          }, 360);
        }
      } else {
        clearResync();
      }
    } else {
      clearResync();
    }
  };

  const scheduleApply = () => {
    if (frameRaf) return;
    frameRaf = requestAnimationFrame(() => {
      frameRaf = 0;
      apply();
    });
  };

  const scheduleSettle = () => {
    clearSettle();
    for (const delay of SETTLE_DELAYS_MS) {
      settleTimers.push(window.setTimeout(apply, delay));
    }
  };

  const onViewportEvent = () => {
    apply();
    scheduleSettle();
  };

  const onTransitionEvent = () => {
    scheduleApply();
    scheduleSettle();
  };

  const onNativeKeyboard = (e: Event) => {
    const next = readNativeKeyboard((e as CustomEvent<unknown>).detail);
    if (!next) return;
    nativeInset = next.inset;
    clearSettle();
    clearResync();
    apply();
    const easing = readFlightEasing(root.style.getPropertyValue("--kb-ease"));
    if (!flight.to(next.inset, next.duration, easing)) notifyViewportResize();
  };

  activeStateReader = readState;

  apply();
  if (nativeInset !== null) flight.set(nativeInset);
  vv?.addEventListener("resize", onViewportEvent);
  vv?.addEventListener("scroll", onViewportEvent);
  window.addEventListener("resize", onViewportEvent);
  window.addEventListener("scroll", onViewportEvent, { passive: true });
  window.addEventListener("orientationchange", onTransitionEvent);
  window.addEventListener(NATIVE_KEYBOARD_EVENT, onNativeKeyboard);
  document.addEventListener("focusin", onTransitionEvent);
  document.addEventListener("focusout", onTransitionEvent);

  return () => {
    if (frameRaf) {
      cancelAnimationFrame(frameRaf);
      frameRaf = 0;
    }
    clearSettle();
    clearResync();
    flight.dispose();
    if (activeStateReader === readState) {
      activeStateReader = null;
    }
    vv?.removeEventListener("resize", onViewportEvent);
    vv?.removeEventListener("scroll", onViewportEvent);
    window.removeEventListener("resize", onViewportEvent);
    window.removeEventListener("scroll", onViewportEvent);
    window.removeEventListener("orientationchange", onTransitionEvent);
    window.removeEventListener(NATIVE_KEYBOARD_EVENT, onNativeKeyboard);
    document.removeEventListener("focusin", onTransitionEvent);
    document.removeEventListener("focusout", onTransitionEvent);
    root.style.removeProperty("--vv-height");
    root.style.removeProperty("--vv-top");
    delete root.dataset.keyboardOpen;
    mirrorAppRoot(false);
    delete appRoot?.dataset.keyboardFlying;
    setTouchKeyboardOpen(false);
  };
}
