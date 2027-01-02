import { untrack } from "solid-js";
import type { RenProject, RenWorkspace } from "@ren/client";
import { i18n } from "../i18n/runtime";
import type { HostPool, PeerChannel } from "./hostPool";
import {
  asHostId,
  hostIdFromKey,
  parseHostKey,
  relativeHost,
  type HostConnection,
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
import type { ThreadList } from "./threadList";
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
  serverId: HostId | null;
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
  peer: PeerChannel | null;
}

export interface ResolvedThreadTarget extends ResolvedHostRoute, HostConnection {
  threadList: ThreadList;
}

interface HostRoutingDeps {
  hostPool: HostPool;
  connection: () => { primaryClient: RenDaemonClient; client: RoutedRenDaemonClient } | null;
  connected: () => boolean;
  primaryContext: () => Omit<
    HostSettingsContext,
    "hostId" | "serverId" | "isPrimary" | "client" | "connected"
  >;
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

  const remoteHostId = (id: HostIdInput | null) => (id ? relativeHost(id, primaryHostId()) : null);
  const callablePeer = (id: HostId) => hostPool.peerSnapshot(id, connected()).route;

  const resolveHostKey = (
    key: HostKeyInput,
    heldPrimary = connection()?.primaryClient,
  ): ResolvedHostRoute | null => {
    if (!heldPrimary) return null;
    const parsed = parseHostKey(key);
    const hostId = remoteHostId(parsed.hostId);
    if (!hostId) return { hostId, rawId: parsed.rawId, client: heldPrimary, peer: null };
    const peer = callablePeer(hostId);
    return peer && { hostId, rawId: parsed.rawId, client: peer.client, peer };
  };

  const requireHostKey = (key: HostKeyInput, primary: RenDaemonClient) => {
    const route = resolveHostKey(key, primary);
    if (!route) throw new Error(i18n().t("errors.common.hostOffline"));
    return route;
  };

  const resolveThreadTarget = (
    key: HostKeyInput,
    primary: (HostConnection & { primaryClient: RenDaemonClient }) | null,
    primaryList: ThreadList,
  ): ResolvedThreadTarget => {
    if (!primary) throw new Error(i18n().t("errors.common.notConnected"));
    const route = requireHostKey(key, primary.primaryClient);
    const { daemon, api } = route.peer ?? primary;
    return { ...route, daemon, api, threadList: route.peer?.threadList ?? primaryList };
  };

  const createRoutedClient = (
    primary: RenDaemonClient,
    defaultClient?: RenDaemonClient,
  ): RoutedRenDaemonClient =>
    createRoutedRenDaemonClient({
      primary,
      ...(defaultClient ? { defaultClient } : {}),
      route: (key) => untrack(() => requireHostKey(key, primary)),
      resolvePrimaryHostId: () => untrack(primaryHostId),
      listPeerClients: () =>
        untrack(() =>
          hostPool.connectedChannels().map((ch) => ({ hostId: ch.hostId, client: ch.client })),
        ),
    });

  const peerRoutedClients = new WeakMap<
    RenDaemonClient,
    WeakMap<RenDaemonClient, RoutedRenDaemonClient>
  >();

  const getClientForHost = (hostId: HostIdInput | null): RenDaemonClient | null => {
    const conn = connection();
    if (!conn) return null;
    const remoteId = remoteHostId(hostId);
    if (!remoteId) return conn.primaryClient;
    return callablePeer(remoteId)?.client ?? null;
  };

  const getRoutedClientForHost = (hostId: HostIdInput | null): RoutedRenDaemonClient | null => {
    const conn = connection();
    if (!conn) return null;
    const remoteId = remoteHostId(hostId);
    if (!remoteId) return conn.client;
    const peer = callablePeer(remoteId);
    if (!peer) return null;
    let clients = peerRoutedClients.get(conn.primaryClient);
    if (!clients) {
      clients = new WeakMap();
      peerRoutedClients.set(conn.primaryClient, clients);
    }
    const cached = clients.get(peer.client);
    if (cached) return cached;
    const routed = createRoutedClient(conn.primaryClient, peer.client);
    clients.set(peer.client, routed);
    return routed;
  };

  const getClientForThread = (threadKey: HostKeyInput | null) =>
    getRoutedClientForHost(hostIdFromKey(threadKey));

  const getHostContext = (hostId: HostIdInput | null): HostSettingsContext => {
    const remoteId = remoteHostId(hostId);
    if (!remoteId) {
      return {
        hostId: null,
        serverId: primaryHostId(),
        isPrimary: true,
        client: connection()?.primaryClient ?? null,
        connected: connected(),
        ...primaryContext(),
      };
    }
    const peer = hostPool.getChannel(remoteId);
    return {
      hostId: remoteId,
      serverId: remoteId,
      isPrimary: false,
      client: peer?.client ?? null,
      connected: connected() && !!peer,
      loaded: peer?.catalogLoaded() ?? false,
      projectsFailed: peer?.projectsFailed(),
      projects: peer?.projects() ?? [],
      locations: peer?.locations() ?? [],
      profiles: peer?.profiles ?? OFFLINE_PROFILES,
      alternateAccounts: peer?.alternateAccounts() ?? [],
    };
  };

  return {
    primaryHostId,
    remoteHostId,
    resolveThreadTarget,
    resolveHostKey,
    createRoutedClient,
    getClientForHost,
    getRoutedClientForHost,
    getClientForThread,
    getHostContext,
  };
}
