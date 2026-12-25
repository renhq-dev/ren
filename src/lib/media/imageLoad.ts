import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import { fileBaseName, isAbsoluteFsPath, isLocalPath, parseFileHref } from "../links";
import { onWake, type WakeSource } from "../platform/wake";
import {
  evictRemoteImage,
  extractLocalMediaPath,
  loadRemoteImage,
  peekRemoteImage,
  pinRemoteImage,
} from "./remoteMedia";

export const IMAGE_RETRY_DELAYS_MS = [400, 1200, 3000] as const;
const IMAGE_RETRY_PARAM = "_r";
const IMAGE_VIEW_PARAM = "view";
const LIGHTBOX_IMAGE_VIEW = "lightbox";

type ImageErrorRetryKind = "idle" | "manual" | "auto";
export type ImageReveal = "pending" | "fade" | "shown";

export type ImageLoadState =
  | { status: "loading"; attempt: 0; reloadKey: number }
  | { status: "retrying"; attempt: number; reloadKey: number; scheduled: boolean }
  | { status: "loaded"; attempt: number; reloadKey: number }
  | { status: "error"; attempt: number; reloadKey: number; retryKind: ImageErrorRetryKind };

export interface ImageLoadControllerOptions {
  delaysMs?: readonly number[];
  wakeSource?: WakeSource;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  onChange?: (state: ImageLoadState) => void;
}

export interface ImageLoadController {
  state: () => ImageLoadState;
  onLoad: () => void;
  onError: () => void;
  retry: () => void;
  onReconnect: () => void;
  reset: () => void;
  dispose: () => void;
}

function defaultPageOrigin(): string | null {
  if (typeof location === "undefined" || !location.origin || location.origin === "null") {
    return null;
  }
  return location.origin;
}

function defaultPageHref(): string {
  if (typeof location !== "undefined" && location.href && /^https?:\/\//i.test(location.href)) {
    return location.href;
  }
  return "http://ren.local/";
}

function parseLocalMediaUrl(
  src: string,
  expectedPath: "/local-image" | "/local-video",
  origin?: string | null,
): { url: URL; relative: boolean } | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^(?:data|blob|file|javascript|mailto):/i.test(trimmed)) return null;
  const isAbsoluteHttp = /^https?:\/\//i.test(trimmed);
  const isProtocolRelative = trimmed.startsWith("//");
  if (isAbsoluteHttp || isProtocolRelative) {
    const resolvedOrigin = origin !== undefined ? origin : defaultPageOrigin();
    if (!resolvedOrigin) return null;
    try {
      const base = resolvedOrigin.endsWith("/") ? resolvedOrigin : `${resolvedOrigin}/`;
      const url = new URL(trimmed, base);
      if (url.pathname !== expectedPath) return null;
      if (url.origin !== new URL(base).origin) return null;
      return { url, relative: false };
    } catch {
      return null;
    }
  }
  try {
    const base =
      origin && /^https?:\/\//i.test(origin)
        ? origin.endsWith("/")
          ? origin
          : `${origin}/`
        : defaultPageHref();
    const baseUrl = new URL(base);
    const url = new URL(trimmed, baseUrl);
    if (url.origin !== baseUrl.origin || url.pathname !== expectedPath) return null;
    return { url, relative: true };
  } catch {
    return null;
  }
}

function parseLocalImageUrl(
  src: string,
  origin?: string | null,
): { url: URL; relative: boolean } | null {
  return parseLocalMediaUrl(src, "/local-image", origin);
}

export function isLocalImageUrl(src: string, origin?: string | null): boolean {
  return parseLocalImageUrl(src, origin) !== null;
}

export function isLocalVideoUrl(src: string, origin?: string | null): boolean {
  return parseLocalMediaUrl(src, "/local-video", origin) !== null;
}

export function resolveImageSrc(href: string, remote = false): string {
  const file = parseFileHref(href);
  if (file) return remote ? "" : `/local-image?path=${encodeURIComponent(file.path)}`;
  if (isLocalPath(href)) {
    return remote ? "" : `/local-image?path=${encodeURIComponent(href)}`;
  }
  if (remote && (isAbsoluteFsPath(href) || isLocalImageUrl(href))) return "";
  return href;
}

