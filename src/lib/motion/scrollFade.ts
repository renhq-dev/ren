import { createEffect, getOwner, on, onCleanup } from "solid-js";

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
}

type FocusLabel = string | (() => string);

interface ScrollFadeOptions {
  axis?: ScrollFadeAxis | undefined;
  size?: number | undefined;
  contentEl?: HTMLElement | null | undefined;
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

export function computeScrollFade(metrics: ScrollFadeMetrics, maxFadePx: number): ScrollFadeState {
  const { scrollPos, scrollSize, clientSize } = metrics;
  if (clientSize <= 0 || maxFadePx <= 0) {
    return { active: false, startPx: 0, endPx: 0 };
  }
  const maxScroll = Math.max(0, scrollSize - clientSize);
  if (maxScroll <= EDGE_EPSILON) {
    return { active: false, startPx: 0, endPx: 0 };
  }
  const cappedMax = Math.min(maxFadePx, Math.floor(clientSize * MAX_VIEWPORT_RATIO));
  if (cappedMax <= 0) {
    return { active: false, startPx: 0, endPx: 0 };
  }
  const startOffset = Math.max(0, scrollPos);
  const endOffset = Math.max(0, maxScroll - startOffset);
  const startPx = startOffset <= EDGE_EPSILON ? 0 : Math.min(cappedMax, Math.round(startOffset));
  const endPx = endOffset <= EDGE_EPSILON ? 0 : Math.min(cappedMax, Math.round(endOffset));
  return {
    active: startPx > 0 || endPx > 0,
    startPx,
    endPx,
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

function buildScrollFadeMask(axis: ScrollFadeAxis, state: ScrollFadeState): string {
  const dir = axis === "x" ? "to right" : "to bottom";
  const stops: string[] = [];

  if (state.startPx > 0) {
    for (const [pos, alpha] of EASED_RAMP) {
      const color = alpha === 0 ? "transparent" : alpha === 1 ? "#000" : `rgba(0,0,0,${alpha})`;
      const offset = pos === 0 ? "0" : formatStopPx(state.startPx * pos);
      stops.push(`${color} ${offset}`);
    }
  } else {
    stops.push("#000 0");
  }

  if (state.endPx > 0) {
    for (let i = EASED_RAMP.length - 1; i >= 0; i--) {
      const stop = EASED_RAMP[i];
      if (!stop) continue;
      const [pos, alpha] = stop;
      const color = alpha === 0 ? "transparent" : alpha === 1 ? "#000" : `rgba(0,0,0,${alpha})`;
      const offset = pos === 0 ? "100%" : `calc(100% - ${formatStopPx(state.endPx * pos)})`;
      stops.push(`${color} ${offset}`);
    }
  } else {
    stops.push("#000 100%");
  }

  return `linear-gradient(${dir}, ${stops.join(", ")})`;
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
    update: () => void;
    clear: () => void;
  },
): ScrollFadeHandle {
  let raf = 0;
  let disposed = false;
  const update = () => {
    if (!disposed) options.update();
  };
  const schedule = () => {
    if (disposed || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      update();
    });
  };

  el.addEventListener("scroll", schedule, { passive: true });
  const ro = new ResizeObserver(update);
  ro.observe(el);
  if (options.contentEl && options.contentEl !== el) ro.observe(options.contentEl);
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
    ro.disconnect();
    mo?.disconnect();
    options.clear();
  };
  if (getOwner()) onCleanup(stop);

