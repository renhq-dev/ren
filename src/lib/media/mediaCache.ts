import { readStoredJson, writeStoredJson } from "../platform/browserStorage";

export interface ImageDims {
  w: number;
  h: number;
}

const IMAGE_STORAGE_KEY = "ren.imageDims.v1";
const MAX_CACHE_ENTRIES = 200;

let imageCache: Map<string, ImageDims> | null = null;
let persistTimer = 0;

function isEphemeralImageSrc(src: string): boolean {
  return src.startsWith("data:") || src.startsWith("blob:");
}

function readStorageMap<T>(key: string, skipEphemeralKeys = false): Map<string, T> {
  const map = new Map<string, T>();
  const parsed = readStoredJson(key);
  if (!Array.isArray(parsed)) return map;
  for (const entry of parsed.slice(-MAX_CACHE_ENTRIES)) {
    if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string") {
      if (skipEphemeralKeys && isEphemeralImageSrc(entry[0])) continue;
      map.set(entry[0], entry[1] as T);
    }
  }
  return map;
}

function flushPersist() {
  persistTimer = 0;
  if (imageCache) writeStoredJson(IMAGE_STORAGE_KEY, Array.from(imageCache.entries()));
}

function schedulePersist() {
  if (typeof window === "undefined" || persistTimer) return;
  persistTimer = window.setTimeout(flushPersist, 250);
}

function ensureImageCache(): Map<string, ImageDims> {
  if (!imageCache) imageCache = readStorageMap<ImageDims>(IMAGE_STORAGE_KEY, true);
  return imageCache;
}

function setLru<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function getCachedImageDims(src: string): ImageDims | null {
  if (!src || isEphemeralImageSrc(src)) return null;
  const d = ensureImageCache().get(src);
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
  const map = ensureImageCache();
  const existing = map.get(src);
  if (existing?.w === w && existing.h === h) return;
  setLru(map, src, { w: Math.round(w), h: Math.round(h) });
  schedulePersist();
}

export function forgetCachedImageDims(src: string): void {
  if (!src || isEphemeralImageSrc(src)) return;
  const map = ensureImageCache();
  if (!map.delete(src)) return;
  schedulePersist();
}

export function resetMediaCachesForTest(): void {
  imageCache = null;
  if (persistTimer && typeof window !== "undefined") {
    window.clearTimeout(persistTimer);
  }
  persistTimer = 0;
}