export function withImageRetryParam(src: string, attempt: number, origin?: string | null): string {
  if (!src || attempt <= 0) return src;
  const parsed = parseLocalImageUrl(src, origin);
  if (!parsed) return src;
  parsed.url.searchParams.set(IMAGE_RETRY_PARAM, String(attempt));
  return parsed.relative
    ? `${parsed.url.pathname}${parsed.url.search}${parsed.url.hash}`
    : parsed.url.href;
}

export function stripImageRetryParam(src: string, origin?: string | null): string {
  if (!src) return src;
  const parsed = parseLocalImageUrl(src, origin);
  if (!parsed || !parsed.url.searchParams.has(IMAGE_RETRY_PARAM)) return src;
  parsed.url.searchParams.delete(IMAGE_RETRY_PARAM);
  return parsed.relative
    ? `${parsed.url.pathname}${parsed.url.search}${parsed.url.hash}`
    : parsed.url.href;
}

export function withLightboxImageParam(src: string, origin?: string | null): string {
  if (!src) return src;
  const parsed = parseLocalImageUrl(src, origin);
  if (!parsed) return src;
  parsed.url.searchParams.set(IMAGE_VIEW_PARAM, LIGHTBOX_IMAGE_VIEW);
  return parsed.relative
    ? `${parsed.url.pathname}${parsed.url.search}${parsed.url.hash}`
    : parsed.url.href;
}

const GENERIC_IMAGE_ALTS = new Set(["image", "attached image"]);

export function imageAltDetail(
  alt: string,
  src: string,
  remotePath?: string | null,
): string | null {
  const trimmedAlt = alt.trim();
  if (trimmedAlt && !GENERIC_IMAGE_ALTS.has(trimmedAlt.toLowerCase())) {
    return trimmedAlt;
  }
  if (remotePath) {
    const base = fileBaseName(remotePath).trim();
    if (base) return base;
  }
  const parsed = parseLocalImageUrl(src);
  if (parsed) {
    const rawPath = parsed.url.searchParams.get("path");
    if (rawPath) {
      const base = fileBaseName(rawPath).trim();
      if (base) return base;
    }
  }
  const localPath = extractLocalMediaPath(src);
  if (localPath) {
    const base = fileBaseName(localPath).trim();
    if (base) return base;
  }
  return null;
}

export function isImageFetchActive(state: ImageLoadState): boolean {
  if (state.status === "loading" || state.status === "loaded") return true;
  if (state.status === "retrying") return !state.scheduled;
  return state.retryKind !== "idle";
}

