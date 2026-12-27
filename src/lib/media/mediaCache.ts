import { createByteLru, type ByteLru } from "../byteLru";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import type { ImageDims } from "../timeline/imageErrorLayout";

export type { ImageDims };

const IMAGE_STORAGE_KEY = "ren.imageDims.v1";
const MAX_CACHE_ENTRIES = 200;

let imageCache: ByteLru<ImageDims> | null = null;
let persistTimer = 0;

function isEphemeralImageSrc(src: string): boolean {
  return src.startsWith("data:") || src.startsWith("blob:");
}

function readStorageLru<T>(key: string, skipEphemeralKeys = false): ByteLru<T> {
  const lru = createByteLru<T>({ maxEntries: MAX_CACHE_ENTRIES });
  const parsed = readStoredJson(key);
  if (!Array.isArray(parsed)) return lru;
  for (const entry of parsed.slice(-MAX_CACHE_ENTRIES)) {
    if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string") {
      if (skipEphemeralKeys && isEphemeralImageSrc(entry[0])) continue;
      lru.set(entry[0], entry[1] as T);
    }
  }
  return lru;
}

function flushPersist() {
  persistTimer = 0;
  if (imageCache) writeStoredJson(IMAGE_STORAGE_KEY, imageCache.entries());
}

function schedulePersist() {
  if (typeof window === "undefined" || persistTimer) return;
  persistTimer = window.setTimeout(flushPersist, 250);
}

function ensureImageCache(): ByteLru<ImageDims> {
  if (!imageCache) imageCache = readStorageLru<ImageDims>(IMAGE_STORAGE_KEY, true);
  return imageCache;
}

export function getCachedImageDims(src: string): ImageDims | null {
  if (!src || isEphemeralImageSrc(src)) return null;
  const d = ensureImageCache().peek(src);
  if (!d || typeof d.w !== "number" || typeof d.h !== "number" || d.w <= 0 || d.h <= 0) {
    return null;
  }
  return d;
}

export function setCachedImageDims(src: string, w: number, h: number): void {
  if (
    !src ||
    isEphemeralImageSrc(src) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0 ||
    h <= 0
  ) {
    return;
  }
  const cache = ensureImageCache();
  const existing = cache.peek(src);
  if (existing?.w === w && existing.h === h) return;
  cache.set(src, { w: Math.round(w), h: Math.round(h) });
  schedulePersist();
}

export function forgetCachedImageDims(src: string): void {
  if (!src || isEphemeralImageSrc(src)) return;
  if (!ensureImageCache().delete(src)) return;
  schedulePersist();
}

export function resetMediaCachesForTest(): void {
  imageCache = null;
  if (persistTimer && typeof window !== "undefined") {
    window.clearTimeout(persistTimer);
  }
  persistTimer = 0;
}
