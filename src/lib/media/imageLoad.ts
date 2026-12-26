import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import { t } from "../i18n/runtime";
import {
  fileBaseName,
  isAbsoluteFsPath,
  isLocalPath,
  parseFileHref,
  resolvePosixPath,
  safeDecode,
} from "../links";
import {
  EDGE_ROUTES,
  IMAGE_RETRY_PARAM,
  isEdgeRoutePathname,
  isLocalImageUrl as isEdgeLocalImageUrl,
  isLocalVideoUrl as isEdgeLocalVideoUrl,
  localImageUrl,
  parseLocalImageUrl,
  stripImageRetryParam,
} from "../platform/edgeContract";
import { onWake, type WakeSource } from "../platform/wake";
import {
  evictRemoteImage,
  extractLocalMediaPath,
  loadRemoteImage,
  peekRemoteImage,
  pinRemoteImage,
} from "./remoteMedia";

export const IMAGE_RETRY_DELAYS_MS = [400, 1200, 3000] as const;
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
  delaysMs?: readonly number[] | undefined;
  wakeSource?: WakeSource | undefined;
  setTimer?: ((fn: () => void, ms: number) => ReturnType<typeof setTimeout>) | undefined;
  clearTimer?: ((id: ReturnType<typeof setTimeout>) => void) | undefined;
  onChange?: ((state: ImageLoadState) => void) | undefined;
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

export function isLocalImageUrl(src: string, origin?: string | null): boolean {
  return isEdgeLocalImageUrl(src, origin);
}

export function isLocalVideoUrl(src: string, origin?: string | null): boolean {
  return isEdgeLocalVideoUrl(src, origin);
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
const IMAGE_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function currentAppOrigin(): string | null {
  if (typeof window === "undefined") return null;
  const loc = (window as { location?: { origin?: string } }).location;
  const origin = loc?.origin;
  return origin && origin !== "null" ? origin : null;
}

function parseHttpUrlAgainstApp(raw: string): {
  normalizedPath: string;
  sameOrigin: boolean;
  crossHostRelative: boolean;
} | null {
  const appOrigin = currentAppOrigin();
  const baseStr = appOrigin ? `${appOrigin.replace(/\/+$/, "")}/` : "http://ren.local/";
  let baseUrl: URL;
  let parsed: URL;
  try {
    baseUrl = new URL(baseStr);
    parsed = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const normalizedPath = resolvePosixPath("/", safeDecode(parsed.pathname));
  const sameOrigin = appOrigin !== null && parsed.origin === baseUrl.origin;
  const crossHostRelative = !/^https?:\/\//i.test(raw) && parsed.origin !== baseUrl.origin;
  return { normalizedPath, sameOrigin, crossHostRelative };
}

function safeLocalImageUrl(filePath: string): string {
  try {
    return localImageUrl(filePath);
  } catch {
    return "";
  }
}

export function resolveImageSrc(href: string, remote = false): string {
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed)) return "";
  const file = parseFileHref(trimmed);
  if (file) {
    if (hasControlChar(file.path)) return "";
    return remote ? "" : safeLocalImageUrl(file.path);
  }
  if (isLocalPath(trimmed)) {
    if (hasControlChar(safeDecode(trimmed))) return "";
    return remote ? "" : safeLocalImageUrl(trimmed);
  }
  if (/^data:/i.test(trimmed)) {
    return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : "";
  }
  if (/^blob:/i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("\\") || trimmed.startsWith("/\\")) return "";
  const isHttp = /^https?:\/\//i.test(trimmed);
  const isProtoRelative = trimmed.startsWith("//");
  if (!isHttp && !isProtoRelative && IMAGE_SCHEME_RE.test(trimmed.replace(/\s+/g, ""))) {
    return "";
  }
  const resolved = parseHttpUrlAgainstApp(trimmed);
  if (!resolved || hasControlChar(resolved.normalizedPath)) return "";
  const targetsAppOrigin =
    resolved.sameOrigin || (!isHttp && !isProtoRelative && !resolved.crossHostRelative);
  if (targetsAppOrigin && isEdgeRoutePathname(resolved.normalizedPath)) {
    if (remote) return "";
    const isExactLocalImage =
      resolved.normalizedPath.toLowerCase() === EDGE_ROUTES.localImage.path &&
      !trimmed.includes("\\") &&
      (isHttp || isProtoRelative || isLocalImageUrl(trimmed));
    return isExactLocalImage ? trimmed : "";
  }
  if (remote) {
    if (resolved.sameOrigin || isLocalImageUrl(trimmed)) return "";
    if (!isHttp && !isProtoRelative && (isAbsoluteFsPath(trimmed) || resolved.crossHostRelative)) {
      return "";
    }
    return trimmed;
  }
  const rawPath = trimmed.split(/[?#]/)[0] ?? "";
  if (hasControlChar(safeDecode(rawPath))) return "";
  return trimmed;
}

export function withImageRetryParam(src: string, attempt: number, origin?: string | null): string {
  if (!src || !Number.isFinite(attempt) || attempt <= 0) return src;
  const parsed = parseLocalImageUrl(src, origin);
  if (!parsed) return src;
  parsed.url.searchParams.set(IMAGE_RETRY_PARAM, String(attempt));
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

const GENERIC_IMAGE_ALT_RE = /^(?:image|attached image)$/i;

export function imageAltDetail(
  alt: string,
  src: string,
  remotePath?: string | null,
): string | null {
  const trimmedAlt = alt.trim();
  const localizedAttachedImage = t("timeline.media.attachedImage").trim().toLowerCase();
  if (
    trimmedAlt &&
    !GENERIC_IMAGE_ALT_RE.test(trimmedAlt) &&
    trimmedAlt.toLowerCase() !== localizedAttachedImage
  ) {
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
      if (delays[0] !== undefined) {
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
      const nextDelay = delays[nextIndex];
      if (nextDelay !== undefined) {
        scheduleRetry(current.attempt + 1, nextDelay);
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
    if (current.retryKind !== "idle") {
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
    if (!isCurrentMount(mountKey) || !img?.getAttribute("src")) return;
    if (!img.complete) return;
    if (img.naturalWidth > 0) {
      syncCached?.();
      ctrl.onLoad();
      setReveal("shown");
    } else {
      handleError(mountKey);
    }
  };

  const [imgEl, setImgEl] = createSignal<HTMLImageElement>();
  let syncImgCallback: ((el: HTMLImageElement) => void) | undefined;

  createEffect(() => {
    const key = imgMountKey();
    const src = displaySrc();
    const el = imgEl();
    if (!key || !src || !el) return;
    const onSync = syncImgCallback;
    syncMountedImg(key, el, onSync ? () => onSync(el) : undefined);
  });

  const imgRef = (onSync?: (el: HTMLImageElement) => void) => (el: HTMLImageElement) => {
    syncImgCallback = onSync;
    setImgEl(el);
    onCleanup(() => {
      if (untrack(imgEl) === el) {
        setImgEl(undefined);
        if (syncImgCallback === onSync) syncImgCallback = undefined;
      }
    });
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
    imgRef,
    retry: () => ctrl.retry(),
  };
}