  return { update: schedule, refresh: update, stop };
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

function suspendsMaskOnFocus(el: HTMLElement): boolean {
  try {
    if (!el.matches(":focus-visible")) return false;
  } catch {
    return false;
  }
  if (typeof getComputedStyle !== "function") return true;
  return getComputedStyle(el).getPropertyValue("--focus-ring-frame").trim() !== "1";
}

function resolveFocusLabel(label: FocusLabel | undefined): string | undefined {
  return typeof label === "function" ? label() : label;
}

export function attachScrollFade(
  el: HTMLElement,
  options: ScrollFadeOptions = {},
): ScrollFadeHandle {
  const axis: ScrollFadeAxis = options.axis ?? "y";
  const maxFadePx = options.size ?? SCROLL_FADE_MD;
  const { readMetrics, focusLabel, framedFocus = false } = options;
  let last: ScrollFadeState | null = null;
  let lastOverflows: boolean | null = null;
  let lastFocusLabel: string | undefined;
  let maskSuspended = framedFocus ? false : suspendsMaskOnFocus(el);

  const applyMask = () => {
    if (!last || !last.active || maskSuspended) {
      clearScrollFadeStyles(el);
      return;
    }
    applyScrollFadeStyles(el, axis, last);
  };

  const syncFocusMask = () => {
    const nextSuspended = suspendsMaskOnFocus(el);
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
    mutations: options.observeMutations ?? true,
    update: () => {
      const metrics = readMetrics?.() ?? readAxisMetrics(el, axis);
      if (focusLabel) {
        const overflows =
          metrics.clientSize > 0 && metrics.scrollSize - metrics.clientSize > EDGE_EPSILON;
        const resolved = resolveFocusLabel(focusLabel);
        if (lastOverflows !== overflows || (overflows && lastFocusLabel !== resolved)) {
          lastOverflows = overflows;
          lastFocusLabel = overflows ? resolved : undefined;
          if (resolved) applyOverflowFocus(el, overflows, resolved);
        }
      }
      const nextSuspended = framedFocus ? false : suspendsMaskOnFocus(el);
      const suspendedChanged = nextSuspended !== maskSuspended;
      maskSuspended = nextSuspended;
      const next = computeScrollFade(metrics, maxFadePx);
      if (
        !suspendedChanged &&
        last &&
        last.active === next.active &&
        last.startPx === next.startPx &&
        last.endPx === next.endPx
      ) {
        return;
      }
      last = next;
      applyMask();
    },
    clear: () => {
      if (!framedFocus) {
        el.removeEventListener("focus", onFocusChange);
        el.removeEventListener("blur", onFocusChange);
        el.removeEventListener("keydown", onKeyDown);
        el.removeEventListener("pointerdown", onFocusChange);
      }
      clearScrollFadeStyles(el);
      if (focusLabel) {
        lastOverflows = null;
        lastFocusLabel = undefined;
        clearOverflowFocus(el);
      }
    },
  });

  if (getOwner() && typeof focusLabel === "function") {
    createEffect(on(focusLabel, () => handle.refresh(), { defer: true }));
  }

  if (!framedFocus) {
    el.addEventListener("focus", onFocusChange);
    el.addEventListener("blur", onFocusChange);
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("pointerdown", onFocusChange);
  }

  return handle;
}

interface EdgeFadeState {
  start: boolean;
  end: boolean;
}

interface EdgeFadeSuppress {
  start?: boolean;
  end?: boolean;
}

interface EdgeFadeOptions {
  frameEl: HTMLElement;
  contentEl?: HTMLElement | null;
  suppressStart?: () => boolean;
  suppressEnd?: () => boolean;
  focusLabel?: FocusLabel;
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
  let lastOverflows: boolean | null = null;
  let lastFocusLabel: string | undefined;
  const handle = observeScroll(scrollEl, {
    contentEl,
    update: () => {
      const metrics = readAxisMetrics(scrollEl, "y");
      if (focusLabel) {
        const overflows =
          metrics.clientSize > 0 && metrics.scrollSize - metrics.clientSize > EDGE_EPSILON;
        const resolved = resolveFocusLabel(focusLabel);
        if (lastOverflows !== overflows || (overflows && lastFocusLabel !== resolved)) {
          lastOverflows = overflows;
          lastFocusLabel = overflows ? resolved : undefined;
          if (resolved) applyOverflowFocus(scrollEl, overflows, resolved);
        }
      }
      const next = computeEdgeFade(metrics, {
        start: suppressStart?.() ?? false,
        end: suppressEnd?.() ?? false,
      });
      toggleFadeAttr(frameEl, "data-fade-start", next.start);
      toggleFadeAttr(frameEl, "data-fade-end", next.end);
    },
    clear: () => {
      frameEl.removeAttribute("data-fade-start");
      frameEl.removeAttribute("data-fade-end");
      if (focusLabel) {
        lastOverflows = null;
        lastFocusLabel = undefined;
        clearOverflowFocus(scrollEl);
      }
    },
  });
  if (getOwner() && (suppressStart || suppressEnd || typeof focusLabel === "function")) {
    createEffect(
      on(
        () => [suppressStart?.(), suppressEnd?.(), resolveFocusLabel(focusLabel)],
        () => handle.refresh(),
        { defer: true },
      ),
    );
  }
  return handle;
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
    on(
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
    ),
  );
}
