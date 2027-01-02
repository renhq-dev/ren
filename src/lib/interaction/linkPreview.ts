import {
  formatHomePath,
  THREAD_LINK_CLASS,
  type FileLink,
  type ThreadLinkGlyph,
  type ThreadLinkInfo,
} from "../links";
import { clamp } from "../math";

const LINK_PREVIEW_SELECTOR = "a[href], button[data-file-path], button[data-thread-id]";
const LINK_PREVIEW_SCOPE = `[data-selectable='true'], .${THREAD_LINK_CLASS}`;

export function findLinkPreviewTarget(
  target: EventTarget | null,
  root?: HTMLElement,
): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const link = target.closest<HTMLElement>(LINK_PREVIEW_SELECTOR);
  if (!link || link.closest("[inert]")) return null;
  if (root && !root.contains(link)) return null;
  return link.closest(LINK_PREVIEW_SCOPE) ? link : null;
}

export function isLinkPreviewTrigger(node: EventTarget | null): boolean {
  const link = findLinkPreviewTarget(node);
  return Boolean(link && !link.hasAttribute("data-tooltip"));
}

export interface LinkPreviewText {
  kind: "external" | "file" | "folder" | "thread";
  head: string;
  tail: string;
  glyph?: ThreadLinkGlyph | null;
  hostId?: string | null;
  hostLabel?: string | null;
}

export function describeThreadPreview(info: ThreadLinkInfo): LinkPreviewText {
  return {
    kind: "thread",
    head: info.title,
    tail: info.detail,
    glyph: info.glyph,
    ...(info.hostLabel ? { hostId: info.hostId ?? null, hostLabel: info.hostLabel } : {}),
  };
}

type PreviewAnchor = Pick<ClipBox, "left" | "top" | "bottom">;

interface PreviewPlacement {
  left: number;
  top: number;
  side: "above" | "below";
  originX: number;
}

const PREVIEW_INSET = 12;
const PREVIEW_GAP = 6;

