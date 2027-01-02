import { createEffect, createSignal, onCleanup } from "solid-js";
import { MORE_CONTRAST_QUERY, prefersMoreContrast, subscribeMediaQuery } from "../platform/media";
import { surface } from "../surface";
import { readBlackVisualThemeVars } from "./visualTheme";
import type { RenDaemonClient } from "../daemon/daemon";
import { isInsideSurrogatePair, asRecord } from "@ren/protocol/ren/records";

const VISUAL_TAP_SLOP_PX = 6;
export const VISUAL_MAX_COPY_CHARS = 16384;
export const VISUAL_MAX_DRAFT_CHARS = 8_192;
export const VISUAL_SRCDOC_REVEAL_FALLBACK_MS = 350;

const VISUAL_DOUBLE_CLICK_MS = 250;
const VISUAL_MAX_RAW_DRAFT_CHARS = VISUAL_MAX_DRAFT_CHARS * 4;

function stripDraftControlChars(text: string): string {
  let out = "";
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isControl =
      (code <= 0x1f && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
    if (!isControl) continue;
    if (i > last) out += text.slice(last, i);
    last = i + 1;
  }
  if (last === 0) return text;
  return last < text.length ? out + text.slice(last) : out;
}

export function sanitizeVisualDraftText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const rawEnd =
    raw.length > VISUAL_MAX_RAW_DRAFT_CHARS &&
    isInsideSurrogatePair(raw, VISUAL_MAX_RAW_DRAFT_CHARS)
      ? VISUAL_MAX_RAW_DRAFT_CHARS - 1
      : VISUAL_MAX_RAW_DRAFT_CHARS;
  const bounded = raw.length > VISUAL_MAX_RAW_DRAFT_CHARS ? raw.slice(0, rawEnd) : raw;
  const cleaned = stripDraftControlChars(bounded.replace(/\r\n?/g, "\n")).trim();
  if (!cleaned) return null;
  if (cleaned.length <= VISUAL_MAX_DRAFT_CHARS) return cleaned;
  const end = isInsideSurrogatePair(cleaned, VISUAL_MAX_DRAFT_CHARS)
    ? VISUAL_MAX_DRAFT_CHARS - 1
    : VISUAL_MAX_DRAFT_CHARS;
  const capped = cleaned.slice(0, end).trimEnd();
  return capped || null;
}

interface PointerLike extends Event {
  pointerId: number;
  pointerType?: string;
  button: number;
  isPrimary?: boolean;
  clientX: number;
  clientY: number;
}

interface ClickLike extends Event {
  detail: number;
}

function isPointerLike(event: Event): event is PointerLike {
  return (
    "pointerId" in event &&
    typeof event.pointerId === "number" &&
    "button" in event &&
    typeof event.button === "number" &&
    "clientX" in event &&
    typeof event.clientX === "number" &&
    "clientY" in event &&
    typeof event.clientY === "number"
  );
}

function isPointerCancelLike(event: Event): event is Pick<PointerLike, "pointerId"> & Event {
  return "pointerId" in event && typeof event.pointerId === "number";
}

function isClickLike(event: Event): event is ClickLike {
  return "detail" in event && typeof event.detail === "number";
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
    if (!isPointerLike(event)) return;
    cancelPending();
    moved = false;
    press =
      event.isPrimary === false || event.button !== 0
        ? null
        : {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            type: typeof event.pointerType === "string" ? event.pointerType : "mouse",
          };
    if (!press) moved = true;
  };

  const onPointerMove = (event: Event) => {
    if (!isPointerLike(event) || !press || event.pointerId !== press.id) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) >= VISUAL_TAP_SLOP_PX) {
      moved = true;
    }
  };

  const onPointerCancel = (event: Event) => {
    if (isPointerCancelLike(event) && press && event.pointerId === press.id) moved = true;
  };

  const onClick = (event: Event) => {
    if (!isClickLike(event)) return;
    const type = press?.type ?? "mouse";
    const dragged = moved;
    press = null;
    moved = false;
    if (event.detail > 1) {
      cancelPending();
      return;
    }
    if (event.detail === 0 || event.defaultPrevented || dragged) return;
    const path =
      typeof event.composedPath === "function"
        ? event.composedPath()
        : event.target
          ? [event.target]
          : [];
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
  threadId?: string | null;
  interactive?: boolean;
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

export interface VisualDraftRequest {
  text: string;
  threadId?: string | null;
  fromDialog?: boolean;
}

type VisualDraftHandler = (request: VisualDraftRequest) => void;

let draftHandler: VisualDraftHandler | null = null;

export function setVisualDraftHandler(next: VisualDraftHandler): () => void {
  draftHandler = next;
  return () => {
    if (draftHandler === next) draftHandler = null;
  };
}

export function addVisualDraft(request: VisualDraftRequest): boolean {
  const text = sanitizeVisualDraftText(request.text);
  if (!text || !draftHandler) return false;
  draftHandler({ ...request, text });
  return true;
}

interface VisualDialogMessageCallbacks {
  onReady: () => void;
  onCopyText: (text: string) => void;
  onOpenUrl: (url: string) => void;
  onEscape: () => void;
  onAddDraft?: (text: string) => void;
  onFocusVisibleChange?: (focused: boolean) => void;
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
      const data = asRecord(event.data);
      if (!data) return;

      if (data.type === "ren-visual:ready" && data.token === frameToken) {
        if (!revoked && loadCount <= 1) {
          handshakeVerified = true;
          callbacks.onReady();
        }
        return;
      }

      if (!isTrusted()) return;

      if (data.type === "ren-visual:escape" && data.token === frameToken) {
        callbacks.onEscape();
        return;
      }

      if (
        data.type === "ren-visual:focus" &&
        data.token === frameToken &&
        typeof data.focused === "boolean"
      ) {
        callbacks.onFocusVisibleChange?.(data.focused);
        return;
      }

      if (data.type === "ren-visual:add-draft" && data.token === frameToken) {
        const text = sanitizeVisualDraftText(data.text);
        if (text) callbacks.onAddDraft?.(text);
        return;
      }

      if (data.type === "ren-visual:copy-text" && typeof data.text === "string") {
        if (data.text.length <= VISUAL_MAX_COPY_CHARS && data.text.trim()) {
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

export function bindVisualFrameTheme(input: {
  frameToken: string;
  trusted: () => boolean;
  frame: () => Window | null | undefined;
}) {
  const { frameToken, trusted, frame } = input;
  const [moreContrast, setMoreContrast] = createSignal(prefersMoreContrast());
  onCleanup(subscribeMediaQuery(MORE_CONTRAST_QUERY, setMoreContrast));
  createEffect(
    () => (trusted() ? ([surface(), moreContrast()] as const) : null),
    (next) => {
      if (next === null) return;
      const [nextSurface, highContrast] = next;
      frame()?.postMessage(
        {
          type: "ren-visual:surface",
          token: frameToken,
          surface: nextSurface,
          vars: readBlackVisualThemeVars(document, { highContrast }),
        },
        "*",
      );
    },
  );
}
