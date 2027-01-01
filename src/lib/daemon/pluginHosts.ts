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
  registeredPeers?: Accessor<readonly string[]>;
  connected?: Accessor<boolean>;
}

export function createPluginHosts(
  daemon: Pick<ReturnType<typeof createDaemonStore>, "getClientForHost" | "hostPool" | "connState">,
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
  return {
    hosts,
    primaryHostId,
    registeredPeers: () =>
      daemon.hostPool
        .hosts()
        .flatMap((host) =>
          host.enabled && host.status !== "disabled" && host.serverId ? [host.serverId] : [],
        ),
    connected: () => daemon.connState() === "connected",
  };
}

type HostState<T> =
  | { available: true; snapshot: T; pending: false }
  | { available: false; snapshot: T | null; pending: boolean };

export function createPluginSnapshots<P extends "ren-swarm" | "ren-workflows" | "ren-pr-watch">(
  { hosts, primaryHostId, registeredPeers, connected }: PluginHosts,
  plugin: P,
) {
  const [states, setStates] = createSignal(new Map<string, HostState<PluginEvents[P]>>());
  observeHosts(
    () => hosts().map(({ serverId, client }) => ({ key: serverId, client })),
    ({ key, client }, current) => {
      setStates((prev) => {
        const existing = prev.get(key);
        return new Map(prev).set(key, {
          available: false,
          snapshot: existing?.snapshot ?? null,
          pending: !existing?.snapshot,
        });
      });
      const offline = () =>
        setStates((prev) =>
          new Map(prev).set(key, {
            available: false,
            snapshot: prev.get(key)?.snapshot ?? null,
            pending: false,
          }),
        );
      const close = subscribePlugin(client, plugin, {
        onEvent(snapshot) {
          if (!current()) return;
          setStates((prev) =>
            new Map(prev).set(key, { available: true, snapshot, pending: false }),
          );
        },
        onUnavailable() {
          if (current()) offline();
        },
      });
      return () => {
        close();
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
  const resolve = (id?: string | null) => id || primaryHostId() || "";
  const hostState = (id?: string | null) => states().get(resolve(id)) ?? null;
  const clientFor = (id?: string | null) => hosts().find((h) => h.serverId === resolve(id))?.client;
  const available = (id?: string | null) =>
    Boolean(hostState(id)?.available && (connected?.() ?? true) && clientFor(id));
  const pending = (id: string | null) => {
    if (!clientFor(id)) return false;
    const state = hostState(id);
    return !state || state.pending;
  };
  return { hostState, clientFor, available, pending };
}
