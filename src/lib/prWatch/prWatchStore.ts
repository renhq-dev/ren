import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import type { createDaemonStore } from "../daemon/daemon";
import {
  parseWakeMessageId,
  PR_WATCH_PLUGIN_ID,
  type WakeView,
  type WatchedStatus,
  type WatchSnapshot,
  type WatchView,
} from "@ren/protocol/ren/pr-watch";
import { invokeRenRpc } from "../daemon/daemonRpc";
import { parseHostKey } from "../daemon/hostRef";
import { subscribePlugin, type PluginRpcClient } from "../daemon/pluginSubscription";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { PrWatchStepState } from "./prWatchCore";
import { prWatchRows, type PrWatchRow } from "./prWatchDetails";

export interface PrWatchHost {
  serverId: string;
  client: PluginRpcClient;
}

interface PrWatchHostState {
  snapshot: WatchSnapshot | null;
  available: boolean;
}

function subscribeHost(host: PrWatchHost, onState: (state: PrWatchHostState) => void): () => void {
  let last: WatchSnapshot | null = null;
  return subscribePlugin(host.client, PR_WATCH_PLUGIN_ID, {
    onEvent: (event) => {
      last = event as WatchSnapshot;
      onState({ snapshot: last, available: true });
    },
    onUnavailable: () => onState({ snapshot: last, available: false }),
  });
}

export function createPrWatchStore(options: {
  hosts: Accessor<readonly PrWatchHost[]>;
  primaryHostId: Accessor<string | null>;
}) {
  const [states, setStates] = createSignal<Record<string, PrWatchHostState>>({});
  const active = new Map<string, { client: PluginRpcClient; dispose: () => void }>();

  createEffect(() => {
    const hosts = options.hosts();
    untrack(() => {
      const seen = new Set<string>();
      for (const host of hosts) {
        seen.add(host.serverId);
        const current = active.get(host.serverId);
        if (current?.client === host.client) continue;
        current?.dispose();
        const dispose = subscribeHost(host, (state) =>
          setStates((prev) => ({ ...prev, [host.serverId]: state })),
        );
        active.set(host.serverId, { client: host.client, dispose });
      }
      for (const [serverId, entry] of active) {
        if (seen.has(serverId)) continue;
        entry.dispose();
        active.delete(serverId);
        setStates((prev) => {
          const next = { ...prev };
          delete next[serverId];
          return next;
        });
      }
    });
  });

  onCleanup(() => {
    for (const entry of active.values()) entry.dispose();
    active.clear();
  });

  const resolveHost = (hostId: string | null | undefined) =>
    hostId || options.primaryHostId() || "";

  const hostState = (hostId: string | null | undefined): PrWatchHostState | null =>
    states()[resolveHost(hostId)] ?? null;

  const watchById = (
    hostId: string | null | undefined,
    watchId: string | null | undefined,
  ): WatchView | null =>
    watchId
      ? (hostState(hostId)?.snapshot?.watches.find((watch) => watch.id === watchId) ?? null)
      : null;

  const stepState = (
    hostId: string | null | undefined,
    watchId: string,
  ): PrWatchStepState | null => {
    const watch = watchById(hostId, watchId);
    if (!watch) return null;
    const learned = watch.statuses.filter((status) => status.afterMerge !== null);
    const afterMerge =
      learned.length > 0
        ? [...new Set(learned.flatMap((status) => status.afterMerge ?? []))]
        : null;
    return { ...watch, afterMerge };
  };

  const wakeFor = (
    hostId: string | null | undefined,
    messageId: string | undefined,
  ): WakeView | null => {
    const parsed = parseWakeMessageId(messageId);
    if (!parsed) return null;
    return watchById(hostId, parsed.watchId)?.wakes.find((wake) => wake.seq === parsed.seq) ?? null;
  };

  const watchesFor = (threadKey: string | null | undefined): WatchView[] => {
    if (!threadKey) return [];
    const { hostId, rawId: threadId } = parseHostKey(threadKey);
    return (hostState(hostId)?.snapshot?.watches ?? []).filter(
      (watch) => watch.agentId === threadId,
    );
  };

  const watchedPrs = (
    threadKey: string | null | undefined,
    translator: Translator = i18n(),
  ): PrWatchRow[] => prWatchRows(watchesFor(threadKey), translator);

  const statusFor = (
    hostId: string | null | undefined,
    repo: string,
    number: number,
  ): WatchedStatus | null => {
    const key = repo.toLowerCase();
    let found: WatchedStatus | null = null;
    for (const watch of hostState(hostId)?.snapshot?.watches ?? []) {
      for (const status of watch.statuses) {
        if (status.number === number && status.repo.toLowerCase() === key) found = status;
      }
    }
    return found;
  };

  const stop = async (hostId: string | null | undefined, watchId: string, pr?: string) => {
    const serverId = resolveHost(hostId);
    const client = options.hosts().find((host) => host.serverId === serverId)?.client;
    if (!client) throw new Error(i18n().t("rightSidebar.prWatch.hostOffline"));
    await invokeRenRpc(client, PR_WATCH_PLUGIN_ID, "stop", pr ? { watchId, pr } : { watchId });
  };

  return { hostState, watchById, stepState, wakeFor, watchesFor, watchedPrs, statusFor, stop };
}

export type PrWatchStore = ReturnType<typeof createPrWatchStore>;

export function createAppPrWatchStore(
  daemon: Pick<ReturnType<typeof createDaemonStore>, "getClientForHost" | "hostPool">,
  primaryHostId: Accessor<string | null>,
): PrWatchStore {
  const hosts = createMemo<PrWatchHost[]>(() => {
    const selfId = primaryHostId();
    const self = daemon.getClientForHost(selfId);
    return [
      ...(self && selfId ? [{ serverId: selfId, client: self.admin }] : []),
      ...daemon.hostPool
        .connectedChannels()
        .map((channel) => ({ serverId: channel.hostId, client: channel.client.admin })),
    ];
  });
  return createPrWatchStore({ hosts, primaryHostId });
}
