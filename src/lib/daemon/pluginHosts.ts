import { relativeHost, toHostKey, type HostId, type HostIdInput } from "./hostRef";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { observeHosts } from "./observeHosts";
import { subscribePlugin, type PluginEvents, type PluginRpcClient } from "./pluginSubscription";

export interface PluginHost {
  serverId: string;
  client: PluginRpcClient;
}

export interface PluginHosts {
  hosts: Accessor<readonly PluginHost[]>;
  primaryHostId: Accessor<string | null>;
  registeredPeers?: Accessor<readonly string[]>;
  connected?: Accessor<boolean>;
}

type HostState<T> = { available: true; snapshot: T } | { available: false; snapshot: T | null };

export function createPluginState<P extends "ren-swarm" | "ren-workflows" | "ren-pr-watch", S>(
  { hosts, primaryHostId, registeredPeers, connected }: PluginHosts,
  plugin: P,
  reduce: (prev: S | null, event: PluginEvents[P], hostKey: string) => S,
) {
  const [states, setStates] = createSignal(new Map<string, HostState<S>>());
  const [pendingHosts, setPendingHosts] = createSignal(new Set<string>());
  observeHosts(
    () => hosts().map(({ serverId, client }) => ({ key: serverId, client })),
    ({ key, client }, current) => {
      const markPending = () => {
        if (untrack(states).get(key)?.snapshot) return;
        setPendingHosts((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
      };
      const clearPending = () =>
        setPendingHosts((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      const offline = () =>
        setStates((prev) =>
          new Map(prev).set(key, {
            available: false,
            snapshot: prev.get(key)?.snapshot ?? null,
          }),
        );
      const close = subscribePlugin(client, plugin, {
        onStart() {
          if (current()) markPending();
        },
        onEvent(event) {
          if (!current()) return;
          clearPending();
          setStates((prev) =>
            new Map(prev).set(key, {
              available: true,
              snapshot: reduce(prev.get(key)?.snapshot ?? null, event, key),
            }),
          );
        },
        onUnavailable() {
          if (!current()) return;
          clearPending();
          offline();
        },
      });
      return () => {
        close();
        clearPending();
        offline();
      };
    },
  );
  createEffect(
    () =>
      new Set([primaryHostId(), ...hosts().map((h) => h.serverId), ...(registeredPeers?.() ?? [])]),
    (retained) => {
      setStates((prev) => {
        const next = new Map(prev);
        for (const key of next.keys()) if (!retained.has(key)) next.delete(key);
        return next.size === prev.size ? prev : next;
      });
    },
  );
  const resolve = (id?: HostIdInput | null) => id || primaryHostId() || "";
  const hostState = (id?: HostIdInput | null) => states().get(resolve(id)) ?? null;
  const clientFor = (id?: HostIdInput | null) =>
    hosts().find((h) => h.serverId === resolve(id))?.client;
  const available = (id?: HostIdInput | null) =>
    Boolean(hostState(id)?.available && (connected?.() ?? true) && clientFor(id));
  const pending = (id?: HostIdInput | null) =>
    id === undefined
      ? (connected?.() ?? true) && hosts().some((h) => pendingHosts().has(h.serverId))
      : Boolean(clientFor(id) && pendingHosts().has(resolve(id)));
  return { states, hostState, clientFor, available, pending };
}

export function createPluginSnapshots<P extends "ren-workflows" | "ren-pr-watch">(
  options: PluginHosts,
  plugin: P,
) {
  return createPluginState(options, plugin, (_prev: PluginEvents[P] | null, event) => event);
}

export type HostedRun<T> = T & { hostId: HostId | null };

export function createRunsFor<
  T extends { originAgentId: string; originServerId?: string | undefined },
>(
  states: Accessor<ReadonlyMap<string, HostState<{ runs: readonly T[] }>>>,
  primaryHostId: PluginHosts["primaryHostId"],
  peers?: (run: T) => readonly { agentId: string }[],
) {
  const byThread = createMemo(() => {
    const primary = primaryHostId();
    const index = new Map<string, HostedRun<T>[]>();
    const add = (key: string, run: HostedRun<T>) => {
      const list = index.get(key);
      if (list) list.push(run);
      else index.set(key, [run]);
    };
    for (const [serverId, state] of states()) {
      const hostId = relativeHost(serverId, primary);
      for (const run of state.snapshot?.runs ?? []) {
        const hosted = { ...run, hostId };
        const origin = toHostKey(run.originServerId ?? serverId, run.originAgentId, primary);
        add(origin, hosted);
        for (const peer of peers?.(run) ?? []) {
          const key = toHostKey(hostId, peer.agentId);
          if (key !== origin) add(key, hosted);
        }
      }
    }
    return index;
  });
  return (thread: string | null) => (thread ? (byThread().get(thread) ?? []) : []);
}
