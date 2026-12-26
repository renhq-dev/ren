import { batch, createMemo, createSignal, type Accessor, type Setter } from "solid-js";
import {
  createRenApi,
  type HostAdd,
  type HostDirectory,
  type HostSummary,
  type HostUpdate,
  type RenAgent,
  type RenApi,
  type RenProject,
  type RenWorkspace,
} from "@ren/client";
import { DaemonClient } from "@ren/client/internal/daemon-client";
import { createHostChannelTransport, reconnectWithOrigin } from "@ren/client/internal/hosts";
import {
  asHostId,
  hostDisplayLabel,
  type HostId,
  type HostIdInput,
  type HostInfo,
} from "./hostRef";
import type { AlternateAccount } from "./hostRouting";
import { sortPeerHosts } from "./hostsAdmin";
import { createRenDaemonClient, type ManagedSub, type RenDaemonClient } from "./client";
import { peekHostConfigStore } from "./hostConfigStore";
import { i18n } from "../i18n/runtime";
import { primaryHostLabel } from "./hostOptions";
import { observePluginNotices } from "./pluginNotices";
import { createProfilesStore, type HostProfiles } from "./profiles";
import { createProjectsHost, observeProjects } from "./projects";
import { createThreadList, type ThreadList } from "./threadList";

export interface RoutedHostChannel {
  daemon: DaemonClient;
  api: RenApi;
  dispose: () => Promise<void>;
}

export interface HostPoolOrigin {
  daemon: DaemonClient;
  api: RenApi;
}

