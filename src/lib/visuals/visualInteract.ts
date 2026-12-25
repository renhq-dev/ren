import type { RenDaemonClient } from "../daemon/daemon";
import { MAX_VISUAL_HEIGHT } from "./visualBridge";

export const VISUAL_TAP_SLOP_PX = 6;
export const VISUAL_MAX_COPY_CHARS = 16384;
export const VISUAL_SRCDOC_REVEAL_FALLBACK_MS = 350;

const VISUAL_DOUBLE_CLICK_MS = 250;

interface PointerLike {
  pointerId: number;
  pointerType?: string;
  button: number;
  isPrimary?: boolean;
  clientX: number;
  clientY: number;
}

interface ClickLike {
  detail: number;
  defaultPrevented: boolean;
  composedPath?: () => EventTarget[];
  target: EventTarget | null;
}

interface InspectTimers {
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

interface VisualInspectOptions {
  onOpen: () => void;
  opensFrom: (path: readonly EventTarget[]) => boolean;
  hasSelection: () => boolean;
  win?: EventTarget;
  timers?: InspectTimers;
}

export function bindVisualInspect(cardEl: EventTarget, options: VisualInspectOptions): () => void {
  const listeners = new AbortController();
  const win = options.win ?? (typeof window !== "undefined" ? window : undefined);
  const timers: InspectTimers = options.timers ?? {
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
  };
  let press: { id: number; x: number; y: number; type: string } | null = null;
  let moved = false;
  let pending = 0;

  const cancelPending = () => {
    if (pending) timers.clearTimeout(pending);
    pending = 0;
  };

  const onPointerDown = (event: Event) => {
    const e = event as unknown as PointerLike;
    cancelPending();
    moved = false;
    press =
      e.isPrimary === false || e.button !== 0
        ? null
        : { id: e.pointerId, x: e.clientX, y: e.clientY, type: e.pointerType ?? "mouse" };
    if (!press) moved = true;
  };

  const onPointerMove = (event: Event) => {
    const e = event as unknown as PointerLike;
    if (!press || e.pointerId !== press.id) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) >= VISUAL_TAP_SLOP_PX) moved = true;
  };

  const onPointerCancel = (event: Event) => {
    const e = event as unknown as PointerLike;
    if (press && e.pointerId === press.id) moved = true;
  };

  const onClick = (event: Event) => {
    const e = event as unknown as ClickLike;
    const type = press?.type ?? "mouse";
    const dragged = moved;
    press = null;
    moved = false;
    if (e.detail > 1) {
      cancelPending();
      return;
    }
    if (e.detail === 0 || e.defaultPrevented || dragged) return;
    const path = e.composedPath?.() ?? (e.target ? [e.target] : []);
    if (!options.opensFrom(path) || options.hasSelection()) return;
    if (type !== "mouse") {
      options.onOpen();
      return;
    }
    cancelPending();
    pending = timers.setTimeout(() => {
      pending = 0;
      if (!options.hasSelection()) options.onOpen();
    }, VISUAL_DOUBLE_CLICK_MS);
  };

  const passive = { passive: true, signal: listeners.signal };
  cardEl.addEventListener("pointerdown", onPointerDown, passive);
  win?.addEventListener("pointermove", onPointerMove, passive);
  win?.addEventListener("pointerup", onPointerMove, passive);
  win?.addEventListener("pointercancel", onPointerCancel, passive);
  cardEl.addEventListener("click", onClick, { signal: listeners.signal });
  cardEl.addEventListener("dblclick", cancelPending, passive);

  return () => {
    cancelPending();
    press = null;
    listeners.abort();
  };
}

export interface VisualDialogTarget {
  title: string;
  path: string;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  returnFocus?: () => HTMLElement | null | undefined;
  byKeyboard?: boolean;
}

type VisualDialogHandler = (target: VisualDialogTarget) => void;

let dialogHandler: VisualDialogHandler | null = null;

export function setVisualDialogHandler(next: VisualDialogHandler): () => void {
  dialogHandler = next;
  return () => {
    if (dialogHandler === next) dialogHandler = null;
  };
}

export function openVisualDialog(target: VisualDialogTarget): void {
  dialogHandler?.(target);
}

