import { formatHomePath, type FileLink } from "../links";
import { clamp } from "./placement";
import type { ThreadLinkGlyph, ThreadLinkInfo } from "../threads/threadLinks";

export interface LinkPreviewText {
  kind: "external" | "file" | "thread";
  head: string;
  tail: string;
  glyph?: ThreadLinkGlyph | null;
}

export function describeThreadPreview(info: ThreadLinkInfo): LinkPreviewText {
  return { kind: "thread", head: info.title, tail: info.detail, glyph: info.glyph };
}

interface PreviewAnchor {
  left: number;
  top: number;
  bottom: number;
}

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

export function describeFileLink(link: FileLink): LinkPreviewText {
  const path = formatHomePath(link.path);
  const cut = path.lastIndexOf("/");
  const range = link.line ? `#L${link.line}${link.endLine ? `-L${link.endLine}` : ""}` : "";
  return {
    kind: "file",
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
  activate: (handoff: () => void) => void;
  deactivate: (handoff: () => void, closedAt: number | null) => void;
}

export function createHoverChannel(): HoverChannel {
  let active: (() => void) | null = null;
  let fading: (() => void) | null = null;
  let lastClosedAt = -Infinity;

  return {
    isWarm(now, windowMs) {
      return active !== null || now - lastClosedAt < windowMs;
    },
    activate(handoff) {
      const prevActive = active !== handoff ? active : null;
      const prevFading = fading !== handoff ? fading : null;
      active = handoff;
      fading = null;
      prevActive?.();
      if (prevFading && prevFading !== prevActive) prevFading();
    },
    deactivate(handoff, closedAt) {
      if (active === handoff) active = null;
      if (closedAt === null) {
        if (fading === handoff) fading = null;
        lastClosedAt = -Infinity;
      } else {
        fading = handoff;
        lastClosedAt = closedAt;
      }
    },
  };
}

export const SHARED_HOVER_CHANNEL = createHoverChannel();

interface PreviewIntentOptions<T> {
  open: (target: T, instant: boolean, pointerY: number | null) => boolean;
  close: (instant: boolean) => void;
  stillFocused: (target: T) => boolean;
  setTimer: (run: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  now: () => number;
  hoverDelayMs?: number;
  leaveDelayMs?: number;
  warmMs?: number;
  focusDelayMs?: number;
  focusInstant?: boolean;
  channel?: HoverChannel;
}

export interface PreviewIntent<T> {
  hover: (target: T, pointerY: number) => void;
  focus: (target: T) => void;
  leave: (target: T) => void;
  enterSurface: () => void;
  leaveSurface: () => void;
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
  const channel = options.channel ?? createHoverChannel();
  let shown: T | null = null;
  let pending: T | null = null;
  let focusing = false;
  let surfaceHovered = false;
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
    surfaceHovered = false;
    cancel();
    shown = null;
    options.close(true);
  };

  const close = (instant: boolean, keepPending = false): boolean => {
    surfaceHovered = false;
    if (keepPending) cancelLeave();
    else cancel();
    if (shown === null) return false;
    shown = null;
    channel.deactivate(handoff, instant ? null : options.now());
    options.close(instant);
    return true;
  };

  const scheduleLeave = () => {
    if (shown === null) return;
    cancelLeave();
    if (leaveDelayMs <= 0) {
      if (!surfaceHovered && !options.stillFocused(shown)) close(false, true);
      return;
    }
    leaveTimer = options.setTimer(() => {
      leaveTimer = 0;
      if (shown !== null && !surfaceHovered && !options.stillFocused(shown)) close(false, true);
    }, leaveDelayMs);
  };

  const warm = () => shown !== null || channel.isWarm(options.now(), warmMs);

  const show = (target: T, instant: boolean, pointerY: number | null) => {
    cancelPending();
    cancelLeave();
    if (options.open(target, instant, pointerY)) {
      shown = target;
      channel.activate(handoff);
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
        if (shown !== null && !surfaceHovered && !options.stillFocused(shown) && !leaveTimer) {
          scheduleLeave();
        }
      }
    }, focusDelayMs);
  };

  return {
    hover(target, pointerY) {
      surfaceHovered = false;
      if (target === shown) {
        cancelPending();
        cancelLeave();
        return;
      }
      if (target === pending && !focusing) return;
      cancelPending();
      if (warm()) {
        show(target, true, pointerY);
        return;
      }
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
    leave(target) {
      if (target === pending) {
        cancelPending();
        if (shown !== null && !surfaceHovered && !options.stillFocused(shown) && !leaveTimer) {
          scheduleLeave();
        }
        return;
      }
      if (target === shown && !surfaceHovered) scheduleLeave();
    },
    enterSurface() {
      if (shown === null) return;
      surfaceHovered = true;
      cancelLeave();
    },
    leaveSurface() {
      surfaceHovered = false;
      if (shown !== null) scheduleLeave();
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