function decodeForDisplay(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

export function describeExternalLink(href: string): LinkPreviewText | null {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname === "/" ? "" : url.pathname;
  return {
    kind: "external",
    head: url.protocol === "http:" ? `http://${url.host}` : url.host,
    tail: decodeForDisplay(`${path}${url.search}${url.hash}`),
  };
}

export function describeFileLink(link: FileLink, folder = false): LinkPreviewText {
  const path = formatHomePath(link.path);
  const cut = path.lastIndexOf("/", path.length - 2);
  const range = link.line ? `#L${link.line}${link.endLine ? `-L${link.endLine}` : ""}` : "";
  return {
    kind: folder ? "folder" : "file",
    head: cut > 0 ? path.slice(0, cut) : "",
    tail: `${cut >= 0 ? path.slice(cut) : path}${range}`,
  };
}

export interface ClipBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PointerPoint {
  x: number;
  y: number;
}

export function isPointInBox(point: PointerPoint, box: ClipBox, margin = 0): boolean {
  if (box.right <= box.left || box.bottom <= box.top) return false;
  return (
    point.x >= box.left - margin &&
    point.x <= box.right + margin &&
    point.y >= box.top - margin &&
    point.y <= box.bottom + margin
  );
}

export function isPointInHoverBridge(
  point: PointerPoint,
  anchor: ClipBox,
  bubble: ClipBox,
): boolean {
  if (bubble.right <= bubble.left || bubble.bottom <= bubble.top) return false;
  if (isPointInBox(point, bubble, 1)) return true;
  if (anchor.right <= anchor.left || anchor.bottom <= anchor.top) return false;
  if (bubble.bottom <= anchor.top && point.y >= bubble.bottom && point.y <= anchor.top) {
    const span = anchor.top - bubble.bottom;
    const t = span > 0 ? (point.y - bubble.bottom) / span : 0;
    const minX = bubble.left + (anchor.left - bubble.left) * t;
    const maxX = bubble.right + (anchor.right - bubble.right) * t;
    return point.x >= minX - 1 && point.x <= maxX + 1;
  }
  if (bubble.top >= anchor.bottom && point.y >= anchor.bottom && point.y <= bubble.top) {
    const span = bubble.top - anchor.bottom;
    const t = span > 0 ? (point.y - anchor.bottom) / span : 0;
    const minX = anchor.left + (bubble.left - anchor.left) * t;
    const maxX = anchor.right + (bubble.right - anchor.right) * t;
    return point.x >= minX - 1 && point.x <= maxX + 1;
  }
  return false;
}

export function isVisibleWithin(rect: ClipBox, clips: readonly ClipBox[]): boolean {
  if (rect.right <= rect.left || rect.bottom <= rect.top) return false;
  return clips.every(
    (clip) =>
      rect.right > clip.left &&
      rect.left < clip.right &&
      rect.bottom > clip.top &&
      rect.top < clip.bottom,
  );
}

export function placeLinkPreview(
  anchor: PreviewAnchor,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  inset = PREVIEW_INSET,
  gap = PREVIEW_GAP,
): PreviewPlacement {
  const left = Math.round(
    clamp(anchor.left, inset, Math.max(inset, viewport.width - size.width - inset)),
  );
  const above = anchor.top - gap - size.height;
  const below = anchor.bottom + gap;
  const fitsAbove = above >= inset;
  const fitsBelow = below + size.height <= viewport.height - inset;
  const side = fitsAbove || !fitsBelow ? "above" : "below";
  return {
    left,
    top: Math.round(side === "above" ? Math.max(inset, above) : below),
    side,
    originX: Math.round(clamp(anchor.left - left + 8, 0, size.width)),
  };
}

export const PREVIEW_HOVER_DELAY_MS = 140;
export const PREVIEW_LEAVE_DELAY_MS = 120;
export const SHARED_WARM_MS = 300;
export const PREVIEW_FOCUS_SETTLE_MS = 48;

export interface HoverChannel {
  isWarm: (now: number, windowMs: number) => boolean;
  activate: (handoff: () => void, containsPoint?: (point: PointerPoint) => boolean) => void;
  deactivate: (handoff: () => void, closedAt: number | null) => void;
  isPointInActiveBubble: (point: PointerPoint) => boolean;
}

export function createHoverChannel(): HoverChannel {
  let active: (() => void) | null = null;
  let activeContainsPoint: ((point: PointerPoint) => boolean) | null = null;
  let fading: (() => void) | null = null;
  let lastClosedAt = -Infinity;

  return {
    isWarm(now, windowMs) {
      return active !== null || now - lastClosedAt < windowMs;
    },
    activate(handoff, containsPoint) {
      const prevActive = active !== handoff ? active : null;
      const prevFading = fading !== handoff ? fading : null;
      active = handoff;
      activeContainsPoint = containsPoint ?? null;
      fading = null;
      prevActive?.();
      if (prevFading && prevFading !== prevActive) prevFading();
    },
    deactivate(handoff, closedAt) {
      if (active === handoff) {
        active = null;
        activeContainsPoint = null;
      }
      if (closedAt === null) {
        if (fading === handoff) fading = null;
        lastClosedAt = -Infinity;
      } else {
        fading = handoff;
        lastClosedAt = closedAt;
      }
    },
    isPointInActiveBubble(point) {
      return active !== null && Boolean(activeContainsPoint?.(point));
    },
  };
}

export const SHARED_HOVER_CHANNEL = createHoverChannel();

export interface PreviewIntentOptions<T> {
  open: (target: T, instant: boolean, pointerY: number | null) => boolean;
  close: (instant: boolean) => void;
  stillFocused: (target: T) => boolean;
  stillHovered?: ((target: T) => boolean) | undefined;
  isPointInBubble?: ((target: T, point: PointerPoint) => boolean) | undefined;
  setTimer: (run: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  now: () => number;
  hoverDelayMs?: number | undefined;
  leaveDelayMs?: number | undefined;
  warmMs?: number | undefined;
  focusDelayMs?: number | undefined;
  focusInstant?: boolean | undefined;
  allowWarm?: ((target: T) => boolean) | undefined;
  channel?: HoverChannel | undefined;
}

export interface PreviewIntent<T> {
  hover: (target: T, pointerY: number) => void;
  focus: (target: T) => void;
  hold: (target: T) => void;
  leave: (target: T) => void;
  scroll: () => void;
  dismiss: () => boolean;
  shown: () => T | null;
  target: () => T | null;
}

export function createPreviewIntent<T>(options: PreviewIntentOptions<T>): PreviewIntent<T> {
  const hoverDelayMs = options.hoverDelayMs ?? PREVIEW_HOVER_DELAY_MS;
  const leaveDelayMs = options.leaveDelayMs ?? PREVIEW_LEAVE_DELAY_MS;
  const warmMs = options.warmMs ?? SHARED_WARM_MS;
  const focusDelayMs = options.focusDelayMs ?? PREVIEW_FOCUS_SETTLE_MS;
  const focusInstant = options.focusInstant ?? true;
  const canWarm = (target: T) => (options.allowWarm ? options.allowWarm(target) : true);
  const channel = options.channel ?? createHoverChannel();
  let shown: T | null = null;
  let pending: T | null = null;
  let focusing = false;
  let timer = 0;
  let leaveTimer = 0;

  const cancelLeave = () => {
    options.clearTimer(leaveTimer);
    leaveTimer = 0;
  };

  const cancelPending = () => {
    options.clearTimer(timer);
    timer = 0;
    pending = null;
    focusing = false;
  };

  const cancel = () => {
    cancelPending();
    cancelLeave();
  };

  const handoff = () => {
    cancel();
    shown = null;
    options.close(true);
  };

  const close = (instant: boolean, keepPending = false): boolean => {
    if (keepPending) cancelLeave();
    else cancel();
    if (shown === null) return false;
    const prev = shown;
    shown = null;
    channel.deactivate(handoff, instant || !canWarm(prev) ? null : options.now());
    options.close(instant);
    return true;
  };

  const stillActive = (target: T) =>
    options.stillFocused(target) || Boolean(options.stillHovered?.(target));

  const scheduleLeave = () => {
    if (shown === null) return;
    cancelLeave();
    if (leaveDelayMs <= 0) {
      if (!stillActive(shown)) close(false, true);
      return;
    }
    leaveTimer = options.setTimer(() => {
      leaveTimer = 0;
      if (shown !== null && !stillActive(shown)) close(false, true);
    }, leaveDelayMs);
  };

  const isWarm = () => (shown !== null && canWarm(shown)) || channel.isWarm(options.now(), warmMs);

  const show = (target: T, instant: boolean, pointerY: number | null) => {
    cancelPending();
    cancelLeave();
    if (options.open(target, instant, pointerY)) {
      shown = target;
      channel.activate(
        handoff,
        options.isPointInBubble
          ? (point) => shown !== null && Boolean(options.isPointInBubble?.(shown, point))
          : undefined,
      );
    } else {
      close(true);
    }
  };

  const settleFocus = (target: T) => {
    options.clearTimer(timer);
    timer = options.setTimer(() => {
      timer = 0;
      if (options.stillFocused(target)) {
        show(target, focusInstant, null);
      } else {
        cancelPending();
        if (shown !== null && !stillActive(shown) && !leaveTimer) {
          scheduleLeave();
        }
      }
    }, focusDelayMs);
  };

  return {
    hover(target, pointerY) {
      if (target === shown) {
        cancelPending();
        cancelLeave();
        return;
      }
      if (target === pending && !focusing) return;
      cancelPending();
      if (canWarm(target) && isWarm()) {
        show(target, true, pointerY);
        return;
      }
      if (shown !== null && !leaveTimer) scheduleLeave();
      pending = target;
      timer = options.setTimer(() => show(target, false, pointerY), hoverDelayMs);
    },
    focus(target) {
      if (target === shown) {
        cancelPending();
        cancelLeave();
        return;
      }
      cancelPending();
      pending = target;
      focusing = true;
      settleFocus(target);
    },
    hold(target) {
      if (target === shown) cancelLeave();
    },
    leave(target) {
      if (target === pending) {
        cancelPending();
        if (shown !== null && !stillActive(shown) && !leaveTimer) {
          scheduleLeave();
        }
        return;
      }
      if (target === shown && !leaveTimer) scheduleLeave();
    },
    scroll() {
      if (focusing && pending !== null) settleFocus(pending);
      else close(true);
    },
    dismiss: () => close(true),
    shown: () => shown,
    target: () => shown ?? pending,
  };
}
