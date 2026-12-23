import type { RenProject, RenWorkspace } from "@ren/client";
import type { AlternateAccount } from "../harnesses/harnessAccounts";
import type { HostPool } from "./hostPool";
import { parseHostKey } from "./hostRef";
import { createRoutedRenDaemonClient, type RenDaemonClient } from "./client";
import type { HostProfiles } from "./profiles";

export interface HostSettingsContext {
  hostId: string | null;
  isPrimary: boolean;
  client: RenDaemonClient | null;
  connected: boolean;
  projects: RenProject[];
  locations: RenWorkspace[];
  profiles: HostProfiles;
  alternateAccounts: AlternateAccount[];
}

interface HostRoutingDeps {
  hostPool: HostPool;
  connection: () => { primaryClient: RenDaemonClient; client: RenDaemonClient } | null;
  connected: () => boolean;
  primaryContext: () => Omit<HostSettingsContext, "hostId" | "isPrimary" | "client" | "connected">;
}

const rejectOffline = async () => {
  throw new Error("Host is offline.");
};

const OFFLINE_PROFILES: HostProfiles = {
  list: () => [],
  loaded: () => false,
  error: () => null,
  refresh: async () => [],
  save: rejectOffline,
  remove: rejectOffline,
  move: rejectOffline,
  moveTo: rejectOffline,
};

export function createHostRouting({
  hostPool,
  connection,
  connected,
  primaryContext,
}: HostRoutingDeps) {
  const primaryHostId = () => hostPool.primaryHost()?.serverId ?? null;

  const remoteHostId = (hostId: string | null): string | null =>
    hostId && hostId !== primaryHostId() ? hostId : null;

  const createRoutedClient = (
    primary: RenDaemonClient,
    defaultClient?: RenDaemonClient,
  ): RenDaemonClient =>
    createRoutedRenDaemonClient({
      primary,
      ...(defaultClient ? { defaultClient } : {}),
      resolveHostClient: (hostId) => {
        const remoteId = remoteHostId(hostId);
        if (!remoteId) return primary;
        const peer = hostPool.getChannel(remoteId);
        if (!peer) throw new Error("Host is offline.");
        return peer.client;
      },
      resolvePrimaryHostId: primaryHostId,
      listPeerClients: () =>
        hostPool.connectedChannels().map((ch) => ({ serverId: ch.hostId, client: ch.client })),
    });

  const peerRoutedClients = new WeakMap<RenDaemonClient, RenDaemonClient>();

  const getClientForHost = (hostId: string | null): RenDaemonClient | null => {
    const conn = connection();
    if (!conn) return null;
    const remoteId = remoteHostId(hostId);
    if (!remoteId) return conn.primaryClient;
    return hostPool.getChannel(remoteId)?.client ?? null;
  };

  const getClientForThread = (threadKey: string | null): RenDaemonClient | null => {
    const conn = connection();
    if (!conn) return null;
    const remoteId = threadKey ? remoteHostId(parseHostKey(threadKey).hostId) : null;
    if (!remoteId) return conn.client;
    const peer = hostPool.getChannel(remoteId);
    if (!peer) return null;
    const cached = peerRoutedClients.get(peer.client);
    if (cached) return cached;
    const routed = createRoutedClient(conn.primaryClient, peer.client);
    peerRoutedClients.set(peer.client, routed);
    return routed;
  };

  const getHostContext = (hostId: string | null): HostSettingsContext => {
    const remoteId = remoteHostId(hostId);
    if (!remoteId) {
      return {
        hostId: primaryHostId(),
        isPrimary: true,
        client: connection()?.primaryClient ?? null,
        connected: connected(),
        ...primaryContext(),
      };
    }
    const peer = hostPool.getChannel(remoteId);
    if (!peer) {
      return {
        hostId: remoteId,
        isPrimary: false,
        client: null,
        connected: false,
        projects: [],
        locations: [],
        profiles: OFFLINE_PROFILES,
        alternateAccounts: [],
      };
    }
    return {
      hostId: remoteId,
      isPrimary: false,
      client: peer.client,
      connected: connected(),
      projects: peer.projects(),
      locations: peer.locations(),
      profiles: peer.profiles,
      alternateAccounts: peer.alternateAccounts(),
    };
  };

  return {
    primaryHostId,
    remoteHostId,
    createRoutedClient,
    getClientForHost,
    getClientForThread,
    getHostContext,
  };
}
