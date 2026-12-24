import { normalizeWheelDeltaY } from "../platform/wheelPassthrough";

export const WHEEL_LOCK_DECAY_MS = 180;

const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"], [data-popover]';

interface WheelOwnerLockOptions {
  decayMs?: number;
  now?: () => number;
  onOuterWheel?: (deltaY: number) => void;
}

function asElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof (target as Element).matches === "function") return target as Element;
  const parent = (target as Node).parentElement;
  return parent && typeof parent.matches === "function" ? parent : null;
}

function isScrollableVertically(el: Element): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (typeof getComputedStyle !== "function") return false;
  const overflowY = getComputedStyle(el).overflowY;
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

function findScrollOwner(target: EventTarget | null, outerEl: HTMLElement): HTMLElement | null {
  let el = asElement(target);
  while (el && el !== outerEl) {
    if (el.matches(OVERLAY_SELECTOR)) return null;
    if (el instanceof HTMLElement && isScrollableVertically(el)) return el;
    el = el.parentElement;
  }
  return outerEl;
}

export function bindWheelOwnerLock(
  outerEl: HTMLElement,
  options: WheelOwnerLockOptions = {},
): () => void {
  const decayMs = options.decayMs ?? WHEEL_LOCK_DECAY_MS;
  const now = options.now ?? (() => performance.now());
  let owner: HTMLElement | null = null;
  let lastWheelMs = -Infinity;

  const onWheel = (e: WheelEvent) => {
    const dy = normalizeWheelDeltaY(e, outerEl.clientHeight);
    if (dy === null) return;
    const hit = findScrollOwner(e.target, outerEl);
    if (!hit) {
      owner = null;
      return;
    }
    const ts = now();
    if (!owner || !owner.isConnected || ts - lastWheelMs > decayMs) {
      owner = hit;
    }
    lastWheelMs = ts;
    if (owner === outerEl && hit !== outerEl) {
      const maxTop = Math.max(0, outerEl.scrollHeight - outerEl.clientHeight);
      if (maxTop <= 0) return;
      e.preventDefault();
      options.onOuterWheel?.(dy);
      outerEl.scrollTop = Math.max(0, Math.min(maxTop, outerEl.scrollTop + dy));
    }
  };

  outerEl.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => {
    outerEl.removeEventListener("wheel", onWheel, { capture: true });
    owner = null;
  };
}
