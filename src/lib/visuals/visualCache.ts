import { createCachePins } from "../timeline/cachePins";

export function visualCacheKey(path: string, hostId?: string | null): string {
  return hostId ? `${hostId}\0${path}` : path;
}

const pins = createCachePins();

export function pinVisual({ path, hostId }: { path: string; hostId?: string | null }) {
  return pins.pin(visualCacheKey(path, hostId));
}

interface RegisteredVisualCache {
  trim: (keep: (key: string) => boolean) => void;
  peek?: (path: string, hostId?: string | null) => { kind: "hit" | "failed" | "miss" };
}

let cache: RegisteredVisualCache | undefined;

export function registerVisualCache(docs: RegisteredVisualCache) {
  cache = docs;
}

export function isVisualCached(path: string, hostId?: string | null): boolean {
  if (!cache?.peek) return true;
  return cache.peek(path, hostId).kind !== "miss";
}

export function trimVisualCache() {
  cache?.trim(pins.has);
}
