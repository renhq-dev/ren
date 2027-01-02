import { scheduleAnimationFrame } from "../platform/clock";
import { ownedRef } from "../ownedRef";
import { observeSize } from "./observeSize";
import { createEffect, getOwner, onCleanup, untrack } from "solid-js";
import { onVisualViewportResize } from "../platform/viewport";

type ScrollFadeAxis = "y" | "x";

export interface ScrollFadeMetrics {
  scrollPos: number;
  scrollSize: number;
  clientSize: number;
}

interface ScrollFadeState {
  active: boolean;
  startPx: number;
  endPx: number;
  endFloorPx: number;
}

type FocusLabel = string | (() => string);

interface ScrollFadeOptions {
  axis?: ScrollFadeAxis | undefined;
  size?: number | undefined;
  contentEl?: HTMLElement | null | undefined;
  maskEl?: HTMLElement | null | undefined;
  observeMutations?: boolean | undefined;
  readMetrics?: (() => ScrollFadeMetrics | null) | undefined;
  focusLabel?: FocusLabel | undefined;
  framedFocus?: boolean | undefined;
}

export const SCROLL_FADE_SM = 16;
const SCROLL_FADE_MD = 24;
export const SCROLL_FADE_LG = 32;

const EDGE_EPSILON = 1;
const MAX_VIEWPORT_RATIO = 0.35;
const SHEET_BOTTOM_TOLERANCE_PX = 2;

export function computeScrollFade(
  metrics: ScrollFadeMetrics,
  maxFadePx: number,
  safeBottomPx = 0,
): ScrollFadeState {
  const { scrollPos, scrollSize, clientSize } = metrics;
  if (clientSize <= 0 || maxFadePx <= 0) {
    return { active: false, startPx: 0, endPx: 0, endFloorPx: 0 };
  }
  const maxScroll = Math.max(0, scrollSize - clientSize);
  if (maxScroll <= EDGE_EPSILON) {
    return { active: false, startPx: 0, endPx: 0, endFloorPx: 0 };
  }
  const viewportCap = Math.floor(clientSize * MAX_VIEWPORT_RATIO);
  if (viewportCap <= 0) {
    return { active: false, startPx: 0, endPx: 0, endFloorPx: 0 };
  }
  const startCap = Math.min(maxFadePx, viewportCap);
  const startOffset = Math.max(0, scrollPos);
  const endOffset = Math.max(0, maxScroll - startOffset);
  const startPx = startOffset <= EDGE_EPSILON ? 0 : Math.min(startCap, Math.round(startOffset));

  const safeBottom =
    safeBottomPx > 0 && Number.isFinite(safeBottomPx) ? Math.round(safeBottomPx) : 0;
  const rawFloor = Math.max(0, safeBottom - maxFadePx);
  const rawTotal = maxFadePx + rawFloor;
  const endTotalCap = Math.min(rawTotal, viewportCap);

  let endPx = 0;
  let endFloorPx = 0;
  if (endOffset > EDGE_EPSILON) {
    const totalPx = Math.min(endTotalCap, Math.round(endOffset));
    if (rawFloor > 0) {
      endFloorPx = Math.round((totalPx * rawFloor) / rawTotal);
      endPx = totalPx - endFloorPx;
    } else {
      endPx = totalPx;
    }
  }

  return {
    active: startPx > 0 || endPx > 0 || endFloorPx > 0,
    startPx,
    endPx,
    endFloorPx,
  };
}

function readAxisMetrics(el: HTMLElement, axis: ScrollFadeAxis): ScrollFadeMetrics {
  if (axis === "x") {
    return {
      scrollPos: el.scrollLeft,
      scrollSize: el.scrollWidth,
      clientSize: el.clientWidth,
    };
  }
  return {
    scrollPos: el.scrollTop,
    scrollSize: el.scrollHeight,
    clientSize: el.clientHeight,
  };
}

const EASED_RAMP: readonly [number, number][] = [
  [0, 0],
  [0.2, 0.08],
  [0.42, 0.28],
  [0.66, 0.62],
  [0.85, 0.88],
  [1, 1],
];