export interface PeerChannel {
  hostId: HostId;
  daemon: DaemonClient;
  api: RenApi;
  client: RenDaemonClient;
  threadList: ThreadList;
  threads: Accessor<RenAgent[]>;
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

async function openRoutedHostChannel(
  origin: HostPoolOrigin,
  hostId: HostId,
  signal: AbortSignal,
): Promise<RoutedHostChannel> {
  const isAborted = () => signal.aborted;
  if (isAborted()) throw new Error("Host route canceled");
  const scopeId = crypto.randomUUID();
  const cancel = () => origin.daemon.cancelHostRoute(scopeId);
  signal.addEventListener("abort", cancel, { once: true });
  let routeId: string;
  try {
    routeId = await origin.daemon.openHostRoute(hostId, scopeId);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  if (isAborted()) {
    origin.daemon.closeHostRoute(routeId);
    throw new Error("Host route canceled");
  }
  const frameCodecs = origin.daemon.getFrameCodecs();
  const daemon = new DaemonClient({
    url: "ws://routed-host/ws",
    clientId: scopeId,
    ...(frameCodecs.length > 0 ? { frameCodecs: [...frameCodecs] } : {}),
    transportFactory: createHostChannelTransport(origin.daemon, hostId, scopeId, routeId),
    reconnect: { enabled: false },
  });
  const api = createRenApi(daemon, { signal });
  let stopFollowing = () => {};
  const dispose = async () => {
    stopFollowing();
    try {
      await api.dispose();
    } catch {
      return;
    } finally {
      await daemon.close().catch(() => {});
    }
  };
  try {
    await daemon.connect();
    daemon.setReconnectEnabled(true);
    if (isAborted()) {
      await dispose();
      throw new Error("Host route canceled");
    }
    stopFollowing = reconnectWithOrigin(origin.daemon, daemon);
    return { daemon, api, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}

function createPeerChannel(
  hostId: HostId,
  routed: RoutedHostChannel,
  { admitPeerThread, onPeerThreadsListed, parseAlternateAccounts }: HostPoolOptions,
): PeerChannel {
  const { daemon, api } = routed;
  const [threadsListed, setThreadsListed] = createSignal(false);
  const [locationsListed, setLocationsListed] = createSignal(false);
  const [projectsListed, setProjectsListed] = createSignal(false);
  const threadsLoaded = () => threadsListed() && locationsListed();
  const catalogLoaded = () => projectsListed() && threadsLoaded();
  const [projects, setProjects] = createSignal<RenProject[]>([]);
  const applyProjects = ((next: RenProject[] | ((prev: RenProject[]) => RenProject[])) =>
    batch(() => {
      const updated = setProjects(next);
      setProjectsListed(true);
      return updated;
    })) as Setter<RenProject[]>;
  const [alternateAccounts, setAlternateAccounts] = createSignal<AlternateAccount[]>([]);
  let alive = true;
  let threadsSub: ManagedSub | null = null;
  let locationsSub: ManagedSub | null = null;

  const conn = { daemon, api };
  const connection = () => (alive ? conn : null);

  const threadList = createThreadList({
    connection,
    admitThread: (thread) => (admitPeerThread ? admitPeerThread(hostId, thread) : thread),
  });
  const { threads, locations } = threadList;

  const projectsHost = createProjectsHost({
    hostId,
    connection,
    projects,
    setProjects,
    locations,
    threads,
    upsertLocation: threadList.upsertLocalLocation,
    refreshLocations: threadList.refreshLocations,
    refreshThreads: threadList.refreshThreads,
  });

  const profileStore = createProfilesStore(connection, (providers) => {
    if (alive)
      setAlternateAccounts(parseAlternateAccounts ? parseAlternateAccounts(providers) : []);
  });

  const client = createRenDaemonClient({
    daemon,
    api,
    projectsHost,
    confirmLocalThread: threadList.confirmLocalThread,
    mergeLocalOptions: threadList.mergeLocalOptions,
    upsertLocalThread: threadList.upsertLocalThread,
  });

  const locationsObserver = daemon.observeWorkspaces();
  const offLocations = locationsObserver.subscribe({
    snapshot: (snap) => {
      if (!alive) return;
      batch(() => {
        threadList.applyLocations(snap.entries);
        setLocationsListed(true);
      });
    },
    update: (msg) => {
      if (alive && msg.type === "workspace_update") threadList.applyLocationUpdate(msg.payload);
    },
    error: () => {
      if (alive) setLocationsListed(true);
    },
  });
  locationsSub = {
    release: () => {
      offLocations();
      void locationsObserver.release().catch(() => {});
    },
  };

  const threadsObserver = daemon.observeAgents();
  const offThreads = threadsObserver.subscribe({
    snapshot: (snap) => {
      if (!alive) return;
      const listed = threadList.admitThreads(snap.entries.map((e) => e.agent));
      batch(() => {
        threadList.applyThreads(listed);
        setThreadsListed(true);
      });
      onPeerThreadsListed?.(hostId, listed);
    },
    update: (msg) => {
      if (alive && msg.type === "agent_update") threadList.applyThreadUpdate(msg.payload);
    },
    error: () => {
      if (alive) setThreadsListed(true);
    },
  });
  threadsSub = {
    release: () => {
      offThreads();
      void threadsObserver.release().catch(() => {});
    },
  };

  profileStore.observe(api, () => alive);
  const releasePluginNotices = observePluginNotices(daemon, api);
  let projectsSub: ManagedSub | null = null;
  const watchProjects = () => {
    if (projectsSub || !alive) return;
    const managed = observeProjects(
      api,
      () => alive,
      applyProjects,
      () => {
        if (projectsSub === managed) projectsSub = null;
      },
    );
    projectsSub = managed;
  };
  const listProjects = () =>
    void api.projects.list().then(
      (res) => {
        if (alive) applyProjects(res.projects);
      },
      () => {
        if (alive) setProjectsListed(true);
      },
    );
  watchProjects();
  listProjects();
  let dropped = false;
  let hadPendingConfig = false;
  const offStatus = daemon.subscribeConnectionStatus((state) => {
    if (!alive) return;
    if (state.status === "disconnected") {
      dropped = true;
      hadPendingConfig =
        hadPendingConfig || (peekHostConfigStore(client)?.cancelPending() ?? false);
      return;
    }
    if (state.status !== "connected" || !dropped) return;
    dropped = false;
    watchProjects();
    listProjects();
    const configStore = peekHostConfigStore(client);
    if (configStore && (configStore.loaded() || configStore.error() !== null || hadPendingConfig)) {
      hadPendingConfig = false;
      void configStore.refresh().catch(() => {});
    }
  });
  void profileStore.capture(api).then((applyProfiles) => {
    if (alive) applyProfiles();
  });

  const dispose = async () => {
    if (!alive) return;
    alive = false;
    threadsSub?.release();
    threadsSub = null;
    locationsSub?.release();
    locationsSub = null;
    offStatus();
    projectsSub?.release();
    projectsSub = null;
    profileStore.release();
    releasePluginNotices();
    await routed.dispose();
  };

  return {
    hostId,
    daemon,
    api,
    client,
    threadList,
    threads,
    threadsLoaded,
    catalogLoaded,
    locations,
    projects,
    profiles: profileStore.handle,
    alternateAccounts,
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
  let hostsSub: ManagedSub | null = null;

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

  const publishChannels = () => {
    batch(() => {
      setConnectedChannels([...channels.values()]);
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
        holdDropped(existing);
        publishChannels();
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
        const peer = createPeerChannel(hostId, routed, options);
        channels.set(hostId, peer);
        publishChannels();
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
      if (!channels.has(hostId) && !pending.has(hostId)) {
        void acquirePeer(hostId);
      }
    }
  };

  const applyDirectory = (directory: HostDirectory) => {
    batch(() => {
      setPrimaryHost(directory.self);
      setHosts(sortPeerHosts(directory.hosts));
      setLoaded(true);
    });
    reconcilePeers();
  };

  const fallbackPrimaryFromInfo = (daemon: DaemonClient): HostDirectory["self"] | null => {
    const info =
      typeof daemon.getLastServerInfoMessage === "function"
        ? daemon.getLastServerInfoMessage()
        : null;
    if (!info?.serverId) return null;
    return { serverId: info.serverId, label: info.hostname || info.serverId };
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
        for (const peer of toDispose) holdDropped(peer);
        publishChannels();
      });
      for (const peer of toDispose) void peer.dispose().catch(() => {});
    }
  };

  const releaseHostsSub = () => {
    if (!hostsSub) return;
    hostsSub.release();
    hostsSub = null;
  };

  const attach = (origin: HostPoolOrigin) => {
    const mySeq = ++attachSeq;
    releaseHostsSub();
    teardownAllPeers();
    activeOrigin = origin;

    setPrimaryHost(fallbackPrimaryFromInfo(origin.daemon));
    try {
      const sub = origin.api.hosts.observe();
      let managed: ManagedSub | null = null;
      const off = sub.subscribe({
        snapshot: (dir) => {
          if (mySeq !== attachSeq || activeOrigin !== origin) return;
          applyDirectory(dir);
        },
        update: (msg) => {
          if (mySeq !== attachSeq || activeOrigin !== origin) return;
          if (msg.type === "hosts.changed") {
            applyDirectory(msg.payload.directory);
          }
        },
        error: () => {
          if (mySeq !== attachSeq || activeOrigin !== origin) return;
          if (hostsSub === managed) hostsSub = null;
        },
      });
      managed = {
        release: () => {
          off();
          void sub.release().catch(() => {});
        },
      };
      hostsSub = managed;
    } catch {
      batch(() => {
        setPrimaryHost(fallbackPrimaryFromInfo(origin.daemon));
        setHosts([]);
        setLoaded(true);
      });
    }
  };

  const detach = () => {
    attachSeq++;
    activeOrigin = null;
    releaseHostsSub();
    batch(() => {
      teardownAllPeers();
      for (const { hostId } of droppedChannels()) forgetDropped(hostId);
      setLoaded(false);
      setHosts([]);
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
    peerEpoch();
    return channels.get(asHostId(hostId)) ?? null;
  };

  const peerEpochFor = (hostId: HostIdInput | null): number => {
    if (!hostId || hostId === primaryHost()?.serverId) return 0;
    return peerEpoch();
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
    peerEpoch();
    attemptTick();
    if (!loaded()) return true;
    const primaryId = primaryHost()?.serverId;
    if (primaryId && hostId === primaryId) return false;
    const peer = hosts().find((h) => h.serverId === hostId);
    if (!peer || !peer.enabled || peer.status !== "online") return false;
    const id = asHostId(hostId);
    const ch = channels.get(id);
    if (ch) return !ch.threadsLoaded();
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
    peerEpoch();
    attemptTick();
    if (!loaded()) return true;
    const primaryId = primaryHost()?.serverId;
    if (primaryId && hostId === primaryId) return false;
    const peer = hosts().find((h) => h.serverId === hostId);
    if (!peer || !peer.enabled || peer.status === "disabled") return false;
    if (peer.status !== "online") return true;
    const ch = channels.get(asHostId(hostId));
    if (ch) return !ch.threadsLoaded();
    return true;
  };

  const ensureAttached = (origin: HostPoolOrigin) => {
    if (activeOrigin === origin && hostsSub) return;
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
