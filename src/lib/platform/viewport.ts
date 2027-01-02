import { isRecord } from "@ren/protocol/ren/records";
import type { Rect } from "./geometry";
import { createRoot, createSignal } from "solid-js";
import { createKeyboardFlight, readFlightEasing, type KeyboardSpring } from "./keyboardFlight";
import { isCoarsePointer, prefersReducedMotion } from "./media";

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

const PINCH_ZOOM_THRESHOLD = 1.02;
const ACTIVE_HEIGHT_DELTA_PX = 2;
export const KEYBOARD_OPEN_DELTA_PX = 40;
const FULL_KEYBOARD_DELTA_PX = 150;
const MIN_VIEWPORT_HEIGHT_PX = 120;
const WIDTH_CHANGE_EPSILON_PX = 2;
const ROTATION_SWAP_TOLERANCE_PX = 80;
const MAX_CACHED_WIDTHS = 4;
const VIEWPORT_OFFSET_EPSILON_PX = 0.5;
const STUCK_OFFSET_RESET_COOLDOWN_MS = 100;
const MAX_STUCK_OFFSET_RESETS = 4;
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

type Field = EventTarget &
  Partial<
    Pick<HTMLInputElement, "tagName" | "readOnly" | "disabled" | "type" | "isContentEditable">
  >;

export function isEditableTarget(el: Field | null): boolean {
  return Boolean(el?.isContentEditable || (el?.tagName && EDITABLE_TARGET_TAGS.has(el.tagName)));
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if (el.shadowRoot?.activeElement) return isEditableElement(el.shadowRoot.activeElement);
  const field: Field = el;
  const tag = field.tagName?.toUpperCase();
  const textarea = tag === "TEXTAREA";
  if (!textarea && tag !== "INPUT") return Boolean(field.isContentEditable);
  if (field.readOnly || field.disabled) return false;
  return textarea || !NON_TEXT_INPUT_TYPES.has((field.type || "text").toLowerCase());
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
  ease?: string;
  spring?: KeyboardSpring;
}

function isKeyboardSpring(value: unknown): value is KeyboardSpring {
  return (
    isRecord(value) &&
    [value.mass, value.stiffness, value.damping, value.settlingDuration].every(
      (n) => typeof n === "number" && Number.isFinite(n) && n > 0,
    ) &&
    typeof value.settlingDuration === "number" &&
    value.settlingDuration <= 2
  );
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : null;
}

export function readNativeKeyboard(detail: unknown): NativeKeyboard | null {
  if (!isRecord(detail)) return null;
  const { inset, duration, ease, spring } = detail;
  const px = finiteNonNegative(inset);
  if (px === null) return null;
  return {
    inset: px,
    duration: finiteNonNegative(duration) ?? 0,
    ...(isKeyboardSpring(spring) && { spring }),
    ...(typeof ease === "string" && { ease }),
  };
}

function computeNativeKeyboardState(innerHeight: number, inset: number): VisualViewportState {
  return computeVisualViewportState({
    innerHeight,
    vvHeight: innerHeight - inset,
    vvOffsetTop: 0,
    vvScale: 1,
  });
}