function formatStopPx(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}px` : `${rounded.toFixed(1)}px`;
}

function pushMaskStop(stops: string[], alpha: number, offset: string): void {
  const color = alpha === 0 ? "transparent" : alpha === 1 ? "#000" : `rgba(0,0,0,${alpha})`;
  stops.push(`${color} ${offset}`);
}

function buildScrollFadeMask(axis: ScrollFadeAxis, state: ScrollFadeState): string {
  const dir = axis === "x" ? "to right" : "to bottom";
  const stops: string[] = [];

  if (state.startPx > 0) {
    for (const [pos, alpha] of EASED_RAMP) {
      const offset = pos === 0 ? "0" : formatStopPx(state.startPx * pos);
      pushMaskStop(stops, alpha, offset);
    }
  } else {
    stops.push("#000 0");
  }

  if (state.endPx > 0 || state.endFloorPx > 0) {
    const floor = state.endFloorPx;
    const endPairs: [number, number][] = [];
    if (state.endPx > 0) {
      for (let i = EASED_RAMP.length - 1; i >= 0; i--) {
        const stop = EASED_RAMP[i];
        if (stop) endPairs.push([floor + state.endPx * stop[0], stop[1]]);
      }
    } else if (floor > 0) {
      endPairs.push([floor, 1], [floor, 0]);
    }
    if (floor > 0) endPairs.push([0, 0]);
    for (const [dist, alpha] of endPairs) {
      const offset = dist === 0 ? "100%" : `calc(100% - ${formatStopPx(dist)})`;
      pushMaskStop(stops, alpha, offset);
    }
  } else {
    stops.push("#000 100%");
  }

  return `linear-gradient(${dir}, ${stops.join(", ")})`;
}

function resolveSheetBody(el: HTMLElement): HTMLElement | null {
  return typeof el.closest === "function" ? el.closest<HTMLElement>("[data-sheet-body]") : null;
}

function hasFollowingDialogFooter(el: HTMLElement, boundary: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== boundary) {
    let sib = cur.nextElementSibling;
    while (sib) {
      if (sib.hasAttribute("data-dialog-footer")) return true;
      sib = sib.nextElementSibling;
    }
    cur = cur.parentElement;
  }
  return false;
}

function hasScrollableSheetAncestor(
  el: HTMLElement,
  boundary: HTMLElement,
  ownMaskEl?: HTMLElement | null,
): boolean {
  let ancestor = el.parentElement;
  while (ancestor && ancestor !== boundary) {
    if (ancestor !== ownMaskEl && ancestor.hasAttribute("data-scroll-fade")) return true;
    if (typeof getComputedStyle === "function") {
      const overflowY = getComputedStyle(ancestor).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") return true;
    }
    ancestor = ancestor.parentElement;
  }
  return false;
}

export function readSheetSafeBottom(
  el: HTMLElement,
  sheetBody = resolveSheetBody(el),
  ownMaskEl?: HTMLElement | null,
): number {
  if (typeof getComputedStyle !== "function") return 0;
  if (!sheetBody) return 0;
  if (hasFollowingDialogFooter(el, sheetBody)) return 0;
  if (hasScrollableSheetAncestor(el, sheetBody, ownMaskEl)) return 0;
  if (
    typeof sheetBody.getBoundingClientRect === "function" &&
    typeof el.getBoundingClientRect === "function"
  ) {
    const sheetRect = sheetBody.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (
      sheetRect.height > 0 &&
      elRect.height > 0 &&
      sheetRect.bottom - elRect.bottom > SHEET_BOTTOM_TOLERANCE_PX
    ) {
      return 0;
    }
  }
  const raw = getComputedStyle(el).getPropertyValue("--sheet-safe-bottom").trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

function clearScrollFadeStyles(el: HTMLElement): void {
  el.removeAttribute("data-scroll-fade");
  el.style.removeProperty("-webkit-mask-image");
  el.style.removeProperty("mask-image");
}

function applyScrollFadeStyles(
  el: HTMLElement,
  axis: ScrollFadeAxis,
  state: ScrollFadeState,
): void {
  if (!state.active) {
    clearScrollFadeStyles(el);
    return;
  }
  const mask = buildScrollFadeMask(axis, state);
  if (el.getAttribute("data-scroll-fade") !== axis) {
    el.setAttribute("data-scroll-fade", axis);
  }
  el.style.setProperty("-webkit-mask-image", mask);
  el.style.setProperty("mask-image", mask);
}

export interface ScrollFadeHandle {
  update: () => void;
  refresh: () => void;
  stop: () => void;
}

function observeScroll(
  el: HTMLElement,
  options: {
    contentEl?: HTMLElement | null | undefined;
    mutations?: boolean | undefined;
    update: (refresh: boolean) => void;
    clear: () => void;
  },
): ScrollFadeHandle {
  let raf = 0;
  let disposed = false;
  const refresh = () => {
    if (!disposed) options.update(true);
  };
  const schedule = () => {
    if (disposed || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!disposed) options.update(false);
    });
  };

  el.addEventListener("scroll", schedule, { passive: true });
  const stopResize = observeSize([el], refresh, { immediate: false });
  if (options.contentEl && options.contentEl !== el) stopResize.observe(options.contentEl);
  const mo =
    options.mutations && typeof MutationObserver !== "undefined"
      ? new MutationObserver(schedule)
      : null;
  mo?.observe(el, { childList: true, subtree: true, characterData: true });
  schedule();

  const stop = () => {
    disposed = true;
    cancelAnimationFrame(raf);
    el.removeEventListener("scroll", schedule);
    stopResize();
    mo?.disconnect();
    options.clear();
  };

  return { update: schedule, refresh, stop };
}

function clearOverflowFocus(el: HTMLElement): void {
  el.removeAttribute("tabindex");
  el.removeAttribute("role");
  el.removeAttribute("aria-label");
}

function applyOverflowFocus(el: HTMLElement, overflows: boolean, label: string): void {
  if (!overflows) {
    clearOverflowFocus(el);
    return;
  }
  if (el.getAttribute("tabindex") !== "0") el.setAttribute("tabindex", "0");
  if (el.getAttribute("role") !== "region") el.setAttribute("role", "region");
  if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
}

function resolveFocusLabel(label: FocusLabel | undefined): string | undefined {
  return typeof label === "function" ? untrack(label) : label;
}

function createOverflowFocusSync(el: HTMLElement, focusLabel: FocusLabel | undefined) {
  if (!focusLabel) return null;
  let lastOverflows: boolean | null = null;
  let lastLabel: string | undefined;
  return {
    sync(metrics: ScrollFadeMetrics) {
      const overflows =
        metrics.clientSize > 0 && metrics.scrollSize - metrics.clientSize > EDGE_EPSILON;
      const resolved = resolveFocusLabel(focusLabel);
      if (lastOverflows !== overflows || (overflows && lastLabel !== resolved)) {
        lastOverflows = overflows;
        lastLabel = overflows ? resolved : undefined;
        if (resolved) applyOverflowFocus(el, overflows, resolved);
      }
    },
    clear() {
      lastOverflows = null;
      lastLabel = undefined;
      clearOverflowFocus(el);
    },
  };
}

export function attachScrollFade(
  el: HTMLElement,
  options: ScrollFadeOptions = {},
): ScrollFadeHandle {
  const axis: ScrollFadeAxis = options.axis ?? "y";
  const maxFadePx = options.size ?? SCROLL_FADE_MD;
  const maskTarget = options.maskEl ?? el;
  const { readMetrics, focusLabel, framedFocus = false } = options;
  const overflowFocus = createOverflowFocusSync(el, focusLabel);
  let last: ScrollFadeState | null = null;
  let framedFocusRing: boolean | null = framedFocus ? true : null;

  const suspendsMaskOnFocus = (): boolean => {
    if (framedFocusRing === true) return false;
    try {
      if (!el.matches(":focus-visible")) return false;
    } catch {
      return false;
    }
    if (framedFocusRing === null) {
      if (typeof getComputedStyle !== "function") return true;
      const isFramed = getComputedStyle(el).getPropertyValue("--focus-ring-frame").trim() === "1";
      if (el.isConnected) framedFocusRing = isFramed;
      return !isFramed;
    }
    return true;
  };

  let maskSuspended = suspendsMaskOnFocus();
  let detachSafeBottomWatch: (() => void) | null = null;

  let safeBottomPx: number | undefined;
  const ensureSafeBottomWatch = (sheetBody: HTMLElement | null) => {
    if (detachSafeBottomWatch || !sheetBody || axis !== "y") return;
    const onViewport = () => {
      safeBottomPx = undefined;
      handle.update();
    };
    const stopVv = onVisualViewportResize(onViewport);
    const hasWindow = typeof window !== "undefined";
    if (hasWindow) window.addEventListener("resize", onViewport);
    const root = typeof document !== "undefined" ? document.documentElement : null;
    const rootMo =
      root && typeof MutationObserver !== "undefined" ? new MutationObserver(onViewport) : null;
    if (root && rootMo) {
      rootMo.observe(root, { attributes: true, attributeFilter: ["data-keyboard-open"] });
    }
    detachSafeBottomWatch = () => {
      stopVv();
      if (hasWindow) window.removeEventListener("resize", onViewport);
      rootMo?.disconnect();
      detachSafeBottomWatch = null;
    };
  };

  const applyMask = () => {
    if (!last || !last.active || maskSuspended) {
      clearScrollFadeStyles(maskTarget);
      return;
    }
    applyScrollFadeStyles(maskTarget, axis, last);
  };

  const syncFocusMask = () => {
    const nextSuspended = suspendsMaskOnFocus();
    if (nextSuspended === maskSuspended) return false;
    maskSuspended = nextSuspended;
    applyMask();
    return true;
  };

  const onFocusChange = () => {
    syncFocusMask();
  };
  const onKeyDown = () => {
    if (!syncFocusMask() && !maskSuspended) handle.update();
  };

  const handle = observeScroll(el, {
    contentEl: options.contentEl,
    mutations: options.observeMutations ?? !options.contentEl,
    update: (refresh) => {
      const metrics = readMetrics?.() ?? readAxisMetrics(el, axis);
      overflowFocus?.sync(metrics);
      const nextSuspended = suspendsMaskOnFocus();
      const suspendedChanged = nextSuspended !== maskSuspended;
      maskSuspended = nextSuspended;
      if (refresh || safeBottomPx === undefined) {
        const sheetBody = axis === "y" ? resolveSheetBody(el) : null;
        ensureSafeBottomWatch(sheetBody);
        safeBottomPx = sheetBody ? readSheetSafeBottom(el, sheetBody, maskTarget) : 0;
      }
      const next = computeScrollFade(metrics, maxFadePx, safeBottomPx);
      if (
        !suspendedChanged &&
        last &&
        last.active === next.active &&
        last.startPx === next.startPx &&
        last.endPx === next.endPx &&
        last.endFloorPx === next.endFloorPx
      ) {
        return;
      }
      last = next;
      applyMask();
    },
    clear: () => {
      detachSafeBottomWatch?.();
      if (!framedFocus) {
        el.removeEventListener("focus", onFocusChange);
        el.removeEventListener("blur", onFocusChange);
        el.removeEventListener("keydown", onKeyDown);
        el.removeEventListener("pointerdown", onFocusChange);
      }
      clearScrollFadeStyles(maskTarget);
      overflowFocus?.clear();
    },
  });

  if (!framedFocus) {
    el.addEventListener("focus", onFocusChange);
    el.addEventListener("blur", onFocusChange);
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("pointerdown", onFocusChange);
  }

  return handle;
}

export function attachTextareaFade(el: HTMLTextAreaElement) {
  return attachScrollFade(el, { size: SCROLL_FADE_SM, observeMutations: false, framedFocus: true });
}

export function createTextareaFade(text?: () => string) {
  let fade: ScrollFadeHandle | undefined;
  const ref = ownedRef<HTMLTextAreaElement>((el) => {
    const current = attachTextareaFade(el);
    fade = current;
    return () => {
      current.stop();
      fade = undefined;
    };
  });
  const update = () => fade?.update();
  if (text) createEffect(text, () => scheduleAnimationFrame(update), { defer: true });
  return { ref, update };
}

export function scrollFadeRef(
  options: ScrollFadeOptions = {},
  onHandle?: (handle: ScrollFadeHandle | null) => void,
): (el: HTMLElement) => void {
  let handle: ScrollFadeHandle | null = null;
  const dispose = () => {
    handle?.stop();
    handle = null;
    onHandle?.(null);
  };
  if (getOwner()) {
    onCleanup(dispose);
    if (typeof options.focusLabel === "function") {
      createEffect(options.focusLabel, () => handle?.refresh(), { defer: true });
    }
  }
  return (el) => {
    handle?.stop();
    handle = attachScrollFade(el, options);
    onHandle?.(handle);
  };
}

interface EdgeFadeState {
  start: boolean;
  end: boolean;
}

type EdgeFadeSuppress = Partial<EdgeFadeState>;

interface EdgeFadeOptions {
  frameEl: HTMLElement;
  contentEl?: HTMLElement | null;
  suppressStart?: (() => boolean) | undefined;
  suppressEnd?: (() => boolean) | undefined;
  focusLabel?: FocusLabel | undefined;
}

export function computeEdgeFade(
  metrics: ScrollFadeMetrics,
  suppress: EdgeFadeSuppress = {},
): EdgeFadeState {
  const { scrollPos, scrollSize, clientSize } = metrics;
  const maxScroll = clientSize > 0 ? Math.max(0, scrollSize - clientSize) : 0;
  if (maxScroll <= EDGE_EPSILON) return { start: false, end: false };
  const startOffset = Math.max(0, scrollPos);
  return {
    start: !suppress.start && startOffset > EDGE_EPSILON,
    end: !suppress.end && maxScroll - startOffset > EDGE_EPSILON,
  };
}

function toggleFadeAttr(el: HTMLElement, name: string, on: boolean): void {
  if (on === el.hasAttribute(name)) return;
  if (on) el.setAttribute(name, "");
  else el.removeAttribute(name);
}

export function attachEdgeFade(scrollEl: HTMLElement, options: EdgeFadeOptions): ScrollFadeHandle {
  const { frameEl, contentEl, suppressStart, suppressEnd, focusLabel } = options;
  const overflowFocus = createOverflowFocusSync(scrollEl, focusLabel);
  const handle = observeScroll(scrollEl, {
    contentEl,
    update: () => {
      const metrics = readAxisMetrics(scrollEl, "y");
      overflowFocus?.sync(metrics);
      const next = computeEdgeFade(metrics, {
        start: suppressStart ? untrack(suppressStart) : false,
        end: suppressEnd ? untrack(suppressEnd) : false,
      });
      toggleFadeAttr(frameEl, "data-fade-start", next.start);
      toggleFadeAttr(frameEl, "data-fade-end", next.end);
    },
    clear: () => {
      frameEl.removeAttribute("data-fade-start");
      frameEl.removeAttribute("data-fade-end");
      overflowFocus?.clear();
    },
  });
  return handle;
}

export function edgeFadeRef(
  options: Omit<EdgeFadeOptions, "frameEl" | "contentEl"> & {
    frameEl: () => HTMLElement | null | undefined;
    contentEl?: (() => HTMLElement | null | undefined) | undefined;
  },
  onHandle?: (handle: ScrollFadeHandle | null) => void,
): (el: HTMLElement) => void {
  let handle: ScrollFadeHandle | null = null;
  const dispose = () => {
    handle?.stop();
    handle = null;
    onHandle?.(null);
  };
  if (getOwner()) {
    onCleanup(dispose);
    if (options.suppressStart || options.suppressEnd || typeof options.focusLabel === "function") {
      createEffect(
        () => [
          options.suppressStart?.(),
          options.suppressEnd?.(),
          typeof options.focusLabel === "function" ? options.focusLabel() : options.focusLabel,
        ],
        () => handle?.refresh(),
        { defer: true },
      );
    }
  }
  return (el) => {
    handle?.stop();
    const frameEl = options.frameEl();
    if (!frameEl) {
      handle = null;
      onHandle?.(null);
      return;
    }
    handle = attachEdgeFade(el, {
      frameEl,
      contentEl: options.contentEl?.() ?? null,
      suppressStart: options.suppressStart,
      suppressEnd: options.suppressEnd,
      focusLabel: options.focusLabel,
    });
    onHandle?.(handle);
  };
}

export function bindScrollFadeRefresh(
  source: () => unknown,
  getHandle: () => ScrollFadeHandle | null,
): void {
  let queued = false;
  let active = true;
  if (getOwner()) {
    onCleanup(() => {
      active = false;
    });
  }
  createEffect(
    source,
    () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (active) getHandle()?.refresh();
      });
    },
    { defer: true },
  );
}

export function overflowTabStopRef(content: () => unknown) {
  let element: HTMLElement | undefined;
  createEffect(content, () => {
    if (!element) return;
    if (element.scrollHeight > element.clientHeight + 1) element.tabIndex = 0;
    else element.removeAttribute("tabindex");
  });
  return (el: HTMLElement) => {
    element = el;
  };
}
