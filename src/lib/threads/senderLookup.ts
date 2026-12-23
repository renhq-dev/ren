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

function toSenderModel(thread: Pick<RenAgent, "title" | "model" | "provider">): SenderModel {
  return {
    title: thread.title?.trim() || undefined,
    model: thread.model ?? undefined,
    provider: thread.provider || undefined,
  };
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
    if (!map) maps.set(client, (map = new Map()));
    return map;
  };

  const peek = (
    client: SenderLookupClient | null | undefined,
    senderId: string,
    threads: readonly LiveThread[],
  ): SenderModel | null | undefined => {
    const live = threads.find((thread) => thread.id === senderId);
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
  createEffect(() => {
    lookup.generation();
    const id = senderId();
    const current = client();
    if (!id || !current || lookup.peek(current, id, threads()) !== undefined) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    void lookup.resolve(current, id, threads()).then(() => {
      if (active) setTick((n) => n + 1);
    });
  });
  return createMemo(
    () => {
      tick();
      const id = senderId();
      const found = id ? lookup.peek(client(), id, threads()) : null;
      return found && (found.model || found.provider) ? found : null;
    },
    null,
    {
      equals: (a, b) =>
        a?.title === b?.title && a?.model === b?.model && a?.provider === b?.provider,
    },
  );
}
