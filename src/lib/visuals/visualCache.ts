export function visualCacheKey(path: string, hostId?: string | null): string {
  return hostId ? `${hostId}\0${path}` : path;
}

interface RegisteredVisualCache {
  peek: (path: string, hostId?: string | null) => { kind: "hit" | "failed" | "miss" };
}

let cache: RegisteredVisualCache | undefined;

export function registerVisualCache(docs: RegisteredVisualCache) {
  cache = docs;
}

export function isVisualCached(path: string, hostId?: string | null): boolean {
  if (!cache) return true;
  return cache.peek(path, hostId).kind !== "miss";
}
