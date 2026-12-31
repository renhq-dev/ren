import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import type { createDaemonStore } from "./daemon";
import { observeHosts } from "./observeHosts";
import { subscribePlugin, type PluginEvents, type PluginRpcClient } from "./pluginSubscription";

export interface PluginHost {
  serverId: string;
  client: PluginRpcClient;
}

export interface PluginHosts {
  hosts: Accessor<readonly PluginHost[]>;
  primaryHostId: Accessor<string | null>;
}

export function createPluginHosts(
  daemon: Pick<ReturnType<typeof createDaemonStore>, "getClientForHost" | "hostPool">,
  primaryHostId: Accessor<string | null>,
): PluginHosts {
  const hosts = createMemo<PluginHost[]>(() => {
    const selfId = primaryHostId();
    const self = daemon.getClientForHost(selfId);
    return [
      ...(self && selfId ? [{ serverId: selfId, client: self.admin }] : []),
      ...daemon.hostPool
        .connectedChannels()
        .map((channel) => ({ serverId: channel.hostId, client: channel.client.admin })),
    ];
  });
  return { hosts, primaryHostId };
}

type HostState<T> = { available: true; snapshot: T } | { available: false; snapshot: T | null };

export function createPluginSnapshots<P extends "ren-workflows" | "ren-pr-watch">(
  { hosts, primaryHostId }: PluginHosts,
  plugin: P,
  retainOffline?: Accessor<readonly (string | null)[]>,
) {
  const [states, setStates] = createSignal(new Map<string, HostState<PluginEvents[P]>>());
  observeHosts(
    () => hosts().map(({ serverId, client }) => ({ key: serverId, client })),
    ({ key, client }, current) => {
      let last: PluginEvents[P] | null = null;
      const offline = () =>
        setStates((prev) =>
          new Map(prev).set(key, {
            available: false,
            snapshot: retainOffline ? (prev.get(key)?.snapshot ?? null) : last,
          }),
        );
      const close = subscribePlugin(client, plugin, {
        onEvent(snapshot) {
          if (!current()) return;
          last = snapshot;
          setStates((prev) => new Map(prev).set(key, { available: true, snapshot }));
        },
        onUnavailable() {
          if (current()) offline();
        },
      });
      return () => {
        close();
        if (retainOffline) offline();
      };
    },
  );
  createEffect(
    () => new Set([...hosts().map((h) => h.serverId), ...(retainOffline?.() ?? [])]),
    (retained) => {
      setStates((prev) => {
        const next = new Map(prev);
        for (const key of next.keys()) if (!retained.has(key)) next.delete(key);
        return next.size === prev.size ? prev : next;
      });
    },
  );
  const resolve = (id?: string | null) => id || primaryHostId() || "";
  const hostState = (id?: string | null) => states().get(resolve(id)) ?? null;
  const clientFor = (id?: string | null) => hosts().find((h) => h.serverId === resolve(id))?.client;
  return { hostState, clientFor };
}
