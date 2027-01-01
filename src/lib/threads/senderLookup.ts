import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { createByteLru } from "../byteLru";
import type { Thread } from "../daemon/domain";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { hostIdFromKey, senderThreadKey } from "../daemon/hostRef";
import { browserStorage, readStoredJson, writeStoredJson } from "../platform/browserStorage";
import { isRecord } from "@ren/protocol/ren/records";
import type { TimelineItem } from "../timeline/timeline";

const STORAGE_KEY = "ren.senderModels.v1";
const MAX_SENDERS = 512;
const MAX_PRELOADS = 16;

interface SenderModel {
  title?: string;
  model?: string;
  provider?: string;
}

export type SenderLookupClient = Pick<RoutedRenDaemonClient, "fetchAgent">;

type LiveThread = Pick<Thread, "id" | "title" | "model" | "provider">;

const EMPTY_THREADS: readonly LiveThread[] = [];
const threadIndexes = new WeakMap<readonly LiveThread[], Map<string, LiveThread>>();

function findLiveThread(threads: readonly LiveThread[], senderId: string): LiveThread | undefined {
  if (threads.length === 0) return undefined;
  if (threads.length === 1) {
    const only = threads[0];
    return only?.id === senderId ? only : undefined;
  }
  let byId = threadIndexes.get(threads);
  if (!byId) {
    byId = new Map();
    for (const thread of threads) {
      const id = thread.id;
      if (!byId.has(id)) byId.set(id, thread);
    }
    threadIndexes.set(threads, byId);
  }
  return byId.get(senderId);
}

function toSenderModel(thread: Omit<LiveThread, "id">): SenderModel {
  const title = thread.title?.trim() || undefined;
  const model = thread.model ?? undefined;
  const provider = thread.provider || undefined;
  return {
    ...(title !== undefined ? { title } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(provider !== undefined ? { provider } : {}),
  };
}

function sameSenderModel(a: SenderModel | null, b: SenderModel | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.title === b.title && a.model === b.model && a.provider === b.provider;
}

function sameLiveThread(a: LiveThread | undefined, b: LiveThread | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    (a.title?.trim() || undefined) === (b.title?.trim() || undefined) &&
    (a.model ?? undefined) === (b.model ?? undefined) &&
    (a.provider || undefined) === (b.provider || undefined)
  );
}

