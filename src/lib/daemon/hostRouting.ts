import { untrack } from "solid-js";
import type { RenProject, RenWorkspace } from "@ren/client";
import { i18n } from "../i18n/runtime";
import type { HostPool, PeerChannel } from "./hostPool";
import {
  asHostId,
  parseHostKey,
  type HostId,
  type HostIdInput,
  type HostKeyInput,
  type ParsedHostKey,
} from "./hostRef";
import {
  createRoutedRenDaemonClient,
  type RenDaemonClient,
  type RoutedRenDaemonClient,
} from "./client";
import type { HostProfiles } from "./profiles";

export interface AlternateAccount {
  id: string;
  parentHarnessId: string;
  label: string;
  configDir: string | null;
  enabled: boolean;
}

export interface HostSettingsContext {
  hostId: HostId | null;
  isPrimary: boolean;
  client: RenDaemonClient | null;
  connected: boolean;
  loaded?: boolean | undefined;
  projectsFailed?: boolean | undefined;
  projects: RenProject[];
  locations: RenWorkspace[];
  profiles: HostProfiles;
  alternateAccounts: AlternateAccount[];
}

interface ResolvedHostRoute extends ParsedHostKey {
  client: RenDaemonClient;
}

interface HostRoutingDeps {
  hostPool: HostPool;
  connection: () => { primaryClient: RenDaemonClient; client: RoutedRenDaemonClient } | null;
  connected: () => boolean;
  primaryContext: () => Omit<HostSettingsContext, "hostId" | "isPrimary" | "client" | "connected">;
}

const rejectOffline = async () => {
  throw new Error(i18n().t("errors.common.hostOffline"));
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
  const primaryHostId = (): HostId | null => {
    const serverId = hostPool.primaryHost()?.serverId;
    return serverId ? asHostId(serverId) : null;
  };

  const remoteHostId = (hostId: HostIdInput | null): HostId | null =>
    hostId && hostId !== primaryHostId() ? asHostId(hostId) : null;

  const classifyHostKey = (key: HostKeyInput) => {
    const { hostId: keyHostId, rawId } = parseHostKey(key);
    const hostId = remoteHostId(keyHostId);
    return { rawId, hostId, peer: hostId ? hostPool.getChannel(hostId) : null };
  };

  const connectedClient = (peer: PeerChannel | null) =>
    connected() && peer?.connected() ? peer.client : null;

  const createRoutedClient = (
    primary: RenDaemonClient,
    defaultClient?: RenDaemonClient,
  ): RoutedRenDaemonClient =>
    createRoutedRenDaemonClient({
      primary,
      ...(defaultClient ? { defaultClient } : {}),
      resolveHostClient: (hostId) =>
        untrack(() => {
          const remoteId = remoteHostId(hostId);
          if (!remoteId) return primary;
          const client = connectedClient(hostPool.getChannel(remoteId));
          if (!client) throw new Error(i18n().t("errors.common.hostOffline"));
          return client;
        }),
      resolvePrimaryHostId: () => untrack(primaryHostId),
      listPeerClients: () =>
        untrack(() =>
          hostPool.connectedChannels().map((ch) => ({ serverId: ch.hostId, client: ch.client })),
        ),
    });

  const peerRoutedClients = new WeakMap<RenDaemonClient, RoutedRenDaemonClient>();

  const getClientForHost = (hostId: HostIdInput | null): RenDaemonClient | null => {
    const conn = connection();
    if (!conn) return null;
    const remoteId = remoteHostId(hostId);
    if (!remoteId) return conn.primaryClient;
    return connectedClient(hostPool.getChannel(remoteId));
  };

  const resolveHostKey = (key: HostKeyInput): ResolvedHostRoute | null => {
    const conn = connection();
    if (!conn) return null;
    const { hostId, rawId, peer } = classifyHostKey(key);
    const client = hostId ? connectedClient(peer) : conn.primaryClient;
    return client ? { hostId, rawId, client } : null;
  };

  const getClientForThread = (threadKey: HostKeyInput | null): RoutedRenDaemonClient | null => {
    const conn = connection();
    if (!conn) return null;
    if (!threadKey) return conn.client;
    const resolved = resolveHostKey(threadKey);
    if (!resolved) return null;
    if (!resolved.hostId) return conn.client;
    const cached = peerRoutedClients.get(resolved.client);
    if (cached) return cached;
    const routed = createRoutedClient(conn.primaryClient, resolved.client);
    peerRoutedClients.set(resolved.client, routed);
    return routed;
  };

  const getHostContext = (hostId: HostIdInput | null): HostSettingsContext => {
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
        loaded: false,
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
      connected: connected() && peer.connected(),
      loaded: peer.catalogLoaded ? peer.catalogLoaded() : peer.threadsLoaded(),
      projectsFailed: peer.projectsFailed?.(),
      projects: peer.projects(),
      locations: peer.locations(),
      profiles: peer.profiles,
      alternateAccounts: peer.alternateAccounts(),
    };
  };

  return {
    primaryHostId,
    remoteHostId,
    classifyHostKey,
    resolveHostKey,
    createRoutedClient,
    getClientForHost,
    getClientForThread,
    getHostContext,
  };
}