export function createImageLoadController(
  options: ImageLoadControllerOptions = {},
): ImageLoadController {
  const delays = options.delaysMs ?? IMAGE_RETRY_DELAYS_MS;
  const wakeSource = options.wakeSource ?? onWake;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));

  let current: ImageLoadState = { status: "loading", attempt: 0, reloadKey: 0 };
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let unbindWake: (() => void) | null = null;
  let disposed = false;

  const stopTimer = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const stopWake = () => {
    if (unbindWake) {
      unbindWake();
      unbindWake = null;
    }
  };

  const emit = (next: ImageLoadState) => {
    current = next;
    options.onChange?.(next);
  };

  const triggerRecovery = () => {
    if (disposed) return;
    if (current.status === "retrying" && current.scheduled) {
      stopTimer();
      emit({
        status: "retrying",
        attempt: current.attempt,
        reloadKey: current.reloadKey + 1,
        scheduled: false,
      });
      return;
    }
    if (current.status === "error" && current.retryKind === "idle") {
      emit({
        status: "error",
        attempt: current.attempt + 1,
        reloadKey: current.reloadKey + 1,
        retryKind: "auto",
      });
    }
  };

  const ensureWake = () => {
    if (disposed || unbindWake) return;
    unbindWake = wakeSource(() => {
      triggerRecovery();
    });
  };

  const scheduleRetry = (attempt: number, delayMs: number) => {
    stopTimer();
    ensureWake();
    emit({
      status: "retrying",
      attempt,
      reloadKey: current.reloadKey,
      scheduled: true,
    });
    timerId = setTimer(() => {
      timerId = null;
      if (disposed || current.status !== "retrying" || !current.scheduled) return;
      emit({
        status: "retrying",
        attempt: current.attempt,
        reloadKey: current.reloadKey + 1,
        scheduled: false,
      });
    }, delayMs);
  };

  const onLoad = () => {
    if (disposed || current.status === "loaded") return;
    stopTimer();
    stopWake();
    emit({
      status: "loaded",
      attempt: current.attempt,
      reloadKey: current.reloadKey,
    });
  };

  const onError = () => {
    if (disposed || current.status === "loaded") return;
    if (current.status === "loading") {
      if (delays.length > 0) {
        scheduleRetry(1, delays[0]);
      } else {
        ensureWake();
        emit({ status: "error", attempt: 0, reloadKey: current.reloadKey, retryKind: "idle" });
      }
      return;
    }
    if (current.status === "retrying") {
      if (current.scheduled) return;
      const nextIndex = current.attempt;
      if (nextIndex < delays.length) {
        scheduleRetry(current.attempt + 1, delays[nextIndex]);
      } else {
        ensureWake();
        emit({
          status: "error",
          attempt: current.attempt,
          reloadKey: current.reloadKey,
          retryKind: "idle",
        });
      }
      return;
    }
    if (current.status === "error" && current.retryKind !== "idle") {
      ensureWake();
      emit({
        status: "error",
        attempt: current.attempt,
        reloadKey: current.reloadKey,
        retryKind: "idle",
      });
    }
  };

  const retry = () => {
    if (disposed || current.status === "loaded") return;
    if (current.status === "error") {
      if (current.retryKind === "manual") return;
      stopTimer();
      ensureWake();
      if (current.retryKind === "auto") {
        emit({
          status: "error",
          attempt: current.attempt,
          reloadKey: current.reloadKey,
          retryKind: "manual",
        });
        return;
      }
      emit({
        status: "error",
        attempt: current.attempt + 1,
        reloadKey: current.reloadKey + 1,
        retryKind: "manual",
      });
      return;
    }
    if (current.status === "retrying" && current.scheduled) {
      stopTimer();
      emit({
        status: "retrying",
        attempt: current.attempt,
        reloadKey: current.reloadKey + 1,
        scheduled: false,
      });
    }
  };

  const onReconnect = () => {
    triggerRecovery();
  };

  const reset = () => {
    if (disposed) return;
    stopTimer();
    stopWake();
    emit({ status: "loading", attempt: 0, reloadKey: 0 });
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopTimer();
    stopWake();
  };

  return {
    state: () => current,
    onLoad,
    onError,
    retry,
    onReconnect,
    reset,
    dispose,
  };
}

export interface CreateImageLoadInput {
  src: () => string;
  remotePath?: () => string | null | undefined;
  hostId?: () => string | null | undefined;
  readFile?: () => RenDaemonClient["readFile"] | null | undefined;
  connected?: () => boolean;
  delaysMs?: readonly number[];
  wakeSource?: WakeSource;
}