export function clampVisualHeight(heightPx: number): number {
  return Math.max(33, Math.min(Math.ceil(heightPx), MAX_VISUAL_HEIGHT));
}

interface VisualDialogMessageCallbacks {
  onResize: (height: number) => void;
  onCopyText: (text: string) => void;
  onOpenUrl: (url: string) => void;
  onEscape: () => void;
}

interface VisualDialogMessageSession {
  handleMessage: (event: Pick<MessageEvent, "origin" | "source" | "data">) => void;
  onFrameLoad: () => void;
  isTrusted: () => boolean;
}

export function createVisualDialogMessageSession(
  frameToken: string,
  getContentWindow: () => MessageEventSource | null | undefined,
  callbacks: VisualDialogMessageCallbacks,
): VisualDialogMessageSession {
  let loadCount = 0;
  let handshakeVerified = false;
  let revoked = false;

  const isTrusted = () => handshakeVerified && !revoked && loadCount <= 1;

  return {
    isTrusted,
    onFrameLoad() {
      loadCount++;
      if (loadCount > 1) {
        revoked = true;
        handshakeVerified = false;
      }
    },
    handleMessage(event) {
      const contentWindow = getContentWindow();
      if (!contentWindow || event.source !== contentWindow) return;
      if (event.origin !== "null") return;
      const data = event.data as {
        type?: unknown;
        token?: unknown;
        height?: unknown;
        url?: unknown;
        text?: unknown;
      } | null;
      if (!data || typeof data !== "object") return;

      if (data.type === "ren-visual:ready" && data.token === frameToken) {
        if (!revoked && loadCount <= 1) {
          handshakeVerified = true;
        }
        return;
      }

      if (
        data.type === "ren-visual:resize" &&
        data.token === frameToken &&
        !revoked &&
        typeof data.height === "number" &&
        Number.isFinite(data.height) &&
        data.height > 32
      ) {
        handshakeVerified = true;
        callbacks.onResize(clampVisualHeight(data.height));
        return;
      }

      if (!isTrusted()) return;

      if (data.type === "ren-visual:escape" && data.token === frameToken) {
        callbacks.onEscape();
        return;
      }

      if (data.type === "ren-visual:copy-text" && typeof data.text === "string") {
        if (data.text.trim() && data.text.length <= VISUAL_MAX_COPY_CHARS) {
          callbacks.onCopyText(data.text);
        }
        return;
      }

      if (data.type === "ren-visual:open-url" && typeof data.url === "string") {
        callbacks.onOpenUrl(data.url);
      }
    },
  };
}

interface VisualRevealTimers {
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  requestAnimationFrame: (fn: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
}

interface VisualRevealGate {
  isReady: () => boolean;
  onFrameMount: (isSrcdoc: boolean) => () => void;
  reveal: () => void;
  dispose: () => void;
}

export function createVisualRevealGate(
  onReady: () => void,
  timers: VisualRevealTimers = {
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    requestAnimationFrame: (fn) => requestAnimationFrame(fn),
    cancelAnimationFrame: (id) => cancelAnimationFrame(id),
  },
  fallbackMs = VISUAL_SRCDOC_REVEAL_FALLBACK_MS,
): VisualRevealGate {
  let ready = false;
  let disposed = false;
  let fallbackTimer = 0;
  let revealFrame = 0;

  const clearFallback = () => {
    if (fallbackTimer) {
      timers.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
    }
  };

  const reveal = () => {
    clearFallback();
    if (disposed || ready || revealFrame) return;
    revealFrame = timers.requestAnimationFrame(() => {
      revealFrame = 0;
      if (disposed || ready) return;
      ready = true;
      onReady();
    });
  };

  return {
    isReady: () => ready,
    onFrameMount(isSrcdoc) {
      if (isSrcdoc && !disposed && !ready && !revealFrame && !fallbackTimer) {
        fallbackTimer = timers.setTimeout(reveal, fallbackMs);
      }
      return clearFallback;
    },
    reveal,
    dispose() {
      disposed = true;
      clearFallback();
      if (revealFrame) {
        timers.cancelAnimationFrame(revealFrame);
        revealFrame = 0;
      }
    },
  };
}
