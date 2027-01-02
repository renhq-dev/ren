import type { HarnessCatalogEntry } from "../lib/harnesses/models";
import { createSignal } from "solid-js";
import {
  asHostId,
  hostDisplayLabel,
  hostTargetDetail,
  isRemoteHostKey,
  type HostInfo,
} from "../lib/daemon/hostRef";
import type { RenDaemonClient, RoutedRenDaemonClient } from "../lib/daemon/daemon";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import { projectPeer, type HostPool, type PeerChannel } from "../lib/daemon/hostPool";
import type { HostProfiles } from "../lib/daemon/profiles";
import { createHostRouting } from "../lib/daemon/hostRouting";

type DaemonStore = AppDaemonStore;

const offline = async () => {
  throw new Error("Not connected");
};

export function fakeProfiles(overrides: Partial<HostProfiles> = {}): HostProfiles {
  return {
    list: () => [],
    loaded: () => true,
    error: () => null,
    refresh: async () => [],
    save: async () => [],
    remove: async () => [],
    move: async () => [],
    moveTo: async () => [],
    ...overrides,
  };
}

export function fakeRoutedClient(
  stub: Partial<Record<keyof RoutedRenDaemonClient, unknown>>,
): RoutedRenDaemonClient {
  return Object.assign(stub, { routed: true } as const) as RoutedRenDaemonClient;
}

export const fakeCatalogClient = (entries: HarnessCatalogEntry[]) =>
  ({
    harnesses: {
      subscribe: () => () => {},
      snapshot: async () => ({
        entries: entries.map((entry) => ({
          provider: entry.harnessId,
          label: entry.label,
          extends: entry.parentHarnessId,
          defaultModeId: entry.defaultPermissionId,
          modes: entry.permissions,
          models: entry.models.map(({ reasoningOptions, defaultReasoningId, ...model }) => ({
            ...model,
            thinkingOptions: reasoningOptions,
            defaultThinkingOptionId: defaultReasoningId,
          })),
          status: "ready",
          enabled: true,
        })),
      }),
    },
  }) as unknown as RenDaemonClient;

export function fakePeer(
  hostId: string,
  client: RenDaemonClient,
  overrides: Partial<PeerChannel> = {},
): PeerChannel {
  return {
    hostId: asHostId(hostId),
    client,
    threads: () => [],
    connected: () => true,
    generation: () => 1,
    threadsSettled: () => true,
    locationsSettled: () => true,
    threadsAuthoritative: () => true,
    locationsAuthoritative: () => true,
    listsSettled: () => true,
    catalogLoaded: () => true,
    projectsFailed: () => false,
    locations: () => [],
    projects: () => [],
    profiles: fakeProfiles(),
    alternateAccounts: () => [],
    dispose: async () => {},
    ...overrides,
  } as PeerChannel;
}