export function createImageLoad(input: CreateImageLoadInput) {
  const [state, setState] = createSignal<ImageLoadState>({
    status: "loading",
    attempt: 0,
    reloadKey: 0,
  });
  const [reveal, setReveal] = createSignal<ImageReveal>("pending");
  const [blobSrc, setBlobSrc] = createSignal<string | null>(null);

  const ctrl = createImageLoadController({
    delaysMs: input.delaysMs,
    wakeSource: input.wakeSource,
    onChange: setState,
  });

  onCleanup(() => ctrl.dispose());

  const hostId = createMemo(() => input.hostId?.() || null);
  const remotePath = createMemo(() => {
    const explicit = input.remotePath?.();
    if (explicit) return explicit;
    const host = hostId();
    if (!host) return null;
    return extractLocalMediaPath(input.src());
  });
  const isRemote = createMemo(() => Boolean(hostId() && remotePath()));

  const canonicalSrc = createMemo(() => {
    if (isRemote()) return "";
    const raw = input.src();
    const host = hostId();
    const resolved = host ? resolveImageSrc(raw, true) : resolveImageSrc(raw);
    if (host && isLocalImageUrl(resolved)) return "";
    return stripImageRetryParam(resolved);
  });

  const sourceKey = createMemo(() => `${hostId() ?? ""}\0${remotePath() ?? ""}\0${canonicalSrc()}`);

  createEffect(
    on(
      sourceKey,
      () => {
        setBlobSrc(null);
        setReveal("pending");
        ctrl.reset();
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const host = hostId();
    const path = remotePath();
    if (!host || !path) return;
    const release = pinRemoteImage(host, path);
    onCleanup(release);
  });

  const activeFetchReloadKey = createMemo(() => {
    const s = state();
    if (s.status === "loaded") return null;
    return isImageFetchActive(s) ? s.reloadKey : null;
  });

  createEffect(() => {
    const key = activeFetchReloadKey();
    const host = hostId();
    const path = remotePath();
    if (key === null) return;
    if (!host || !path) {
      if (!canonicalSrc()) {
        let alive = true;
        queueMicrotask(() => {
          if (alive) ctrl.onError();
        });
        onCleanup(() => {
          alive = false;
        });
      }
      return;
    }

    const cached = peekRemoteImage(host, path);
    if (cached) {
      setBlobSrc(cached);
      return;
    }

    setBlobSrc(null);
    const reader = input.readFile?.() ?? null;
    if (!reader) {
      let alive = true;
      queueMicrotask(() => {
        if (alive) ctrl.onError();
      });
      onCleanup(() => {
        alive = false;
      });
      return;
    }

    let alive = true;
    void loadRemoteImage(host, path, reader).then((url) => {
      if (!alive) return;
      if (url) {
        setBlobSrc(url);
      } else {
        ctrl.onError();
      }
    });
    onCleanup(() => {
      alive = false;
    });
  });

  const hasReader = createMemo(() => Boolean(input.readFile?.()));
  createEffect(
    on(
      hasReader,
      (ready) => {
        if (ready) ctrl.onReconnect();
      },
      { defer: true },
    ),
  );

  const isConnected = createMemo(() => input.connected?.() ?? true);
  createEffect(
    on(
      isConnected,
      (online) => {
        if (online) ctrl.onReconnect();
      },
      { defer: true },
    ),
  );

  const displaySrc = createMemo(() => {
    const s = state();
    if (isRemote()) return blobSrc() ?? "";
    const base = canonicalSrc();
    if (!base) return "";
    const activeAttempt =
      s.status === "retrying" && s.scheduled ? Math.max(0, s.attempt - 1) : s.attempt;
    return withImageRetryParam(base, activeAttempt);
  });

  const imgMountKey = createMemo(() => {
    const s = state();
    if (!isImageFetchActive(s)) return null;
    if (!displaySrc() && !isRemote()) return null;
    return `${sourceKey()}\0${s.reloadKey}`;
  });

  const isCurrentMount = (mountKey: string) => untrack(imgMountKey) === mountKey;

  const handleLoad = (mountKey: string, syncCached?: () => void) => {
    if (!isCurrentMount(mountKey)) return;
    syncCached?.();
    ctrl.onLoad();
    setReveal((phase) => (phase === "pending" ? "fade" : phase));
  };

  const handleError = (mountKey: string) => {
    if (!isCurrentMount(mountKey)) return;
    if (untrack(isRemote)) {
      const host = untrack(hostId);
      const path = untrack(remotePath);
      const failedUrl = untrack(blobSrc);
      if (host && path && failedUrl) {
        evictRemoteImage(host, path, failedUrl);
      }
      setBlobSrc(null);
    }
    ctrl.onError();
  };

  const syncMountedImg = (
    mountKey: string,
    img: HTMLImageElement | undefined,
    syncCached?: () => void,
  ) => {
    if (!isCurrentMount(mountKey) || !img || !img.getAttribute("src")) return;
    if (!img.complete) return;
    if (img.naturalWidth > 0) {
      syncCached?.();
      ctrl.onLoad();
      setReveal("shown");
    } else {
      handleError(mountKey);
    }
  };

  return {
    state,
    status: () => state().status,
    reveal,
    canonicalSrc,
    displaySrc,
    imgMountKey,
    remotePath,
    isRemote,
    isLoading: () => {
      const status = state().status;
      return status === "loading" || status === "retrying";
    },
    isLoaded: () => state().status === "loaded",
    isError: () => state().status === "error",
    isManualRetrying: () => {
      const s = state();
      return s.status === "error" && s.retryKind === "manual";
    },
    handleLoad,
    handleError,
    syncMountedImg,
    retry: () => ctrl.retry(),
  };
}
