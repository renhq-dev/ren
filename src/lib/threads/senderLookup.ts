import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { RenDaemonClient } from "../daemon/daemon";

interface SenderModel {
  title?: string;
  model?: string;
  provider?: string;
}

export type SenderLookupClient = Pick<RenDaemonClient, "fetchAgent">;

type LiveThread = Pick<RenAgent, "id" | "title" | "model" | "provider">;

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

function toSenderModel(thread: Pick<RenAgent, "title" | "model" | "provider">): SenderModel {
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

export function createSenderLookup() {
  const resolved = new WeakMap<SenderLookupClient, Map<string, SenderModel | null>>();
  const inflight = new WeakMap<SenderLookupClient, Map<string, Promise<SenderModel | null>>>();
  const failed = new WeakMap<SenderLookupClient, Set<string>>();
  const [generation, setGeneration] = createSignal(0);

  const scoped = <T>(
    maps: WeakMap<SenderLookupClient, Map<string, T>>,
    client: SenderLookupClient,
  ) => {
    let map = maps.get(client);
    if (!map) {
      map = new Map();
      maps.set(client, map);
    }
    return map;
  };

  const peek = (
    client: SenderLookupClient | null | undefined,
    senderId: string,
    threads: readonly LiveThread[],
  ): SenderModel | null | undefined => {
    const live = findLiveThread(threads, senderId);
    if (live) {
      const model = toSenderModel(live);
      if (client) scoped(resolved, client).set(senderId, model);
      return model;
    }
    if (!client) return undefined;
    if (failed.get(client)?.has(senderId)) return null;
    return resolved.get(client)?.get(senderId);
  };

  const resolve = (
    client: SenderLookupClient,
    senderId: string,
    threads: readonly LiveThread[],
  ): Promise<SenderModel | null> => {
    const known = peek(client, senderId, threads);
    if (known !== undefined) return Promise.resolve(known);
    const pending = scoped(inflight, client);
    const existing = pending.get(senderId);
    if (existing) return existing;
    const settle = (model: SenderModel | null, ok: boolean) => {
      if (ok) scoped(resolved, client).set(senderId, model);
      else {
        let ids = failed.get(client);
        if (!ids) failed.set(client, (ids = new Set()));
        ids.add(senderId);
      }
      pending.delete(senderId);
      return model;
    };
    const request = client.fetchAgent({ agentId: senderId }).then(
      (result) => settle(result ? toSenderModel(result.agent) : null, true),
      () => settle(null, false),
    );
    pending.set(senderId, request);
    return request;
  };

  const reconnected = (client: SenderLookupClient) => {
    if (!failed.get(client)?.size) return;
    failed.delete(client);
    setGeneration((n) => n + 1);
  };

  return { peek, resolve, reconnected, generation };
}

export const senderLookup = createSenderLookup();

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
    undefined,
    { equals: sameLiveThread },
  );
  createEffect(() => {
    lookup.generation();
    const id = senderId();
    const current = client();
    if (!id || !current) return;
    const live = liveThread();
    const liveThreads = live ? [live] : EMPTY_THREADS;
    if (lookup.peek(current, id, liveThreads) !== undefined) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    void lookup.resolve(current, id, liveThreads).then(() => {
      if (active) setTick((n) => n + 1);
    });
  });
  return createMemo(
    () => {
      tick();
      const id = senderId();
      if (!id) return null;
      const live = liveThread();
      const found = lookup.peek(client(), id, live ? [live] : EMPTY_THREADS);
      return found && (found.model || found.provider) ? found : null;
    },
    null,
    { equals: sameSenderModel },
  );
}
