import { batch, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import {
  createRenApi,
  type HostAdd,
  type HostDirectory,
  type HostSummary,
  type HostUpdate,
  type RenAgent,
  type RenProject,
  type RenWorkspace,
} from "@ren/client";
import { openRoutedHostClient, type RoutedHostClient } from "@ren/client/internal/hosts";
import {
  asHostId,
  hostDisplayLabel,
  type HostConnection,
  type HostId,
  type HostIdInput,
  type HostInfo,
} from "./hostRef";
import type { AlternateAccount } from "./hostRouting";
import { sortPeerHosts } from "./hostsAdmin";
import { observeWithRenewal } from "./subscriptionRenewal";
import { getHostConfigStore } from "./hostConfigStore";
import { i18n } from "../i18n/runtime";
import { primaryHostLabel } from "./hostOptions";
import { createHostSession, type HostSessionConnection } from "./hostSession";
import type { HostProfiles } from "./profiles";
import type { ThreadList } from "./threadList";

export type RoutedHostChannel = RoutedHostClient;

export type HostPoolOrigin = HostConnection;

export interface PeerChannel extends HostSessionConnection {
  hostId: HostId;
  threadList: ThreadList;
  threads: Accessor<RenAgent[]>;
  connected: Accessor<boolean>;
  generation: Accessor<number>;
  threadsSettled: Accessor<boolean>;
  locationsSettled: Accessor<boolean>;
  threadsAuthoritative: Accessor<boolean>;
  locationsAuthoritative: Accessor<boolean>;
  threadsLoaded: Accessor<boolean>;
  catalogLoaded?: Accessor<boolean>;
  locations: Accessor<RenWorkspace[]>;
  projects: Accessor<RenProject[]>;
  profiles: HostProfiles;
  alternateAccounts: Accessor<AlternateAccount[]>;
  dispose: () => Promise<void>;
}

export interface HostPoolOptions {
  openChannel?: (
    origin: HostPoolOrigin,
    hostId: HostId,
    signal: AbortSignal,
  ) => Promise<RoutedHostChannel>;
  admitPeerThread?: (hostId: HostId, thread: RenAgent) => RenAgent;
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
  onConnectivityChange: () => void,
  { admitPeerThread, onPeerThreadsListed, parseAlternateAccounts }: HostPoolOptions,
): PeerChannel {
  const { daemon, api } = routed;
  const [connected, setConnected] = createSignal(true);
  const [generation, setGeneration] = createSignal(1);
  const [threadsState, setThreadsState] = createSignal<SnapshotState>("pending");
  const [locationsState, setLocationsState] = createSignal<SnapshotState>("pending");
  const [projectsListed, setProjectsListed] = createSignal(false);
  const threadsSettled = () => threadsState() !== "pending";
  const locationsSettled = () => locationsState() !== "pending";
  const threadsAuthoritative = () => threadsState() === "ready";
  const locationsAuthoritative = () => locationsState() === "ready";
  const threadsLoaded = () => threadsSettled() && locationsSettled();
  const catalogLoaded = () =>
    projectsListed() && threadsAuthoritative() && locationsAuthoritative();
  let alive = true;

  let currentConn: HostSessionConnection | null = null;
  const session = createHostSession({
    hostId,
    connection: () => (alive && connected() ? currentConn : null),
    admitThread: (thread) => (admitPeerThread ? admitPeerThread(hostId, thread) : thread),
    parseAlternateAccounts,
  });
  const client = session.createClient(daemon, api);
  const conn: HostSessionConnection = { daemon, api, client };
  currentConn = conn;
  const hostConfig = getHostConfigStore(client);

  const observerHooks = {
    isCurrent: () => alive,
    onLocationsSnapshot: (entries: RenWorkspace[]) => {
      batch(() => {
        session.threadList.applyLocations(entries);
        setLocationsState("ready");
      });
    },
    onLocationsError: () => {
      setLocationsState("stale");
    },
    onThreadsSnapshot: (listed: RenAgent[]) => {
      batch(() => {
        session.threadList.applyThreads(listed);
        setThreadsState("ready");
      });
      onPeerThreadsListed?.(hostId, listed);
    },
    onThreadsError: () => {
      setThreadsState("stale");
    },
  };

  const refresh = () => {
    const current = untrack(generation);
    session.ensureObservers(conn, observerHooks);
    void session.refreshAux(
      conn,
      () => alive && untrack(connected) && untrack(generation) === current,
      {
        onProjectsSettled: () => setProjectsListed(true),
      },
    );
  };
  refresh();
  const offStatus = daemon.subscribeConnectionStatus((state) => {
    const online = state.status === "connected";
    if (!alive || online === untrack(connected)) return;
    batch(() => {
      setConnected(online);
      if (online) {
        setGeneration((n) => n + 1);
        refresh();
      } else {
        if (untrack(threadsAuthoritative)) setThreadsState("stale");
        if (untrack(locationsAuthoritative)) setLocationsState("stale");
        setProjectsListed(false);
        session.profiles.markStale();
        hostConfig.cancelPending();
      }
      onConnectivityChange();
    });
  });

  const dispose = async () => {
    if (!alive) return;
    alive = false;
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
    threadsLoaded,
    catalogLoaded,
    locations: session.threadList.locations,
    projects: session.projects,
    profiles: session.profiles.handle,
    alternateAccounts: session.alternateAccounts,
    dispose,
  };
}

export function createHostPool(options: HostPoolOptions = {}) {
  const openChannel = options.openChannel ?? openRoutedHostChannel;
  const baseRetryDelayMs = options.retryDelayMs ?? 2000;
  const [loaded, setLoaded] = createSignal(false);
  const [primaryHost, setPrimaryHost] = createSignal<HostDirectory["self"] | null>(null, {
    equals: (a, b) => a?.serverId === b?.serverId && a?.label === b?.label,
  });
  const [hosts, setHosts] = createSignal<HostSummary[]>([]);
  const [peerEpoch, setPeerEpoch] = createSignal(0);
  const [attemptTick, setAttemptTick] = createSignal(0);
  const [connectedChannels, setConnectedChannels] = createSignal<readonly PeerChannel[]>([]);
  const [droppedChannels, setDroppedChannels] = createSignal<readonly PeerChannel[]>([]);
  const graceTimers = new Map<HostId, ReturnType<typeof setTimeout>>();

  const channels = new Map<HostId, PeerChannel>();
  const pending = new Map<
    HostId,
    { controller: AbortController; promise: Promise<PeerChannel | null> }
  >();
  const retryTimers = new Map<HostId, { timer: ReturnType<typeof setTimeout>; attempts: number }>();

  let activeOrigin: HostPoolOrigin | null = null;
  let attachSeq = 0;
  let releaseHosts: (() => void) | null = null;

  const onlinePeers = () => {
    const primaryId = primaryHost()?.serverId;
    return hosts().filter(
      (h) => h.enabled && h.status === "online" && Boolean(h.serverId) && h.serverId !== primaryId,
    );
  };

  const multiHost = () => hosts().length > 0;

  const hostById = createMemo<ReadonlyMap<string, HostSummary>>(() => {
    const map = new Map<string, HostSummary>();
    for (const host of hosts()) {
      if (host.serverId) map.set(host.serverId, host);
    }
    return map;
  });

  const epochs = new Map<HostId, ReturnType<typeof createSignal<number>>>();
  const readEpoch = (id: HostId) => {
    const entry = epochs.get(id);
    if (entry) return entry[0]();
    peerEpoch();
    return 0;
  };

  const pruneEpochs = () => {
    const registered = hostById();
    for (const [id, [, invalidate]] of epochs) {
      if (registered.has(id)) continue;
      epochs.delete(id);
      invalidate(0);
    }
  };

  const publishChannels = (...changed: HostId[]) => {
    batch(() => {
      for (const id of changed) {
        const entry = epochs.get(id);
        if (entry) entry[1]((n) => n + 1);
        else epochs.set(id, createSignal(1));
      }
      setConnectedChannels([...channels.values()].filter((peer) => peer.connected()));
      setPeerEpoch((n) => n + 1);
    });
  };

  const forgetDropped = (hostId: HostId) => {
    clearTimeout(graceTimers.get(hostId));
    graceTimers.delete(hostId);
    setDroppedChannels((prev) =>
      prev.some((peer) => peer.hostId === hostId)
        ? prev.filter((peer) => peer.hostId !== hostId)
        : prev,
    );
  };

  const holdDropped = (peer: PeerChannel) => {
    const { hostId } = peer;
    if (!peer.threadsLoaded() || !hostById().get(hostId)?.enabled) return;
    forgetDropped(hostId);
    setDroppedChannels((prev) => [...prev, peer]);
    graceTimers.set(
      hostId,
      setTimeout(() => forgetDropped(hostId), PEER_GRACE_MS),
    );
  };

  const listedChannels = createMemo<readonly PeerChannel[]>(() => {
    const live = connectedChannels().filter((peer) => peer.threadsLoaded());
    const dropped = droppedChannels().filter(
      (peer) => !live.some((entry) => entry.hostId === peer.hostId),
    );
    return dropped.length > 0 ? [...live, ...dropped] : live;
  });

  const clearRetryTimer = (hostId: HostId) => {
    const entry = retryTimers.get(hostId);
    if (!entry) return;
    clearTimeout(entry.timer);
    retryTimers.delete(hostId);
  };

  const scheduleRetry = (hostId: HostId, origin: HostPoolOrigin, seq: number, attempt: number) => {
    clearRetryTimer(hostId);
    const delay = Math.min(baseRetryDelayMs * 2 ** Math.min(attempt, 4), 30_000);
    const timer = setTimeout(() => {
      retryTimers.delete(hostId);
      if (seq !== attachSeq || activeOrigin !== origin) return;
      if (channels.has(hostId) || pending.has(hostId)) return;
      if (!onlinePeers().some((h) => h.serverId === hostId)) return;
      void acquirePeer(hostId, attempt + 1);
    }, delay);
    retryTimers.set(hostId, { timer, attempts: attempt });
  };

  const teardownPeer = (hostId: HostId) => {
    clearRetryTimer(hostId);
    const inflight = pending.get(hostId);
    if (inflight) {
      pending.delete(hostId);
      inflight.controller.abort();
    }
    const existing = channels.get(hostId);
    if (existing) {
      channels.delete(hostId);
      batch(() => {
        if (existing.connected()) holdDropped(existing);
        publishChannels(hostId);
      });
      void existing.dispose().catch(() => {});
    }
  };

  const acquirePeer = (hostId: HostId, attempt = 0): Promise<PeerChannel | null> => {
    const existing = channels.get(hostId);
    if (existing) return Promise.resolve(existing);
    const inflight = pending.get(hostId);
    if (inflight) return inflight.promise;
    const origin = activeOrigin;
    const seq = attachSeq;
    if (!origin) return Promise.resolve(null);
    clearRetryTimer(hostId);

    const controller = new AbortController();
    const promise = (async (): Promise<PeerChannel | null> => {
      try {
        const routed = await openChannel(origin, hostId, controller.signal);
        if (pending.get(hostId)?.controller === controller) {
          pending.delete(hostId);
        }
        const stillOnline =
          seq === attachSeq &&
          activeOrigin === origin &&
          !controller.signal.aborted &&
          onlinePeers().some((h) => h.serverId === hostId);
        if (!stillOnline) {
          void routed.dispose().catch(() => {});
          return null;
        }
        clearRetryTimer(hostId);
        const peer = createPeerChannel(
          hostId,
          routed,
          () => {
            const current = channels.get(hostId);
            if (!current) return;
            if (!current.connected()) holdDropped(current);
            publishChannels(hostId);
          },
          options,
        );
        channels.set(hostId, peer);
        publishChannels(hostId);
        return peer;
      } catch {
        if (pending.get(hostId)?.controller === controller) {
          pending.delete(hostId);
        }
        const shouldRetry =
          seq === attachSeq &&
          activeOrigin === origin &&
          !controller.signal.aborted &&
          onlinePeers().some((h) => h.serverId === hostId);
        if (shouldRetry) {
          scheduleRetry(hostId, origin, seq, attempt);
        }
        setAttemptTick((n) => n + 1);
        return null;
      }
    })();
    pending.set(hostId, { controller, promise });
    return promise;
  };

  const reconcilePeers = () => {
    const byId = hostById();
    for (const { hostId } of droppedChannels()) {
      if (!byId.get(hostId)?.enabled) forgetDropped(hostId);
    }
    const desired = new Set<HostId>();
    for (const host of onlinePeers()) {
      if (host.serverId) desired.add(asHostId(host.serverId));
    }
    for (const hostId of [...channels.keys(), ...pending.keys(), ...retryTimers.keys()]) {
      if (!desired.has(hostId)) teardownPeer(hostId);
    }
    for (const hostId of desired) {
      if (!channels.has(hostId) && !pending.has(hostId) && !retryTimers.has(hostId)) {
        void acquirePeer(hostId);
      }
    }
  };

  const applyDirectory = (directory: HostDirectory) => {
    batch(() => {
      setPrimaryHost(directory.self);
      setHosts(sortPeerHosts(directory.hosts));
      setLoaded(true);
      reconcilePeers();
      pruneEpochs();
    });
  };

  const teardownAllPeers = () => {
    for (const entry of retryTimers.values()) clearTimeout(entry.timer);
    retryTimers.clear();
    for (const entry of pending.values()) entry.controller.abort();
    pending.clear();
    const toDispose = [...channels.values()];
    channels.clear();
    if (toDispose.length > 0) {
      batch(() => {
        for (const peer of toDispose) if (peer.connected()) holdDropped(peer);
        publishChannels(...toDispose.map((peer) => peer.hostId));
      });
      for (const peer of toDispose) void peer.dispose().catch(() => {});
    }
  };

  const attach = (origin: HostPoolOrigin) => {
    const mySeq = ++attachSeq;
    releaseHosts?.();
    teardownAllPeers();
    activeOrigin = origin;
    const info = origin.daemon.getLastServerInfoMessage();
    const primary = info?.serverId
      ? { serverId: info.serverId, label: info.hostname || info.serverId }
      : null;
    if (primary && info?.features?.connectedHosts !== true) {
      releaseHosts = null;
      applyDirectory({ self: primary, hosts: [] });
      return;
    }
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
    batch(() => {
      teardownAllPeers();
      for (const { hostId } of droppedChannels()) forgetDropped(hostId);
      setLoaded(false);
      setHosts([]);
      pruneEpochs();
    });
  };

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

  const updateHost = async (registrationId: string, patch: HostUpdate): Promise<HostSummary> => {
    const origin = activeOrigin;
    if (!origin) throw new Error(i18n().t("errors.common.notConnected"));
    const updated = await origin.api.hosts.update(registrationId, patch);
    await refreshHosts().catch(() => {});
    return updated;
  };

  const removeHost = async (registrationId: string): Promise<void> => {
    const origin = activeOrigin;
    if (!origin) throw new Error(i18n().t("errors.common.notConnected"));
    await origin.api.hosts.remove(registrationId);
    void refreshHosts().catch(() => {});
  };

  const getChannel = (hostId: HostIdInput): PeerChannel | null => {
    const id = asHostId(hostId);
    readEpoch(id);
    const peer = channels.get(id);
    return peer?.connected() ? peer : null;
  };

  const peerEpochFor = (hostId: HostIdInput | null): number => {
    if (!hostId || hostId === primaryHost()?.serverId) return 0;
    return readEpoch(asHostId(hostId));
  };

  const hostLabelFor = (hostId: HostIdInput | null): string => {
    const primary = primaryHost();
    if (!hostId || hostId === primary?.serverId) {
      return primary?.label.trim() || primaryHostLabel();
    }
    const peer = hostById().get(hostId);
    return peer ? hostDisplayLabel(peer) : hostId;
  };

  const hostInfoFor = (hostId: HostIdInput | null): HostInfo | null => {
    const primary = primaryHost();
    if (!hostId || hostId === primary?.serverId) {
      return {
        hostId: primary?.serverId ?? "self",
        label: primary?.label.trim() || primaryHostLabel(),
        isPrimary: true,
        status: "online",
        enabled: true,
        nextRetryAt: null,
      };
    }
    const peer = hostById().get(hostId);
    if (!peer) {
      return {
        hostId,
        label: hostId,
        isPrimary: false,
        status: "offline",
        enabled: true,
        nextRetryAt: null,
      };
    }
    return {
      hostId,
      label: hostDisplayLabel(peer),
      isPrimary: false,
      status: peer.status,
      enabled: peer.enabled,
      nextRetryAt: peer.nextRetryAt,
    };
  };

  const isPeerPending = (hostId: HostIdInput): boolean => {
    attemptTick();
    if (!loaded()) return true;
    const primaryId = primaryHost()?.serverId;
    if (primaryId && hostId === primaryId) return false;
    const peer = hosts().find((h) => h.serverId === hostId);
    if (!peer || !peer.enabled || peer.status !== "online") return false;
    const id = asHostId(hostId);
    const ch = getChannel(id);
    if (ch) return !ch.threadsAuthoritative() || !ch.locationsSettled();
    return pending.has(id);
  };

  const isPeerExpected = (hostId: HostIdInput): boolean => {
    if (!loaded()) return true;
    const peer = hostById().get(hostId);
    if (!peer?.enabled) return false;
    return (
      peer.status === "online" ||
      peer.status === "connecting" ||
      droppedChannels().some((entry) => entry.hostId === hostId)
    );
  };

  const isPeerOfflineOrPending = (hostId: HostIdInput): boolean => {
    if (!loaded()) return true;
    const primaryId = primaryHost()?.serverId;
    if (primaryId && hostId === primaryId) return false;
    const peer = hosts().find((h) => h.serverId === hostId);
    if (!peer || !peer.enabled || peer.status === "disabled") return false;
    if (peer.status !== "online") return true;
    const ch = getChannel(hostId);
    return !ch?.threadsAuthoritative() || !ch.locationsSettled();
  };

  const ensureAttached = (origin: HostPoolOrigin) => {
    if (activeOrigin === origin && releaseHosts) return;
    attach(origin);
  };

  return {
    loaded,
    primaryHost,
    hosts,
    onlinePeers,
    multiHost,
    hostById,
    peerEpoch,
    peerEpochFor,
    connectedChannels,
    listedChannels,
    isPeerExpected,
    getChannel,
    isPeerPending,
    isPeerOfflineOrPending,
    hostLabelFor,
    hostInfoFor,
    addHost,
    updateHost,
    removeHost,
    refreshHosts,
    attach,
    ensureAttached,
    detach,
  };
}

export type HostPool = ReturnType<typeof createHostPool>;