function toVisualViewportBounds(vv: VisualViewport | null, state: VisualViewportState): Rect {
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
const [touchKeyboardOpen, setTouchKeyboardOpen] = createRoot(() => createSignal(false));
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

export function getVisualViewportBounds(): Rect {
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
  const vvTarget = document.body;
  const appRoot = document.getElementById("root");
  const vv = window.visualViewport;
  const initialInset = Number.parseFloat(
    vvTarget.style.getPropertyValue("--kb-inset") || root.style.getPropertyValue("--kb-inset"),
  );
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

  const isZoomed = () => Boolean(vv && isPinchZoomed(vv.scale));

  const hasViewportOffset = () =>
    Boolean(
      vv &&
      (vv.offsetTop > VIEWPORT_OFFSET_EPSILON_PX || vv.offsetLeft > VIEWPORT_OFFSET_EPSILON_PX),
    );

  let resettingScroll = false;
  let stuckOffsetResets = 0;
  let lastStuckOffsetResetAt = Number.NEGATIVE_INFINITY;

  const resetNativeOffsetBudget = () => {
    stuckOffsetResets = 0;
    lastStuckOffsetResetAt = Number.NEGATIVE_INFINITY;
  };

  const scrollWindowToOrigin = () => {
    if (resettingScroll) return false;
    resettingScroll = true;
    try {
      window.scrollTo(0, 0);
    } finally {
      resettingScroll = false;
    }
    return true;
  };

  let composing = false;
  const onCompositionStart = () => {
    composing = true;
  };
  const onCompositionEnd = () => {
    composing = false;
  };

  const flight = createKeyboardFlight({
    write: writeAppRoot,
    afterCommit: () => {
      if (
        nativeInset !== null &&
        !isZoomed() &&
        hasViewportOffset() &&
        performance.now() - lastStuckOffsetResetAt >= STUCK_OFFSET_RESET_COOLDOWN_MS
      ) {
        resetNativeOffsetBudget();
        apply();
      }
      notifyViewportResize();
    },
    instant: () => prefersReducedMotion() || Boolean(options.instantKeyboard?.()),
    onInteractiveExpand: (expanded) => {
      if (!appRoot) return;
      if (expanded) appRoot.style.setProperty("--root-height", "100dvh");
      else appRoot.style.removeProperty("--root-height");
    },
    onFlyingChange: (flying, interactive) => {
      if (!appRoot) return;
      if (flying) {
        appRoot.dataset.keyboardFlying = "true";
        const active = interactive && !composing ? document.activeElement : null;
        if (
          typeof HTMLTextAreaElement !== "undefined" &&
          active instanceof HTMLTextAreaElement &&
          active.matches("[data-composer-input]") &&
          !active.readOnly &&
          !active.disabled
        ) {
          const { scrollTop, selectionStart, selectionEnd, selectionDirection } = active;
          active.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
          active.scrollTop = scrollTop;
        }
      } else {
        delete appRoot.dataset.keyboardFlying;
      }
    },
  });

  let prevKeyboardOpen = false;
  let prevHeight: string | null = vvTarget.style.getPropertyValue("--vv-height") || null;
  let prevTop: string | null = vvTarget.style.getPropertyValue("--vv-top") || null;
  let shouldResetScrollOnClose = false;
  let baselineWidth = Math.round(vv?.width ?? window.innerWidth);
  let baselineHeight = Math.max(window.innerHeight, Math.round(vv?.height ?? 0));
  const baselineByWidth = new Map<number, number>();
  let frameRaf = 0;
  let resyncTimer = 0;
  const settleTimers: number[] = [];

  const rememberBaseline = (width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    baselineByWidth.delete(width);
    baselineByWidth.set(width, height);
    if (baselineByWidth.size > MAX_CACHED_WIDTHS) {
      const oldest = baselineByWidth.keys().next().value;
      if (oldest !== undefined) baselineByWidth.delete(oldest);
    }
  };
  rememberBaseline(baselineWidth, baselineHeight);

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
      const cachedHeight = baselineByWidth.get(curWidth);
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
      vv.offsetTop <= VIEWPORT_OFFSET_EPSILON_PX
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
    const zoomed = isZoomed();
    let scrolledToOrigin = false;
    if (!zoomed && window.scrollY !== 0) {
      scrolledToOrigin = scrollWindowToOrigin();
    }

    if (nativeInset !== null) {
      shouldResetScrollOnClose = false;
      if (!hasViewportOffset()) {
        resetNativeOffsetBudget();
      } else if (!zoomed) {
        const now = performance.now();
        if (scrolledToOrigin) {
          stuckOffsetResets += 1;
          lastStuckOffsetResetAt = now;
        } else if (
          stuckOffsetResets < MAX_STUCK_OFFSET_RESETS &&
          now - lastStuckOffsetResetAt >= STUCK_OFFSET_RESET_COOLDOWN_MS &&
          scrollWindowToOrigin()
        ) {
          if (hasViewportOffset()) {
            stuckOffsetResets += 1;
            lastStuckOffsetResetAt = now;
          } else {
            resetNativeOffsetBudget();
          }
        }
      }
    }

    let state = readState();

    if (
      nativeInset === null &&
      shouldResetScrollOnClose &&
      !state.keyboardOpen &&
      !state.heightShrunk &&
      !zoomed
    ) {
      shouldResetScrollOnClose = false;
      if (vv && vv.offsetTop > VIEWPORT_OFFSET_EPSILON_PX) {
        scrollWindowToOrigin();
        state = readState();
      }
    }

    const ownsHeight = nativeInset === null && state.height !== null;
    const nextHeight = ownsHeight ? `${state.height}px` : null;
    const nextTop = ownsHeight ? `${state.offsetTop}px` : null;

    if (nextHeight !== prevHeight) {
      if (nextHeight === null) vvTarget.style.removeProperty("--vv-height");
      else vvTarget.style.setProperty("--vv-height", nextHeight);
      prevHeight = nextHeight;
    }

    if (nextTop !== prevTop) {
      if (nextTop === null) vvTarget.style.removeProperty("--vv-top");
      else vvTarget.style.setProperty("--vv-top", nextTop);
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
    resetNativeOffsetBudget();
    scheduleApply();
    scheduleSettle();
  };

  const onNativeKeyboard = ({ detail }: Event & { detail?: unknown }) => {
    if (isRecord(detail) && typeof detail.liveInset === "number") {
      flight.trackInteractive(detail.liveInset);
      return;
    }
    const next = readNativeKeyboard(detail);
    if (!next || (next.inset === nativeInset && !flight.isInteractive())) return;
    if (nativeInset === null) writeAppRoot(0);
    nativeInset = next.inset;
    resetNativeOffsetBudget();
    clearSettle();
    clearResync();
    apply();
    if (!isZoomed() && hasViewportOffset()) scheduleSettle();
    const easing = readFlightEasing(next.ease ?? root.style.getPropertyValue("--kb-ease"));
    if (next.duration === 0) flight.set(next.inset);
    else flight.to(next.inset, next.duration, easing, next.spring);
  };

  const onFocusOut = () => {
    composing = false;
    onTransitionEvent();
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
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("compositionstart", onCompositionStart);
  document.addEventListener("compositionend", onCompositionEnd);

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
    document.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("compositionstart", onCompositionStart);
    document.removeEventListener("compositionend", onCompositionEnd);
    vvTarget.style.removeProperty("--vv-height");
    vvTarget.style.removeProperty("--vv-top");
    delete root.dataset.keyboardOpen;
    mirrorAppRoot(false);
    appRoot?.style.removeProperty("--root-height");
    delete appRoot?.dataset.keyboardFlying;
    setTouchKeyboardOpen(false);
  };
}
