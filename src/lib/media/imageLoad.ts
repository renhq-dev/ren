import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import { t } from "../i18n/runtime";
import { fileBaseName } from "../links";
import {
  IMAGE_RETRY_PARAM,
  isLocalImageUrl as isEdgeLocalImageUrl,
  isLocalVideoUrl as isEdgeLocalVideoUrl,
  parseLocalImageUrl,
  stripImageRetryParam,
} from "../platform/edgeContract";
import { onWake, type WakeSource } from "../platform/wake";
import { resolveImageUrl } from "../timeline/imageUrl";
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

export function isLocalImageUrl(src: string, origin?: string | null): boolean {
  return isEdgeLocalImageUrl(src, origin);
}

export function isLocalVideoUrl(src: string, origin?: string | null): boolean {
  return isEdgeLocalVideoUrl(src, origin);
}

export function resolveImageSrc(href: string, remote = false): string {
  return resolveImageUrl(href, {
    remote,
    allowBlob: true,
    allowCrossOriginEdgePaths: true,
  });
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

export interface CreateImageLoadInput {
  src: () => string;
  remotePath?: () => string | null | undefined;
  hostId?: () => string | null | undefined;
  readFile?: () => RenDaemonClient["readFile"] | null | undefined;
  connected?: () => boolean;
  allowBlob?: () => boolean;
  delaysMs?: readonly number[];
  wakeSource?: WakeSource;
}

export function createImageLoad(input: CreateImageLoadInput) {
  const delays = input.delaysMs ?? IMAGE_RETRY_DELAYS_MS;
  const wakeSource = input.wakeSource ?? onWake;

  const [state, setState] = createSignal<ImageLoadState>({
    status: "loading",
    attempt: 0,
    reloadKey: 0,
  });
  const [reveal, setReveal] = createSignal<ImageReveal>("pending");
  const [blobSrc, setBlobSrc] = createSignal<string | null>(null);

  let timerId: ReturnType<typeof setTimeout> | null = null;
  let unbindWake: (() => void) | null = null;
  let disposed = false;

  const stopTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const stopWake = () => {
    if (unbindWake) {
      unbindWake();
      unbindWake = null;
    }
  };

  const triggerRecovery = () => {
    if (disposed) return;
    const current = untrack(state);
    if (current.status === "retrying" && current.scheduled) {
      stopTimer();
      setState({
        status: "retrying",
        attempt: current.attempt,
        reloadKey: current.reloadKey + 1,
        scheduled: false,
      });
      return;
    }
    if (current.status === "error" && current.retryKind === "idle") {
      setState({
        status: "error",
        attempt: current.attempt + 1,
        reloadKey: current.reloadKey + 1,
        retryKind: "auto",
      });
    }
  };

  const ensureWake = () => {
    if (disposed || unbindWake) return;
    unbindWake = wakeSource(triggerRecovery);
  };

  const scheduleRetry = (attempt: number, delayMs: number) => {
    stopTimer();
    ensureWake();
    const current = untrack(state);
    setState({
      status: "retrying",
      attempt,
      reloadKey: current.reloadKey,
      scheduled: true,
    });
    timerId = setTimeout(() => {
      timerId = null;
      const latest = untrack(state);
      if (disposed || latest.status !== "retrying" || !latest.scheduled) return;
      setState({
        status: "retrying",
        attempt: latest.attempt,
        reloadKey: latest.reloadKey + 1,
        scheduled: false,
      });
    }, delayMs);
  };

  const markLoaded = () => {
    if (disposed) return;
    const current = untrack(state);
    if (current.status === "loaded") return;
    stopTimer();
    stopWake();
    setState({ status: "loaded", attempt: current.attempt, reloadKey: current.reloadKey });
  };

  const markError = () => {
    if (disposed) return;
    const current = untrack(state);
    if (current.status === "loaded") return;
    if (current.status === "loading") {
      if (delays[0] !== undefined) {
        scheduleRetry(1, delays[0]);
      } else {
        ensureWake();
        setState({ status: "error", attempt: 0, reloadKey: current.reloadKey, retryKind: "idle" });
      }
      return;
    }
    if (current.status === "retrying") {
      if (current.scheduled) return;
      const nextDelay = delays[current.attempt];
      if (nextDelay !== undefined) {
        scheduleRetry(current.attempt + 1, nextDelay);
      } else {
        ensureWake();
        setState({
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
      setState({
        status: "error",
        attempt: current.attempt,
        reloadKey: current.reloadKey,
        retryKind: "idle",
      });
    }
  };

  const retry = () => {
    if (disposed) return;
    const current = untrack(state);
    if (current.status === "loaded") return;
    if (current.status === "error") {
      if (current.retryKind === "manual") return;
      stopTimer();
      ensureWake();
      if (current.retryKind === "auto") {
        setState({
          status: "error",
          attempt: current.attempt,
          reloadKey: current.reloadKey,
          retryKind: "manual",
        });
        return;
      }
      setState({
        status: "error",
        attempt: current.attempt + 1,
        reloadKey: current.reloadKey + 1,
        retryKind: "manual",
      });
      return;
    }
    if (current.status === "retrying" && current.scheduled) {
      stopTimer();
      setState({
        status: "retrying",
        attempt: current.attempt,
        reloadKey: current.reloadKey + 1,
        scheduled: false,
      });
    }
  };

  const reset = () => {
    if (disposed) return;
    stopTimer();
    stopWake();
    setState({ status: "loading", attempt: 0, reloadKey: 0 });
  };

  onCleanup(() => {
    disposed = true;
    stopTimer();
    stopWake();
  });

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
    const resolved = resolveImageUrl(raw, {
      remote: Boolean(host),
      allowBlob: Boolean(input.allowBlob?.()),
      allowCrossOriginEdgePaths: true,
    });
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
        reset();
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
          if (alive) markError();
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
        if (alive) markError();
      });
      onCleanup(() => {
        alive = false;
      });
      return;
    }

    let alive = true;
    void loadRemoteImage(host, path, reader).then((url) => {
      if (!alive) return;
      if (url) setBlobSrc(url);
      else markError();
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
        if (ready) triggerRecovery();
      },
      { defer: true },
    ),
  );

  const isConnected = createMemo(() => input.connected?.() ?? true);
  createEffect(
    on(
      isConnected,
      (online) => {
        if (online) triggerRecovery();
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
    markLoaded();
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
    markError();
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
      markLoaded();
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
    imgRef,
    retry,
  };
}
