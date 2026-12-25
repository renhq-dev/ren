interface ByteLruOptions<V> {
  maxBytes?: number;
  maxEntries?: number;
  sizeOf?: (value: V, key: string) => number;
  onEvict?: (key: string, value: V) => void;
  isPinned?: (key: string, value: V) => boolean;
}

export interface ByteLru<V> {
  readonly maxBytes: number;
  readonly maxEntries: number;
  readonly size: number;
  readonly bytes: number;
  get(key: string): V | undefined;
  peek(key: string): V | undefined;
  has(key: string): boolean;
  set(key: string, value: V, size?: number): boolean;
  delete(key: string): boolean;
  clear(): void;
  entries(): [string, V][];
  trim(targetBytes: number, keep?: (key: string) => boolean): number;
  prune(): number;
  evictAll(): number;
}

interface ByteLruEntry<V> {
  value: V;
  bytes: number;
}

function normalizeBytes(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

const zeroSize = () => 0;

export function createByteLru<V>(options: ByteLruOptions<V>): ByteLru<V> {
  const maxBytes = normalizeLimit(options.maxBytes, Number.POSITIVE_INFINITY);
  const maxEntries = normalizeLimit(options.maxEntries, Number.POSITIVE_INFINITY);
  const sizeOf = options.sizeOf ?? zeroSize;
  const { onEvict, isPinned } = options;
  const entries = new Map<string, ByteLruEntry<V>>();
  let totalBytes = 0;

  const removeEntry = (key: string, entry: ByteLruEntry<V>, notify: boolean): void => {
    entries.delete(key);
    totalBytes -= entry.bytes;
    if (totalBytes < 0) totalBytes = 0;
    if (notify) onEvict?.(key, entry.value);
  };

  const evictUntil = (
    byteLimit: number,
    entryLimit: number,
    keep?: (key: string) => boolean,
  ): number => {
    let evicted = 0;
    for (const [key, entry] of entries) {
      if (totalBytes <= byteLimit && entries.size <= entryLimit) break;
      if (keep?.(key) || isPinned?.(key, entry.value)) continue;
      removeEntry(key, entry, true);
      evicted++;
    }
    return evicted;
  };

  return {
    maxBytes,
    maxEntries,
    get size() {
      return entries.size;
    },
    get bytes() {
      return totalBytes;
    },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    peek(key) {
      return entries.get(key)?.value;
    },
    has(key) {
      return entries.has(key);
    },
    set(key, value, explicitSize) {
      const entryBytes = normalizeBytes(explicitSize ?? sizeOf(value, key));
      const existing = entries.get(key);
      if (existing) {
        removeEntry(key, existing, existing.value !== value);
      }
      if (maxBytes <= 0 || maxEntries <= 0 || entryBytes > maxBytes) {
        return false;
      }
      entries.set(key, { value, bytes: entryBytes });
      totalBytes += entryBytes;
      evictUntil(maxBytes, maxEntries, (candidate) => candidate === key);
      return true;
    },
    delete(key) {
      const entry = entries.get(key);
      if (!entry) return false;
      removeEntry(key, entry, true);
      return true;
    },
    clear() {
      if (entries.size === 0) return;
      const snapshot = Array.from(entries.entries());
      entries.clear();
      totalBytes = 0;
      if (onEvict) {
        for (const [key, entry] of snapshot) {
          onEvict(key, entry.value);
        }
      }
    },
    entries() {
      return Array.from(entries, ([key, entry]) => [key, entry.value]);
    },
    trim(targetBytes, keep) {
      return evictUntil(normalizeBytes(targetBytes), Number.POSITIVE_INFINITY, keep);
    },
    prune() {
      return evictUntil(maxBytes, maxEntries);
    },
    evictAll() {
      return evictUntil(0, 0);
    },
  };
}
