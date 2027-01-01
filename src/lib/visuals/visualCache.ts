import { createCachePins } from "../timeline/cachePins";

export function visualCacheKey(path: string, hostId?: string | null): string {
  return hostId ? `${hostId}\0${path}` : path;
}

const pins = createCachePins();

export function pinVisual({ path, hostId }: { path: string; hostId?: string | null }) {
  return pins.pin(visualCacheKey(path, hostId));
}

let cache: { trim: (keep: (key: string) => boolean) => void } | undefined;

export function registerVisualCache(docs: NonNullable<typeof cache>) {
  cache = docs;
}

export function trimVisualCache() {
  cache?.trim(pins.has);
}
