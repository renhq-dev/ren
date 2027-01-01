import { clampUnit } from "../math";
import { projectMomentum } from "./spring";

export const DRAG_HYSTERESIS_PX = 10;
export const FLICK_MIN_PX = 14;
export const SCROLL_TOP_COOLDOWN_MS = 100;

const REVERSE_CANCEL_VELOCITY_PX_SEC = 350;
const DISMISS_RATIO = 0.4;
const RUBBERBAND_CONSTANT = 0.55;
const GHOST_CLICK_MS = 100;

export function rubberband(overshoot: number, dimension: number): number {
  if (!Number.isFinite(dimension) || dimension <= 0 || Number.isNaN(overshoot) || overshoot === 0) {
    return 0;
  }
  const abs = Math.abs(overshoot);
  if (!Number.isFinite(abs)) return Math.sign(overshoot) * dimension;
  return (Math.sign(overshoot) * dimension) / (1 + dimension / (RUBBERBAND_CONSTANT * abs));
}

export function invertRubberband(displayed: number, dimension: number): number {
  if (
    !Number.isFinite(dimension) ||
    dimension <= 0 ||
    !Number.isFinite(displayed) ||
    displayed === 0
  ) {
    return 0;
  }
  const absY = Math.min(Math.abs(displayed), dimension * 0.99);
  const raw = (absY * dimension) / (RUBBERBAND_CONSTANT * (dimension - absY));
  return Number.isFinite(raw) ? Math.sign(displayed) * raw : 0;
}

export function rubberbandSlope(overshoot: number, dimension: number): number {
  if (!Number.isFinite(dimension) || dimension <= 0 || Number.isNaN(overshoot)) return 0;
  const abs = Math.abs(overshoot);
  if (!Number.isFinite(abs)) return 0;
  const ratio = 1 + (RUBBERBAND_CONSTANT * abs) / dimension;
  const out = RUBBERBAND_CONSTANT / (ratio * ratio);
  return Number.isFinite(out) ? out : 0;
}

function dismissThreshold(dimension: number, ratio = DISMISS_RATIO): number {
  return Math.max(48, dimension * ratio);
}

export function releaseCompletes(
  distance: number,
  dimension: number,
  velocityPxPerSec: number,
  ratio = DISMISS_RATIO,
): boolean {
  const threshold = dismissThreshold(dimension, ratio);
  if (distance >= threshold) return velocityPxPerSec >= -REVERSE_CANCEL_VELOCITY_PX_SEC;
  return distance > FLICK_MIN_PX && projectMomentum(distance, velocityPxPerSec) >= threshold;
}

export function classifyAxisDrag(
  along: number,
  across: number,
  lockRatio: number,
): "pending" | "commit" | "abort" {
  if (Math.hypot(along, across) < DRAG_HYSTERESIS_PX) return "pending";
  if (along <= Math.abs(across)) return "abort";
  if (along < DRAG_HYSTERESIS_PX) return "pending";
  return along >= Math.abs(across) * lockRatio ? "commit" : "abort";
}

export function parseTranslate(transform: string): { x: number; y: number } {
  const match = transform.match(/^matrix(3d)?\((.+)\)$/);
  if (!match?.[2]) return { x: 0, y: 0 };
  const values = match[2].split(",").map(Number);
  return match[1]
    ? { x: values[12] ?? 0, y: values[13] ?? 0 }
    : { x: values[4] ?? 0, y: values[5] ?? 0 };
}

export function visibleExtent(full: number, skirt: number, fallback: number): number {
  return full > 0 ? Math.max(1, full - Math.max(0, skirt)) : fallback;
}

export function readPx(value: string): number {
  return Number.parseFloat(value) || 0;
}

export function readLiveTranslate(el: HTMLElement): { x: number; y: number } {
  return parseTranslate(window.getComputedStyle(el).transform);
}

export function translateAlong(axis: "x" | "y", offset: number): string {
  const px = `${offset.toFixed(1)}px`;
  return axis === "x" ? `translate3d(${px}, 0, 0)` : `translate3d(0, ${px}, 0)`;
}

export function readLiveOpacity(el: HTMLElement): number {
  const inline = Number.parseFloat(el.style.opacity);
  if (Number.isFinite(inline)) return clampUnit(inline);
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const computed = Number.parseFloat(window.getComputedStyle(el).opacity);
    if (Number.isFinite(computed)) return clampUnit(computed);
  }
  return el.dataset.state === "open" ? 1 : 0;
}

export interface ScrollerTopState {
  scrollTop: number;
  scrollLeft: number;
  reachedTopAt: number;
}

export function scrollerOwnsDrag(
  target: Element,
  boundary: HTMLElement,
  axis: "x" | "y",
  delta: number,
  startTimeMs: number,
  scrollerState: WeakMap<HTMLElement, ScrollerTopState>,
): boolean {
  for (let cur: Element | null = target; cur && cur !== boundary; cur = cur.parentElement) {
    if (!(cur instanceof HTMLElement)) continue;
    const [position, visible, total] =
      axis === "x"
        ? [cur.scrollLeft, cur.clientWidth, cur.scrollWidth]
        : [cur.scrollTop, cur.clientHeight, cur.scrollHeight];
    if (total <= visible + 1) continue;
    const style = window.getComputedStyle(cur);
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (!["auto", "scroll", "overlay"].includes(overflow)) continue;
    if (axis === "y" && delta > 0) {
      if (position > 1) return true;
      const state = scrollerState.get(cur);
      if (state && startTimeMs - state.reachedTopAt < SCROLL_TOP_COOLDOWN_MS) return true;
      continue;
    }
    if (delta > 0 ? position > 1 : position + visible < total - 1) return true;
  }
  return false;
}

export function hasActiveSelection(): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.toString().length > 0;
}

export function suppressGhostClick(target: EventTarget): () => void {
  const listeners = new AbortController();
  const stop = () => {
    clearTimeout(timer);
    listeners.abort();
  };
  const timer = setTimeout(stop, GHOST_CLICK_MS);
  const options = { capture: true, signal: listeners.signal };
  target.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    },
    options,
  );
  window.addEventListener("pointerdown", stop, options);
  return stop;
}

export function isPointInside(el: HTMLElement, x: number, y: number): boolean {
  const rect = el.getBoundingClientRect();
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

const GESTURE_IGNORE_SELECTOR = "[data-gesture-ignore]";

export function isGestureIgnored(
  target: (EventTarget & Partial<Pick<Element, "closest">>) | null,
): boolean {
  return typeof target?.closest === "function" && target.closest(GESTURE_IGNORE_SELECTOR) !== null;
}

export function isGestureLocked(el: HTMLElement): boolean {
  return el.dataset.gestureLock === "true";
}
