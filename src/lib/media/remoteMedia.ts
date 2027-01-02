import { createByteLru } from "../byteLru";
import { fileBaseName, fileDirName, isAbsoluteFsPath, parseFileHref } from "../links";
import type { RenDaemonClient } from "../daemon/daemon";

export const MAX_REMOTE_IMAGE_BYTES = 8 * 1024 * 1024;
export const REMOTE_IMAGE_CACHE_MAX_BYTES = 24 * 1024 * 1024;
export const MAX_CONCURRENT_PREVIEW_READS = 4;
const PREVIEW_TIMEOUT_MS = 20_000;
const REMOTE_IMAGE_CACHE_LIMIT = 64;

export interface PreviewReadOptions {
  signal?: AbortSignal | undefined;
}

type PreviewReadResult = Awaited<ReturnType<RenDaemonClient["readFile"]>>;

interface QueuedPreviewRead {
  cwd: string;
  file: string;
  maxBytes: number;
  signal: AbortSignal | undefined;
  resolve: (result: PreviewReadResult) => void;
  reject: (reason: unknown) => void;
  detachAbort: () => void;
}

interface PreviewReadQueue {
  active: number;
  pending: QueuedPreviewRead[];
}

const previewQueues = new WeakMap<RenDaemonClient["readFile"], PreviewReadQueue>();

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("", "AbortError");
  }
  const error = new Error();
  error.name = "AbortError";
  return error;
}

function getPreviewQueue(reader: RenDaemonClient["readFile"]): PreviewReadQueue {
  let queue = previewQueues.get(reader);
  if (!queue) {
    queue = { active: 0, pending: [] };
    previewQueues.set(reader, queue);
  }
  return queue;
}

async function runPreviewTask(
  reader: RenDaemonClient["readFile"],
  queue: PreviewReadQueue,
  task: QueuedPreviewRead,
): Promise<void> {
  try {
    const result = await reader(task.cwd, task.file, undefined, task.maxBytes, PREVIEW_TIMEOUT_MS);
    task.detachAbort();
    queue.active--;
    drainPreviewQueue(reader, queue);
    task.resolve(result);
  } catch (err: unknown) {
    task.detachAbort();
    queue.active--;
    drainPreviewQueue(reader, queue);
    task.reject(err);
  }
}

function drainPreviewQueue(reader: RenDaemonClient["readFile"], queue: PreviewReadQueue): void {
  while (queue.active < MAX_CONCURRENT_PREVIEW_READS) {
    const task = queue.pending.shift();
    if (!task) return;
    if (task.signal?.aborted) {
      task.detachAbort();
      task.reject(createAbortError());
      continue;
    }
    queue.active++;
    void runPreviewTask(reader, queue, task);
  }
}

export function readPreviewFile(
  reader: RenDaemonClient["readFile"],
  path: string,
  maxBytes: number,
  options?: PreviewReadOptions,
): Promise<PreviewReadResult> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  const root = isAbsoluteFsPath(path) ? "/" : /^[a-z]:[\\/]/i.exec(path)?.[0];
  const cwd = root ?? fileDirName(path);
  const file = root ? path : fileBaseName(path);
  const queue = getPreviewQueue(reader);

  return new Promise<PreviewReadResult>((resolve, reject) => {
    let onAbort: (() => void) | null = null;
    const detachAbort = () => {
      if (onAbort && signal) {
        signal.removeEventListener("abort", onAbort);
        onAbort = null;
      }
    };
    const task: QueuedPreviewRead = {
      cwd,
      file,
      maxBytes,
      signal,
      resolve,
      reject,
      detachAbort,
    };
    if (signal) {
      onAbort = () => {
        onAbort = null;
        const index = queue.pending.indexOf(task);
        if (index !== -1) queue.pending.splice(index, 1);
        reject(createAbortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    queue.pending.push(task);
    drainPreviewQueue(reader, queue);
  });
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

interface InflightImageLoad {
  promise: Promise<string | null>;
  controller: AbortController;
  waiters: number;
}

const inflight = new Map<string, InflightImageLoad>();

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
}

export function loadRemoteImage(
  hostId: string,
  path: string,
  readFile: RenDaemonClient["readFile"] | null | undefined,
  options?: PreviewReadOptions,
): Promise<string | null> {
  const cached = peekRemoteImage(hostId, path);
  if (cached) return Promise.resolve(cached);
  const signal = options?.signal;
  if (signal?.aborted) return Promise.resolve(null);
  if (!readFile || !path) return Promise.resolve(null);
  const key = remoteImageKey(hostId, path);
  let entry = inflight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: InflightImageLoad = {
      controller,
      waiters: 0,
      promise: Promise.resolve(null),
    };
    created.promise = readPreviewFile(readFile, path, MAX_REMOTE_IMAGE_BYTES, {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || result.kind !== "image") return null;
        const size = result.bytes.byteLength;
        if (size > REMOTE_IMAGE_CACHE_MAX_BYTES) return null;
        const url = URL.createObjectURL(mediaBlob(result));
        if (!cache.set(key, { url, bytes: size })) {
          if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
          return null;
        }
        urlToKey.set(url, key);
        return url;
      })
      .catch(() => null)
      .finally(() => {
        if (inflight.get(key) === created) inflight.delete(key);
      });
    inflight.set(key, created);
    entry = created;
  }
  entry.waiters++;
  if (!signal) return entry.promise;
  const activeEntry = entry;
  return new Promise<string | null>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      activeEntry.waiters--;
      if (activeEntry.waiters <= 0) {
        if (inflight.get(key) === activeEntry) inflight.delete(key);
        activeEntry.controller.abort();
      }
      resolve(null);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void activeEntry.promise.then((url) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(url);
    });
  });
}

export function remoteImageCacheStats(): { entries: number; bytes: number } {
  return { entries: cache.size, bytes: cache.bytes };
}

export function clearRemoteImageCache(): void {
  for (const entry of inflight.values()) entry.controller.abort();
  inflight.clear();
  cache.clear();
  urlToKey.clear();
}