export function createSenderLookup(storage: Pick<Storage, "getItem" | "setItem"> | null = null) {
  const resolved = createByteLru<SenderModel>({ maxEntries: MAX_SENDERS });
  const stored = readStoredJson(STORAGE_KEY, storage);
  if (Array.isArray(stored)) {
    for (const pair of stored.slice(-MAX_SENDERS)) {
      if (!Array.isArray(pair)) continue;
      const key: unknown = pair[0];
      const value: unknown = pair[1];
      if (typeof key !== "string" || !isRecord(value)) continue;
      const entry = toSenderModel({
        title: typeof value.title === "string" ? value.title : null,
        model: typeof value.model === "string" ? value.model : null,
        provider: typeof value.provider === "string" ? value.provider : "",
      });
      if (entry.model || entry.provider) resolved.set(key, entry);
    }
  }

  let pendingWrite = false;
  const seed = (key: string, thread: Omit<LiveThread, "id">) => {
    const model = toSenderModel(thread);
    const previous = resolved.peek(key);
    if (previous && sameSenderModel(previous, model)) return previous;
    resolved.set(key, model);
    if (storage && !pendingWrite) {
      pendingWrite = true;
      queueMicrotask(() => {
        pendingWrite = false;
        writeStoredJson(STORAGE_KEY, resolved.entries(), storage);
      });
    }
    return model;
  };

  const createCache = () => ({
    missing: createByteLru<true>({ maxEntries: MAX_SENDERS }),
    failed: createByteLru<true>({ maxEntries: MAX_SENDERS }),
    inflight: new Map<string, Promise<SenderModel | null>>(),
  });
  const caches = new WeakMap<SenderLookupClient, ReturnType<typeof createCache>>();
  const [generation, setGeneration] = createSignal(0);

  const scoped = (client: SenderLookupClient) => {
    let cache = caches.get(client);
    if (!cache) {
      cache = createCache();
      caches.set(client, cache);
    }
    return cache;
  };

  const peek = (
    client: SenderLookupClient | null | undefined,
    senderId: string,
    threads: readonly LiveThread[],
  ): SenderModel | null | undefined => {
    const live = findLiveThread(threads, senderId);
    if (live) return seed(senderId, live);
    const known = resolved.get(senderId);
    if (known || !client) return known;
    const cache = caches.get(client);
    return cache?.failed.get(senderId) || cache?.missing.get(senderId) ? null : undefined;
  };

  const resolve = (
    client: SenderLookupClient,
    senderId: string,
    threads: readonly LiveThread[],
  ): Promise<SenderModel | null> => {
    const known = peek(client, senderId, threads);
    if (known !== undefined) return Promise.resolve(known);
    const { inflight: pending, missing, failed } = scoped(client);
    const existing = pending.get(senderId);
    if (existing) return existing;
    const request = client.fetchAgent({ agentId: senderId }).then(
      (result) => {
        pending.delete(senderId);
        const current = resolved.get(senderId);
        if (current) return current;
        if (result) return seed(senderId, result.agent);
        missing.set(senderId, true);
        return null;
      },
      () => {
        pending.delete(senderId);
        failed.set(senderId, true);
        return null;
      },
    );
    pending.set(senderId, request);
    return request;
  };

  const preload = (
    client: SenderLookupClient,
    items: readonly TimelineItem[],
    threadId: string,
    primaryHostId: string | null,
    threads: readonly LiveThread[],
  ) => {
    const owner = hostIdFromKey(threadId);
    const pending = scoped(client).inflight;
    for (let i = items.length - 1; i >= 0 && pending.size < MAX_PRELOADS; i--) {
      const item = items[i];
      const message = item?.type === "tool_call" && item.threadMessage;
      if (!message) continue;
      const key = senderThreadKey(message, owner, primaryHostId);
      if (key && !pending.has(key) && peek(client, key, threads) === undefined) {
        void resolve(client, key, threads);
      }
    }
  };

  const reconnected = (client: SenderLookupClient) => {
    const failed = caches.get(client)?.failed;
    if (!failed?.size) return;
    failed.clear();
    setGeneration((n) => n + 1);
  };

  return { peek, resolve, seed, preload, reconnected, generation };
}

export const senderLookup = createSenderLookup(browserStorage());

export function createSenderModel(
  client: Accessor<SenderLookupClient | null | undefined>,
  senderId: Accessor<string | null | undefined>,
  threads: Accessor<readonly LiveThread[]>,
  lookup = senderLookup,
): Accessor<SenderModel | null> {
  const [tick, setTick] = createSignal(0);
  const liveThread = createMemo(
    () => {
      const id = senderId();
      return id ? findLiveThread(threads(), id) : undefined;
    },
    { equals: sameLiveThread },
  );
  createEffect(
    () => {
      lookup.generation();
      const id = senderId();
      const current = client();
      if (!id || !current) return undefined;
      const live = liveThread();
      const liveThreads = live ? [live] : EMPTY_THREADS;
      if (lookup.peek(current, id, liveThreads) !== undefined) return undefined;
      return { current, id, liveThreads };
    },
    (request) => {
      if (!request) return undefined;
      const { current, id, liveThreads } = request;
      let active = true;
      void lookup.resolve(current, id, liveThreads).then(() => {
        if (active) setTick((n) => n + 1);
      });
      return () => {
        active = false;
      };
    },
  );
  return createMemo(
    () => {
      tick();
      const id = senderId();
      if (!id) return null;
      const live = liveThread();
      const found = lookup.peek(client(), id, live ? [live] : EMPTY_THREADS);
      return found && (found.model || found.provider) ? found : null;
    },
    { equals: sameSenderModel },
  );
}