export function fakeHostPool(overrides: Partial<HostPool> = {}): HostPool {
  const [remoteTerminals, setRemoteTerminals] = createSignal<(() => boolean) | null>(null);
  const pool: HostPool = {
    loaded: () => true,
    primaryHost: () => ({ serverId: "srv_mac", label: "Mac" }),
    hosts: () => [],
    onlinePeers: () => pool.hosts().filter((host) => host.enabled && host.status === "online"),
    multiHostActive: () =>
      pool.hosts().some((host) => host.enabled) ||
      remoteTerminals()?.() ||
      pool.listedChannels().some((peer) => peer.threads().length > 0),
    setRemoteTerminals: (source: (() => boolean) | null) => {
      setRemoteTerminals(() => source);
    },
    hostById: () =>
      new Map(
        pool.hosts().flatMap((host) => (host.serverId ? [[asHostId(host.serverId), host]] : [])),
      ),
    peerEpoch: () => 0,
    peerEpochFor: () => 0,
    connectedChannels: () => [],
    listedChannels: () => pool.connectedChannels(),
    isPeerExpected: () => false,
    getChannel: (hostId) => pool.connectedChannels().find((peer) => peer.hostId === hostId) ?? null,
    peerSnapshot: (input, connected = true) => {
      const host =
        typeof input === "string" ? (pool.hostById().get(asHostId(input)) ?? null) : input;
      const id = typeof input === "string" ? input : input.serverId;
      const peer = id ? pool.getChannel(id) : null;
      const channel = peer?.connected() ? peer : null;
      return {
        ...projectPeer(host, channel, connected, pool.loaded()),
        display: channel,
        epoch: pool.peerEpochFor(id ?? null),
        waitForNavigation: !!id && pool.isPeerPending(id),
        protectSelection: !!id && (pool.isPeerOfflineOrPending(id) || pool.isPeerPending(id)),
        expected: !!id && pool.isPeerExpected(id),
      };
    },
    isPeerPending: () => false,
    isPeerOfflineOrPending: () => false,
    hostLabelFor: (hostId) => {
      if (!hostId) return pool.primaryHost()?.label ?? "Mac";
      const peer = pool.hostById().get(hostId);
      if (!peer) return hostId;
      const channel = pool.getChannel(hostId);
      const hostname =
        channel?.daemon?.getLastServerInfoMessage?.()?.hostname ??
        channel?.client?.admin?.getLastServerInfoMessage?.()?.hostname ??
        null;
      return hostDisplayLabel(hostname ? { ...peer, hostname } : peer);
    },
    hostRawTargetFor: (hostId) => {
      if (!hostId) return null;
      const id = asHostId(hostId);
      const peer = pool.hostById().get(id);
      if (!peer) return null;
      const channel = pool.getChannel(id);
      const hostname =
        channel?.daemon?.getLastServerInfoMessage?.()?.hostname ??
        channel?.client?.admin?.getLastServerInfoMessage?.()?.hostname ??
        null;
      return hostTargetDetail(hostname ? { ...peer, hostname } : peer);
    },
    hostInfoFor: (id): HostInfo => {
      const hostId = id ? asHostId(id) : null;
      const self = pool.primaryHost()?.serverId;
      return {
        ...(hostId
          ? { isPrimary: false, hostId }
          : { isPrimary: true, hostId: self ? asHostId(self) : null }),
        label: pool.hostLabelFor(hostId),
        status: hostId ? (pool.hostById().get(hostId)?.status ?? "offline") : "online",
        enabled: true,
        nextRetryAt: null,
      };
    },
    addHost: offline,
    updateHost: offline,
    setPrimaryHostLabel: offline,
    removeHost: offline,
    refreshHosts: async () => {},
    attach: () => {},
    ensureAttached: () => {},
    detach: () => {},
    ...overrides,
  };
  return pool;
}

export function fakeDaemon({
  getClient: primary = () => null,
  ...overrides
}: Omit<Partial<DaemonStore>, "getClient"> & { getClient?: () => RenDaemonClient | null } = {}) {
  const base = {
    connState: () => "connected" as const,
    initialLoaded: () => true,
    hostPool: fakeHostPool(),
    threads: () => [],
    locations: () => [],
    projects: () => [],
    alternateAccounts: () => [],
    profiles: fakeProfiles(),
    selectedId: () => null,
    setSelectedId: () => {},
    connect: async () => {},
    createThread: offline,
    buildForkContext: offline,
    epochForHost: () => 1,
    ...overrides,
  } satisfies Partial<DaemonStore>;
  const {
    primaryHostId,
    remoteHostId,
    getClientForHost,
    getRoutedClientForHost,
    getClientForThread,
    getHostContext,
    createRoutedClient,
  } = createHostRouting({
    hostPool: base.hostPool,
    connection: () => {
      const primaryClient = primary();
      return primaryClient ? { primaryClient, client: routedClient(primaryClient) } : null;
    },
    connected: () => base.connState() === "connected",
    primaryContext: () => ({
      projects: base.projects(),
      locations: base.locations(),
      profiles: base.profiles,
      alternateAccounts: base.alternateAccounts(),
    }),
  });
  const routed = new WeakMap<RenDaemonClient, ReturnType<typeof createRoutedClient>>();
  function routedClient(client: RenDaemonClient) {
    const cached = routed.get(client);
    if (cached) return cached;
    const next = createRoutedClient(client);
    routed.set(client, next);
    return next;
  }
  const primaryThreads =
    overrides.primaryThreads ?? (() => base.threads().filter((a) => !isRemoteHostKey(a.id)));
  const primaryLocations =
    overrides.primaryLocations ?? (() => base.locations().filter((w) => !isRemoteHostKey(w.id)));
  return {
    primaryHostId,
    remoteHostId,
    getClientForHost,
    getClient: () => getRoutedClientForHost(null),
    getRoutedClientForHost,
    getClientForThread,
    getHostContext,
    ...base,
    primaryThreads,
    primaryLocations,
  };
}
