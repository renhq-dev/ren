import { asRecord } from "@ren/protocol/ren/records";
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

function readImageCache(): ByteLru<ImageDims> {
  const lru = createByteLru<ImageDims>({ maxEntries: MAX_CACHE_ENTRIES });
  const parsed = readStoredJson(IMAGE_STORAGE_KEY);
  if (!Array.isArray(parsed)) return lru;
  for (const entry of parsed.slice(-MAX_CACHE_ENTRIES)) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const src: unknown = entry[0];
    if (typeof src !== "string" || !src || isEphemeralImageSrc(src)) continue;
    const { w, h } = asRecord(entry[1]) ?? {};
    if (typeof w === "number" && typeof h === "number" && validDims(w, h)) lru.set(src, { w, h });
  }
  return lru;
}

function validDims(w: number, h: number): boolean {
  return Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0;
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
  if (!imageCache) imageCache = readImageCache();
  return imageCache;
}

export function getCachedImageDims(src: string): ImageDims | null {
  if (!src || isEphemeralImageSrc(src)) return null;
  return ensureImageCache().peek(src) ?? null;
}

export function setCachedImageDims(src: string, width: number, height: number): void {
  const w = Math.round(width);
  const h = Math.round(height);
  if (!src || isEphemeralImageSrc(src) || !validDims(w, h)) return;
  const cache = ensureImageCache();
  const existing = cache.peek(src);
  if (existing?.w === w && existing.h === h) return;
  cache.set(src, { w, h });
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
