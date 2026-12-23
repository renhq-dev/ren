import { createEffect, getOwner, onCleanup } from "solid-js";

export const WHEEL_LINE_PX = 40;

const DELTA_PIXEL = 0;
const DELTA_LINE = 1;
const DELTA_PAGE = 2;

const OVERLAY_SELECTOR =
  '[role="dialog"], [role="menu"], [role="listbox"], [data-dialog-host], [data-popover]';

type WheelDeltaInput = Pick<
  WheelEvent,
  "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "defaultPrevented"
>;

interface ForwardWheelTarget {
  scrollEl: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;
  onWheel: (deltaY: number) => void;
}

export function normalizeWheelDeltaY(e: WheelDeltaInput, pageHeight: number): number | null {
  if (e.defaultPrevented || e.ctrlKey || !Number.isFinite(e.deltaY) || e.deltaY === 0) return null;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return null;
  if (e.deltaMode === DELTA_PIXEL) return e.deltaY;
  if (e.deltaMode === DELTA_LINE) return e.deltaY * WHEEL_LINE_PX;
  if (e.deltaMode === DELTA_PAGE) return pageHeight > 0 ? e.deltaY * pageHeight : null;
  return null;
}

function asElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof (target as Element).matches === "function") return target as Element;
  const parent = (target as Node).parentElement ?? (target as Node).parentNode;
  return parent && typeof (parent as Element).matches === "function" ? (parent as Element) : null;
}

function parentOf(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const parent = el.parentNode;
  return parent && typeof (parent as Element).matches === "function" ? (parent as Element) : null;
}

function scrollsVertically(el: Element): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (typeof getComputedStyle !== "function") return false;
  const overflowY = getComputedStyle(el).overflowY;
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

export function isWheelTargetBlocked(
  target: EventTarget | null,
  boundary: Element | null,
): boolean {
  let el = asElement(target);
  while (el) {
    if (el.matches(OVERLAY_SELECTOR) || scrollsVertically(el)) return true;
    if (el === boundary) break;
    el = parentOf(el);
  }
  return false;
}

export function forwardWheelToScroller(
  e: Pick<
    WheelEvent,
    | "deltaX"
    | "deltaY"
    | "deltaMode"
    | "ctrlKey"
    | "defaultPrevented"
    | "target"
    | "currentTarget"
    | "preventDefault"
  >,
  target: ForwardWheelTarget,
): boolean {
  const { scrollEl } = target;
  if (scrollEl.clientHeight <= 0 || scrollEl.scrollHeight <= scrollEl.clientHeight) return false;
  const dy = normalizeWheelDeltaY(e, scrollEl.clientHeight);
  if (dy === null) return false;
  if (isWheelTargetBlocked(e.target, asElement(e.currentTarget))) return false;
  e.preventDefault();
  target.onWheel(dy);
  scrollEl.scrollTop += dy;
  return true;
}

export function bindWheelPassthrough(
  host: Pick<HTMLElement, "addEventListener" | "removeEventListener">,
  getForward: () => ((e: WheelEvent) => void) | null | undefined,
): () => void {
  let attached: ((e: WheelEvent) => void) | null = null;
  const detach = () => {
    if (!attached) return;
    host.removeEventListener("wheel", attached);
    attached = null;
  };
  const sync = () => {
    const next = getForward() ?? null;
    if (next === attached) return;
    detach();
    if (!next) return;
    host.addEventListener("wheel", next, { passive: false });
    attached = next;
  };
  if (getOwner()) {
    createEffect(sync);
    onCleanup(detach);
    return detach;
  }
  const onWheel = (e: WheelEvent) => {
    getForward()?.(e);
  };
  host.addEventListener("wheel", onWheel, { passive: false });
  attached = onWheel;
  return detach;
}
