import { createByteLru } from "../byteLru";
import { fileBaseName, fileDirName, isAbsoluteFsPath, parseFileHref } from "../links";
import { onVisibilityChange } from "../platform/wake";
import type { RenDaemonClient } from "../daemon/daemon";

export const MAX_REMOTE_IMAGE_BYTES = 8 * 1024 * 1024;
export const REMOTE_IMAGE_CACHE_MAX_BYTES = 24 * 1024 * 1024;
export const REMOTE_IMAGE_BG_TRIM_DELAY_MS = 15_000;
const REMOTE_IMAGE_BG_TRIM_RATIO = 0.5;
const PREVIEW_TIMEOUT_MS = 20_000;
const REMOTE_IMAGE_CACHE_LIMIT = 64;

export function readPreviewFile(
  reader: RenDaemonClient["readFile"],
  path: string,
  maxBytes: number,
) {
  const root = isAbsoluteFsPath(path) ? "/" : /^[a-z]:[\\/]/i.exec(path)?.[0];
  const cwd = root ?? fileDirName(path);
  return reader(cwd, root ? path : fileBaseName(path), undefined, maxBytes, PREVIEW_TIMEOUT_MS);
}

export function mediaBlob({ bytes, mime }: { bytes: Uint8Array; mime: string }): Blob {
  const data =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : bytes.slice();
  return new Blob([data], { type: mime });
}

interface RemoteImageEntry {
  url: string;
  bytes: number;
}

const pinnedCounts = new Map<string, number>();
const urlToKey = new Map<string, string>();

const cache = createByteLru<RemoteImageEntry>({
  maxBytes: REMOTE_IMAGE_CACHE_MAX_BYTES,
  maxEntries: REMOTE_IMAGE_CACHE_LIMIT,
  sizeOf: (entry) => entry.bytes,
  isPinned: (key) => (pinnedCounts.get(key) ?? 0) > 0,
  onEvict: (_key, entry) => {
    if (urlToKey.get(entry.url) === _key) urlToKey.delete(entry.url);
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(entry.url);
    }
  },
});

const inflight = new Map<string, Promise<string | null>>();

let bgTrimTimer: ReturnType<typeof setTimeout> | null = null;
let stopBgVisibility: (() => void) | null = null;

function cancelBgTrimTimer(): void {
  if (bgTrimTimer === null) return;
  clearTimeout(bgTrimTimer);
  bgTrimTimer = null;
}

function stopBgTrim(): void {
  cancelBgTrimTimer();
  if (!stopBgVisibility) return;
  stopBgVisibility();
  stopBgVisibility = null;
}

function scheduleBgTrim(): void {
  if (bgTrimTimer !== null || cache.size === 0) return;
  bgTrimTimer = setTimeout(() => {
    bgTrimTimer = null;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      cache.trim(Math.floor(REMOTE_IMAGE_CACHE_MAX_BYTES * REMOTE_IMAGE_BG_TRIM_RATIO));
      if (cache.size === 0) stopBgTrim();
    }
  }, REMOTE_IMAGE_BG_TRIM_DELAY_MS);
}

function ensureBgTrim(): void {
  if (typeof document === "undefined") return;
  if (!stopBgVisibility) {
    stopBgVisibility = onVisibilityChange((hidden) => {
      if (!hidden) {
        cancelBgTrimTimer();
        return;
      }
      scheduleBgTrim();
    });
  }
  if (document.visibilityState === "hidden") scheduleBgTrim();
}

export function extractLocalMediaPath(href: string): string | null {
  const file = parseFileHref(href);
  if (file) return file.path;
  if (isAbsoluteFsPath(href)) return href;
  return null;
}

function remoteImageKey(hostId: string, path: string): string {
  return `${hostId}\0${path}`;
}

function pinRemoteImageKey(key: string): () => void {
  pinnedCounts.set(key, (pinnedCounts.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (pinnedCounts.get(key) ?? 0) - 1;
    if (next <= 0) {
      pinnedCounts.delete(key);
      cache.prune();
    } else {
      pinnedCounts.set(key, next);
    }
  };
}

export function pinRemoteImage(hostId: string, path: string): () => void {
  if (!hostId || !path) return () => {};
  return pinRemoteImageKey(remoteImageKey(hostId, path));
}

export function pinRemoteImageUrl(url: string): () => void {
  if (!url) return () => {};
  const key = urlToKey.get(url);
  if (!key) return () => {};
  return pinRemoteImageKey(key);
}

export function peekRemoteImage(hostId: string, path: string): string | null {
  return cache.get(remoteImageKey(hostId, path))?.url ?? null;
}

export function evictRemoteImage(hostId: string, path: string, expectedUrl?: string): void {
  if (!hostId || !path) return;
  const key = remoteImageKey(hostId, path);
  const existing = cache.peek(key);
  if (!existing) return;
  if (expectedUrl && existing.url !== expectedUrl) return;
  cache.delete(key);
  if (cache.size === 0) stopBgTrim();
}

export function loadRemoteImage(
  hostId: string,
  path: string,
  readFile: RenDaemonClient["readFile"] | null | undefined,
): Promise<string | null> {
  const cached = peekRemoteImage(hostId, path);
  if (cached) return Promise.resolve(cached);
  if (!readFile || !path) return Promise.resolve(null);
  const key = remoteImageKey(hostId, path);
  const existing = inflight.get(key);
  if (existing) return existing;
  const promise = readPreviewFile(readFile, path, MAX_REMOTE_IMAGE_BYTES)
    .then((result) => {
      if (result.kind !== "image") return null;
      const size = result.bytes.byteLength;
      if (size > REMOTE_IMAGE_CACHE_MAX_BYTES) return null;
      const url = URL.createObjectURL(mediaBlob(result));
      if (!cache.set(key, { url, bytes: size })) {
        if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
        return null;
      }
      urlToKey.set(url, key);
      ensureBgTrim();
      return url;
    })
    .catch(() => null)
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

export function trimRemoteImageCache(targetBytes: number): number {
  return cache.trim(targetBytes);
}

export function remoteImageCacheStats(): { entries: number; bytes: number } {
  return { entries: cache.size, bytes: cache.bytes };
}

export function clearRemoteImageCache(): void {
  stopBgTrim();
  cache.clear();
  urlToKey.clear();
  inflight.clear();
}
