import { createSignal } from "solid-js";
import { asHostId, isRemoteHostKey, type HostInfo } from "../lib/daemon/hostRef";
import type { RenDaemonClient } from "../lib/daemon/daemon";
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
  const [hasRemoteTerminals, setHasRemoteTerminals] = createSignal(false);
  const pool: HostPool = {
    loaded: () => true,
    primaryHost: () => ({ serverId: "srv_mac", label: "Mac" }),
    hosts: () => [],
    onlinePeers: () => pool.hosts().filter((host) => host.enabled && host.status === "online"),
    multiHostActive: () =>
      pool.hosts().some((host) => host.enabled) ||
      hasRemoteTerminals() ||
      pool.listedChannels().some((peer) => peer.threads().length > 0),
    setHasRemoteTerminals,
    hostById: () =>
      new Map(pool.hosts().flatMap((host) => (host.serverId ? [[host.serverId, host]] : []))),
    peerEpoch: () => 0,
    peerEpochFor: () => 0,
    connectedChannels: () => [],
    listedChannels: () => pool.connectedChannels(),
    isPeerExpected: () => false,
    getChannel: (hostId) => pool.connectedChannels().find((peer) => peer.hostId === hostId) ?? null,
    peerSnapshot: (input, connected = true) => {
      const host = typeof input === "string" ? (pool.hostById().get(input) ?? null) : input;
      const id = typeof input === "string" ? input : input.serverId;
      const peer = id ? pool.getChannel(id) : null;
      const channel = peer?.connected() ? peer : null;
      return {
        ...projectPeer(host, channel, connected),
        display: channel,
        epoch: pool.peerEpochFor(id ?? null),
        waitForNavigation: !!id && pool.isPeerPending(id),
        protectSelection: !!id && (pool.isPeerOfflineOrPending(id) || pool.isPeerPending(id)),
        expected: !!id && pool.isPeerExpected(id),
      };
    },
    isPeerPending: () => false,
    isPeerOfflineOrPending: () => false,
    hostLabelFor: (hostId) =>
      hostId
        ? (pool.hostById().get(hostId)?.label ?? hostId)
        : (pool.primaryHost()?.label ?? "Mac"),
    hostInfoFor: (hostId): HostInfo => ({
      hostId: hostId ?? pool.primaryHost()?.serverId ?? "srv_mac",
      label: pool.hostLabelFor(hostId),
      isPrimary: !hostId,
      status: hostId ? (pool.hostById().get(hostId)?.status ?? "offline") : "online",
      enabled: true,
      nextRetryAt: null,
    }),
    addHost: offline,
    updateHost: offline,
    removeHost: offline,
    refreshHosts: async () => {},
    attach: () => {},
    ensureAttached: () => {},
    detach: () => {},
    ...overrides,
  };
  return pool;
}

export function fakeDaemon(overrides: Partial<DaemonStore> = {}) {
  const base = {
    connState: () => "connected" as const,
    initialLoaded: () => true,
    getClient: () => null,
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
  const { primaryHostId, remoteHostId, getClientForHost, getClientForThread, getHostContext } =
    createHostRouting({
      hostPool: base.hostPool,
      connection: () => {
        const client = base.getClient();
        return client ? { primaryClient: client, client } : null;
      },
      connected: () => base.connState() === "connected",
      primaryContext: () => ({
        projects: base.projects(),
        locations: base.locations(),
        profiles: base.profiles,
        alternateAccounts: base.alternateAccounts(),
      }),
    });
  const primaryThreads =
    overrides.primaryThreads ?? (() => base.threads().filter((a) => !isRemoteHostKey(a.id)));
  const primaryLocations =
    overrides.primaryLocations ?? (() => base.locations().filter((w) => !isRemoteHostKey(w.id)));
  return {
    primaryHostId,
    remoteHostId,
    getClientForHost,
    getClientForThread,
    getHostContext,
    ...base,
    primaryThreads,
    primaryLocations,
  };
}
