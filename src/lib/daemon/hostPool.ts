import type { StoreAccessors } from "../storeAccessors";
import {
  createMemo,
  createSignal,
  getOwner,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import type {
  HostAdd,
  HostDirectory,
  HostSummary,
  HostUpdate,
  RenAgent,
  RenProject,
  RenWorkspace,
} from "@ren/client";
import { createRenApi } from "@ren/client/api";
import { openRoutedHostClient, type RoutedHostClient } from "@ren/client/internal/hosts";
import {
  asHostId,
  hostDisplayLabel,
  hostTargetDetail,
  relativeHost,
  type HostConnection,
  type HostId,
  type HostIdInput,
  type HostInfo,
  type RegistrationIdInput,
} from "./hostRef";
import type { AlternateAccount } from "./hostRouting";
import { isPeerConnecting, retryDeadline, sortPeerHosts } from "./hostsAdmin";
import { observeWithRenewal } from "./subscriptionRenewal";
import { getHostConfigStore } from "./hostConfigStore";
import { i18n } from "../i18n/runtime";
import { primaryHostLabel } from "./hostOptions";
import type { RenDaemonClient } from "./client";
import { createHostSession } from "./hostSession";
import type { HostProfiles } from "./profiles";
import type { ThreadList } from "./threadList";

export type RoutedHostChannel = RoutedHostClient;

export type HostPoolOrigin = HostConnection;

export interface PeerChannel extends HostConnection {
  client: RenDaemonClient;
  hostId: HostId;
  threadList: ThreadList;
  threads: Accessor<RenAgent[]>;
  connected: Accessor<boolean>;
  generation: Accessor<number>;
  threadsSettled: Accessor<boolean>;
  locationsSettled: Accessor<boolean>;
  threadsAuthoritative: Accessor<boolean>;
  locationsAuthoritative: Accessor<boolean>;
  listsSettled: Accessor<boolean>;
  catalogLoaded: Accessor<boolean>;
  projectsFailed: Accessor<boolean>;
  locations: Accessor<RenWorkspace[]>;
  projects: Accessor<RenProject[]>;
  profiles: HostProfiles;
  alternateAccounts: Accessor<AlternateAccount[]>;
  dispose: () => Promise<void>;
}

interface HostPoolOptions {
  openChannel?: (
    origin: HostPoolOrigin,
    hostId: HostId,
    signal: AbortSignal,
  ) => Promise<RoutedHostChannel>;
  admitPeerThread?: (
    hostId: HostId,
    thread: RenAgent,
    daemon: RoutedHostChannel["daemon"],
  ) => RenAgent;
  onPeerThreadsListed?: (hostId: HostId, threads: readonly RenAgent[]) => void;
  parseAlternateAccounts?:
    | ((providers: Record<string, unknown> | undefined) => AlternateAccount[])
    | undefined;
  retryDelayMs?: number | undefined;
}

export const PEER_GRACE_MS = 10_000;

function openRoutedHostChannel(
  origin: HostPoolOrigin,
  hostId: HostId,
  signal: AbortSignal,
): Promise<RoutedHostChannel> {
  return openRoutedHostClient(origin.daemon, hostId, { signal, api: createRenApi });
}

type SnapshotState = "pending" | "stale" | "ready";

function createPeerChannel(
  hostId: HostId,
  routed: RoutedHostChannel,
  onConnectivityChange: (online: boolean) => void,
  { admitPeerThread, onPeerThreadsListed, parseAlternateAccounts }: HostPoolOptions,
): PeerChannel {
  const { daemon, api } = routed;
  let isOnline = true;
  let sessionGeneration = 1;
  const [connected, setConnected] = createSignal(isOnline);
  const [generation, setGeneration] = createSignal(1);
  const [threadsState, setThreadsState] = createSignal<SnapshotState>("pending");
  const [locationsState, setLocationsState] = createSignal<SnapshotState>("pending");
  const threadsSettled = () => threadsState() !== "pending";
  const locationsSettled = () => locationsState() !== "pending";
  const threadsAuthoritative = () => threadsState() === "ready";
  const locationsAuthoritative = () => locationsState() === "ready";
  const listsSettled = () => threadsSettled() && locationsSettled();
  const catalogLoaded = () =>
    session.projectSnapshot.hasSuccessfulList() &&
    threadsAuthoritative() &&
    locationsAuthoritative();
  let alive = true;

  const session = createHostSession({
    hostId,
    connection: () => (alive && isOnline ? routed : null),
    admitThread: (thread) => (admitPeerThread ? admitPeerThread(hostId, thread, daemon) : thread),
    onThreads: setThreadsState,
    onLocations: setLocationsState,
    onThreadsListed: (threads) => onPeerThreadsListed?.(hostId, threads),
    parseAlternateAccounts,
  });
  const client = session.createClient(daemon, api);
  const refresh = () => {
    const current = sessionGeneration;
    session.ensureObservers(routed, () => alive);
    void session.refreshAux(routed, () => alive && isOnline && sessionGeneration === current);
  };
  refresh();
  const offStatus = daemon.subscribeConnectionStatus((state) => {
    const online = state.status === "connected";
    if (!alive || online === isOnline) return;
    isOnline = online;
    setConnected(online);
    if (online) {
      setGeneration(++sessionGeneration);
      refresh();
    } else {
      if (untrack(threadsAuthoritative)) setThreadsState("stale");
      if (untrack(locationsAuthoritative)) setLocationsState("stale");
      session.disconnect(routed);
    }
    onConnectivityChange(online);
  });

  const dispose = async () => {
    if (!alive) return;
    alive = false;
    setConnected(false);
    getHostConfigStore(api).cancelPending();
    offStatus();
    session.releaseObservers();
    await routed.dispose().catch(() => {});
  };

  return {
    hostId,
    daemon,
    api,
    client,
    threadList: session.threadList,
    threads: session.threadList.threads,
    connected,
    generation,
    threadsSettled,
    locationsSettled,
    threadsAuthoritative,
    locationsAuthoritative,
    listsSettled,
    catalogLoaded,
    projectsFailed: session.projectsFailed,
    locations: session.threadList.locations,
    projects: session.projects,
    profiles: session.profiles.handle,
    alternateAccounts: session.alternateAccounts,
    dispose,
  };
}

type PeerInfoSource = {
  daemon?: { getLastServerInfoMessage?: () => { hostname?: string | null } | null };
  client?: { admin?: { getLastServerInfoMessage?: () => { hostname?: string | null } | null } };
};

function peerServerHostname(peer: PeerInfoSource | null | undefined): string | null {
  const info =
    peer?.daemon?.getLastServerInfoMessage?.() ?? peer?.client?.admin?.getLastServerInfoMessage?.();
  const hostname = info?.hostname?.trim();
  return hostname || null;
}

export function projectPeer(
  host: HostSummary | null,
  channel: PeerChannel | null,
  originConnected: boolean,
  directoryLoaded = true,
) {
  const link: "loading" | "connecting" | "online" | "offline" = !directoryLoaded
    ? "loading"
    : isPeerConnecting(host)
      ? host.status
      : "offline";
  const route = originConnected ? channel : null;
  return {
    host,
    link,
    route,
    sessionClient: channel?.client ?? null,
    hostname: peerServerHostname(channel),
    generation: channel?.generation() ?? null,
    retryAt: retryDeadline(host),
    listsSettled: channel?.listsSettled() ?? false,
    threadsSettled: channel?.threadsSettled() ?? false,
    locationsSettled: channel?.locationsSettled() ?? false,
    threadsAuthoritative: route?.threadsAuthoritative() ?? false,
    locationsAuthoritative: route?.locationsAuthoritative() ?? false,
  };
}

type Grace = { peer: PeerChannel; timer: ReturnType<typeof setTimeout> };

type PeerLifecycle = {
  grace: Grace | null;
} & (
  | { kind: "opening"; controller: AbortController }
  | { kind: "active"; peer: PeerChannel }
  | { kind: "retrying"; timer: ReturnType<typeof setTimeout>; deadline: number }
  | { kind: "grace" }
);

export function createHostPool(options: HostPoolOptions = {}) {
  const openChannel = options.openChannel ?? openRoutedHostChannel;
  const baseRetryDelayMs = options.retryDelayMs ?? 2000;
  const [loaded, setLoaded] = createSignal(false);
  const [primaryHost, setPrimaryHost] = createSignal<HostDirectory["self"] | null>(null, {
    equals: (a, b) =>
      a?.serverId === b?.serverId &&
      a?.label === b?.label &&
      a?.hostname === b?.hostname &&
      a?.customLabel === b?.customLabel,
  });
  const [hosts, setHosts] = createSignal<HostSummary[]>([]);
  const [peerEpoch, setPeerEpoch] = createSignal(0);
  const [attemptTick, setAttemptTick] = createSignal(0);
  const [graceTick, graceChanged] = createSignal(undefined, { equals: false });
  const peers = new Map<HostId, PeerLifecycle>();

  let activeOrigin: HostPoolOrigin | null = null;
  let attachSeq = 0;
  let releaseHosts: (() => void) | null = null;

  const onlinePeers = (list = hosts(), primaryId = primaryHost()?.serverId) => {
    return list.filter(
      (h) =>
        h.enabled && h.status === "online" && relativeHost(h.serverId ?? null, primaryId) !== null,
    );
  };

  const [remoteTerminals, setRemoteTerminals] = createSignal<(() => boolean) | null>(null);

  const indexHosts = (list: HostSummary[]) => {
    const map = new Map<HostId, HostSummary>();
    for (const host of list) {
      if (host.serverId) map.set(asHostId(host.serverId), host);
    }
    return map;
  };
  const [hostById, setHostById] = createSignal<ReadonlyMap<HostId, HostSummary>>(new Map());

  const epochs = new Map<HostId, ReturnType<typeof createSignal<number>>>();
  const readEpoch = (id: HostId) => {
    const entry = epochs.get(id);
    if (entry) return entry[0]();
    peerEpoch();
    return 0;
  };

  const pruneEpochs = (registered: ReadonlyMap<HostId, HostSummary>) => {
    for (const [id, [, invalidate]] of epochs) {
      if (registered.has(id)) continue;
      epochs.delete(id);
      invalidate(0);
    }
  };

  const publishChannels = (...changed: HostId[]) => {
    for (const id of changed) {
      const entry = epochs.get(id);
      if (entry) entry[1]((n) => n + 1);
      else epochs.set(id, createSignal(1));
    }
    setPeerEpoch((n) => n + 1);
  };
  const connectedChannels = createMemo<readonly PeerChannel[]>(() => {
    peerEpoch();
    const connected: PeerChannel[] = [];
    for (const state of peers.values()) {
      if (state.kind === "active" && state.peer.connected()) connected.push(state.peer);
    }
    return connected;
  });

  const clearGrace = (hostId: HostId) => {
    const state = peers.get(hostId);
    if (!state?.grace) return;
    clearTimeout(state.grace.timer);
    state.grace = null;
    if (state.kind === "grace") peers.delete(hostId);
    graceChanged();
  };

  const holdDropped = (state: PeerLifecycle & { kind: "active" }) => {
    const { peer } = state;
    if (!peer.listsSettled() || !hostById().get(peer.hostId)?.enabled) return;
    clearTimeout(state.grace?.timer);
    state.grace = {
      peer,
      timer: setTimeout(() => clearGrace(peer.hostId), PEER_GRACE_MS),
    };
    graceChanged();
  };

  const listedChannels = createMemo<readonly PeerChannel[]>(() => {
    graceTick();
    const listed = connectedChannels().filter((peer) => peer.listsSettled());
    for (const [id, state] of peers) {
      if (state.grace && !listed.some((peer) => peer.hostId === id)) listed.push(state.grace.peer);
    }
    return listed;
  });

  const multiHostActive = createMemo(
    () =>
      hosts().some((host) => host.enabled) ||
      remoteTerminals()?.() ||
      listedChannels().some((peer) => peer.threads().length > 0),
  );

  const teardownPeer = (hostId: HostId, state: PeerLifecycle, retain: boolean) => {
    if (!retain) clearGrace(hostId);
    if (state.kind === "grace") return;
    if (state.kind === "retrying") clearTimeout(state.timer);
    if (state.kind === "opening") state.controller.abort();
    if (retain && state.kind === "active" && state.peer.connected()) holdDropped(state);
    if (state.grace) peers.set(hostId, { kind: "grace", grace: state.grace });
    else peers.delete(hostId);
    if (state.kind === "active") void state.peer.dispose().catch(() => {});
  };

  const acquirePeer = async (hostId: HostId, attempt = 0) => {
    const origin = activeOrigin;
    if (!origin) return;
    const controller = new AbortController();
    const opening: PeerLifecycle = {
      kind: "opening",
      controller,
      grace: peers.get(hostId)?.grace ?? null,
    };
    peers.set(hostId, opening);
    setAttemptTick((n) => n + 1);
    try {
      const routed = await openChannel(origin, hostId, controller.signal);
      if (peers.get(hostId) !== opening) {
        void routed.dispose().catch(() => {});
        return;
      }
      const peer = createPeerChannel(
        hostId,
        routed,
        (online) => {
          const state = peers.get(hostId);
          if (state?.kind !== "active") return;
          if (!online) holdDropped(state);
          publishChannels(hostId);
        },
        options,
      );
      peers.set(hostId, { kind: "active", peer, grace: opening.grace });
      publishChannels(hostId);
    } catch {
      if (peers.get(hostId) !== opening) return;
      const delay = Math.min(baseRetryDelayMs * 2 ** Math.min(attempt, 4), 30_000);
      const timer = setTimeout(() => void acquirePeer(hostId, attempt + 1), delay);
      peers.set(hostId, {
        kind: "retrying",
        timer,
        deadline: Date.now() + delay,
        grace: opening.grace,
      });
      setAttemptTick((n) => n + 1);
    }
  };

  const reconcilePeers = (
    list: HostSummary[],
    primaryId: string,
    byId: ReadonlyMap<HostId, HostSummary>,
  ) => {
    const desired = new Set<HostId>();
    for (const host of onlinePeers(list, primaryId)) {
      if (host.serverId) desired.add(asHostId(host.serverId));
    }
    for (const [id, state] of peers) {
      if (desired.has(id)) continue;
      teardownPeer(id, state, !!byId.get(id)?.enabled);
      if (state.kind === "active") publishChannels(id);
    }
    for (const id of desired) {
      const state = peers.get(id);
      if (!state || state.kind === "grace") void acquirePeer(id);
    }
  };

  const applyDirectory = (directory: HostDirectory) => {
    setPrimaryHost(directory.self);
    const list = sortPeerHosts(directory.hosts);
    const byId = indexHosts(list);
    setHosts(list);
    setHostById(byId);
    setLoaded(true);
    reconcilePeers(list, directory.self.serverId, byId);
    pruneEpochs(byId);
  };

  const teardownAllPeers = (retain: boolean) => {
    const removed: HostId[] = [];
    for (const [id, state] of peers) {
      teardownPeer(id, state, retain);
      if (state.kind === "active") removed.push(id);
    }
    if (removed.length) publishChannels(...removed);
  };

  const attach = (origin: HostPoolOrigin) => {
    const mySeq = ++attachSeq;
    releaseHosts?.();
    teardownAllPeers(true);
    activeOrigin = origin;
    const info = origin.daemon.getLastServerInfoMessage();
    const primary = info?.serverId
      ? { serverId: info.serverId, label: info.hostname || info.serverId }
      : null;
    setPrimaryHost(primary);
    const apply = (directory: HostDirectory) => {
      if (mySeq === attachSeq && activeOrigin === origin) applyDirectory(directory);
    };
    releaseHosts = observeWithRenewal(origin.daemon, () => origin.api.hosts.observe(), {
      snapshot: apply,
      update: (msg) => {
        if (msg.type === "hosts.changed") apply(msg.payload.directory);
      },
    });
  };

  const detach = () => {
    attachSeq++;
    activeOrigin = null;
    releaseHosts?.();
    releaseHosts = null;
    teardownAllPeers(false);
    setLoaded(false);
    setHosts([]);
    const empty = new Map<HostId, HostSummary>();
    setHostById(empty);
    pruneEpochs(empty);
  };

  if (getOwner()) {
    let settled = false;
    onSettled(() => {
      settled = true;
      return detach;
    });
    onCleanup(() => {
      if (!settled) queueMicrotask(detach);
    });
  }

  const refreshHosts = async () => {
    const origin = activeOrigin;
    const seq = attachSeq;
    if (!origin) return;
    const directory = await origin.api.hosts.list();
    if (seq !== attachSeq || activeOrigin !== origin) return;
    applyDirectory(directory);
  };

  const addHost = async (input: HostAdd): Promise<HostSummary> => {
    const origin = activeOrigin;
    if (!origin) throw new Error(i18n().t("errors.common.notConnected"));
    const added = await origin.api.hosts.add(input);
    void refreshHosts().catch(() => {});
    return added;
  };

  const updateHost = async (
    registrationId: RegistrationIdInput,
    patch: HostUpdate,
  ): Promise<HostSummary> => {
    const origin = activeOrigin;
    if (!origin) throw new Error(i18n().t("errors.common.notConnected"));
    const updated = await origin.api.hosts.update(registrationId, patch);
    await refreshHosts().catch(() => {});
    return updated;
  };

  const setPrimaryHostLabel = async (label: string | null) => {
    const origin = activeOrigin;
    if (!origin) throw new Error(i18n().t("errors.common.notConnected"));
    await origin.api.hosts.setLabel(label);
  };

  const removeHost = async (registrationId: RegistrationIdInput): Promise<void> => {
    const origin = activeOrigin;
    if (!origin) throw new Error(i18n().t("errors.common.notConnected"));
    await origin.api.hosts.remove(registrationId);
    void refreshHosts().catch(() => {});
  };

  const getChannel = (hostId: HostIdInput): PeerChannel | null => {
    const id = asHostId(hostId);
    readEpoch(id);
    const state = peers.get(id);
    return state?.kind === "active" && state.peer.connected() ? state.peer : null;
  };

  const peerEpochFor = (hostId: HostIdInput | null): number => {
    const id = relativeHost(hostId, primaryHost()?.serverId);
    return id ? readEpoch(id) : 0;
  };

  const peerHostnameFor = (hostId: HostId): string | null => {
    readEpoch(hostId);
    const state = peers.get(hostId);
    const peer = state?.kind === "active" ? state.peer : (state?.grace?.peer ?? null);
    return peerServerHostname(peer);
  };

  const hostInfoFor = (id: HostIdInput | null): HostInfo => {
    const primary = primaryHost();
    const hostId = relativeHost(id, primary?.serverId);
    const peer = hostId ? hostById().get(hostId) : null;
    const hostname = hostId ? peerHostnameFor(hostId) : null;
    return {
      ...(hostId
        ? { isPrimary: false, hostId }
        : { isPrimary: true, hostId: primary?.serverId ? asHostId(primary.serverId) : null }),
      label: peer
        ? hostDisplayLabel(hostname ? { ...peer, hostname } : peer)
        : hostId || primary?.label.trim() || primaryHostLabel(),
      status: peer?.status ?? (hostId ? "offline" : "online"),
      enabled: peer?.enabled ?? true,
      nextRetryAt: peer?.nextRetryAt ?? null,
    };
  };

  const hostRawTargetFor = (id: HostIdInput | null): string | null => {
    const hostId = relativeHost(id, primaryHost()?.serverId);
    if (!hostId) return null;
    const peer = hostById().get(hostId);
    if (!peer) return null;
    const hostname = peerHostnameFor(hostId);
    return hostTargetDetail(hostname ? { ...peer, hostname } : peer);
  };

  const peerSnapshot = (input: HostIdInput | HostSummary, originConnected = true) => {
    const host = typeof input === "string" ? (hostById().get(asHostId(input)) ?? null) : input;
    const id = relativeHost(
      typeof input === "string" ? input : (input.serverId ?? null),
      primaryHost()?.serverId,
    );
    const enabled = !!id && !!host?.enabled && host.status !== "disabled";
    const online = enabled && host.status === "online";
    const channel = online ? getChannel(id) : null;
    const facts = projectPeer(host, channel, originConnected, loaded());
    const state = id ? peers.get(id) : null;
    if (!facts.listsSettled) graceTick();
    const display = facts.listsSettled ? channel : state?.grace?.peer;
    const awaitingLists = !facts.threadsAuthoritative || !facts.locationsSettled;
    const loading = facts.link === "loading";
    if (online && !channel) attemptTick();
    return {
      ...facts,
      hostname: id ? (peerHostnameFor(id) ?? facts.hostname) : facts.hostname,
      retryAt: online && state?.kind === "retrying" ? state.deadline : facts.retryAt,
      display: display ? { threads: display.threads, locations: display.locations } : null,
      epoch: id ? readEpoch(id) : 0,
      waitForNavigation:
        loading || (online && (channel ? awaitingLists : state?.kind === "opening")),
      protectSelection: loading || (enabled && awaitingLists),
      expected: loading || (enabled && (facts.link !== "offline" || !!display)),
    };
  };

  const ensureAttached = (origin: HostPoolOrigin) => {
    if (activeOrigin === origin && releaseHosts) return;
    attach(origin);
  };

  return {
    loaded,
    primaryHost,
    hosts,
    onlinePeers: () => onlinePeers(),
    multiHostActive,
    setRemoteTerminals: (source: (() => boolean) | null) => {
      setRemoteTerminals(() => source);
    },
    hostById,
    peerEpoch,
    peerEpochFor,
    connectedChannels,
    listedChannels,
    peerSnapshot,
    isPeerExpected: (id: HostIdInput) => peerSnapshot(id).expected,
    getChannel,
    isPeerPending: (id: HostIdInput) => peerSnapshot(id).waitForNavigation,
    isPeerOfflineOrPending: (id: HostIdInput) => peerSnapshot(id).protectSelection,
    hostLabelFor: (id: HostId | null) => hostInfoFor(id).label,
    hostRawTargetFor,
    hostInfoFor,
    addHost,
    updateHost,
    setPrimaryHostLabel,
    removeHost,
    refreshHosts,
    attach,
    ensureAttached,
    detach,
  };
}

export type HostPool = StoreAccessors<ReturnType<typeof createHostPool>>;
export type PeerSnapshot = ReturnType<HostPool["peerSnapshot"]>;
