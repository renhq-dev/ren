import { batch, createEffect, createMemo, createSignal, untrack } from "solid-js";
import {
  createRenApi,
  type RenAgent,
  type RenApi,
  type RenProject,
  type RenWorkspace,
} from "@ren/client";
import {
  DaemonClient,
  DaemonConnectionError,
  DaemonRpcError,
} from "@ren/client/internal/daemon-client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
import { createWebDeflateRawCodec } from "@ren/protocol/web-frame-codec";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import { createHostPool, type HostPool, type PeerChannel } from "./hostPool";
import {
  isRemoteHostKey,
  parseHostKey,
  scopeRemoteThread,
  scopeRemoteLocation,
  type HostId,
  type HostIdInput,
  type HostKeyInput,
  type RawId,
} from "./hostRef";
import {
  createRenDaemonClient,
  type ManagedSub,
  type RenDaemonClient,
  type RoutedRenDaemonClient,
} from "./client";
import { createHostRouting, type AlternateAccount } from "./hostRouting";
import { createMergedList } from "./mergedList";
import { observePluginNotices } from "./pluginNotices";
import { createProfilesStore } from "./profiles";
import { createProjectsHost, observeProjects } from "./projects";
import {
  applyThreadDelta,
  applyLocationDelta,
  createThreadList,
  type ThreadList,
} from "./threadList";
import { normalizeThreadTitle, sortThreads } from "./threads";

export type {
  AdminClient,
  DictationEventHandlers,
  HarnessSubagentInfo,
  HarnessSubagentRow,
  HarnessSubagentTimelineEvent,
  HarnessSubagentUpdate,
  RenDaemonClient,
} from "./client";

const THREAD_PAGE_SIZE = 200;
const BROWSER_CONNECT_TIMEOUT_MS = 8_000;
export type { AlternateAccount, HostSettingsContext } from "./hostRouting";
export type { HostProfiles, ProfileInput } from "./profiles";
export type { ProjectsHost } from "./projects";

export type DaemonConnState = "connecting" | "reconnecting" | "connected" | "error";

export type RewindMode = "conversation" | "files" | "both";
export type ForkBoundary = Parameters<DaemonClient["buildAgentForkContext"]>[1];
export type ForkContextAttachment = NonNullable<
  Awaited<ReturnType<DaemonClient["buildAgentForkContext"]>>["attachment"]
>;

function defaultDaemonWsUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

const SELECTED_THREAD_KEY = "ren.selectedAgent.v1";

function loadSelectedThreadId(): string | null {
  const trimmed = readStoredItem(SELECTED_THREAD_KEY)?.trim();
  return trimmed || null;
}

function saveSelectedThreadId(id: string | null): void {
  writeStoredItem(SELECTED_THREAD_KEY, id || null);
}

export interface DaemonConnection {
  daemon: DaemonClient;
  api: RenApi;
  primaryClient: RenDaemonClient;
  client: RoutedRenDaemonClient;
}

export interface ResolvedThreadTarget {
  hostId: HostId | null;
  rawId: RawId;
  daemon: DaemonClient;
  api: RenApi;
  threadList: ThreadList;
  peer: PeerChannel | null;
}

export interface DaemonAdmitContext {
  primaryHostId: () => HostId | null;
  threads: () => RenAgent[];
}

export function sortMergedLocations(
  locations: readonly RenWorkspace[],
  hostOrder?: ReadonlyMap<string, number>,
): RenWorkspace[] {
  return locations.toSorted((a, b) => {
    const hostA = parseHostKey(a.id).hostId;
    const hostB = parseHostKey(b.id).hostId;
    if (hostA !== hostB) {
      if (hostA === null) return -1;
      if (hostB === null) return 1;
      const orderA = hostOrder?.get(hostA) ?? Number.MAX_SAFE_INTEGER;
      const orderB = hostOrder?.get(hostB) ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      return hostA.localeCompare(hostB);
    }
    return a.id.localeCompare(b.id);
  });
}

export interface DaemonStoreOptions {
  reconcileSelectedId: (currentId: string | null) => string | null;
  onThreadsListed?: ((threads: readonly RenAgent[]) => void) | undefined;
  admitThread?:
    | ((
        thread: RenAgent,
        hostId: HostId | null,
        daemon: DaemonClient | null,
        context: DaemonAdmitContext,
      ) => RenAgent)
    | undefined;
  onReconnected?: ((client: RoutedRenDaemonClient) => void) | undefined;
  parseAlternateAccounts?:
    | ((harnessConfigs: Record<string, unknown> | undefined) => AlternateAccount[])
    | undefined;
  onPrimaryHarnessConfigs?:
    | ((harnessConfigs: Record<string, unknown> | undefined) => void)
    | undefined;
}

export function createDaemonStore(options: DaemonStoreOptions) {
  const [connState, setConnState] = createSignal<DaemonConnState>("connecting");
  const [error, setError] = createSignal<string | null>(null);
  const [projects, setProjects] = createSignal<RenProject[]>([]);
  const [alternateAccounts, setAlternateAccounts] = createSignal<AlternateAccount[]>([]);
  const [initialLoaded, setInitialLoaded] = createSignal(false);
  const [selectedId, setSelectedIdSignal] = createSignal<string | null>(loadSelectedThreadId());
  const [clientEpoch, setClientEpoch] = createSignal(0);

  const setSelectedId = (id: HostKeyInput | null) => {
    setSelectedIdSignal(id);
    saveSelectedThreadId(id);
  };

  const [connection, setConnection] = createSignal<DaemonConnection | null>(null);
  const activeConn = () => untrack(connection);
  let unsubStatus: (() => void) | null = null;
  let projectsSub: ManagedSub | null = null;
  let releasePluginNotices: (() => void) | null = null;
  let threadsSub: ManagedSub | null = null;
  let locationsSub: ManagedSub | null = null;
  let connectSeq = 0;

  let bootCommitted = false;
  let auxSettled = false;
  let pendingThreads: RenAgent[] | null = null;
  let pendingLocations: RenWorkspace[] | null = null;

  const threadList = createThreadList({
    connection: activeConn,
    admitThread: (thread) => admitThread(thread),
    onThreadsApplied: () => reconcileSelection(),
  });
  const { threads: primaryThreads, locations: primaryLocations } = threadList;

  const isCurrent = (seq: number, conn: DaemonConnection) =>
    seq === connectSeq && activeConn() === conn;

  const admitContext: DaemonAdmitContext = {
    primaryHostId: () => primaryHostId(),
    threads: () => threads(),
  };

  const admitThreadFor = (
    thread: RenAgent,
    hostId: HostId | null,
    daemon: DaemonClient | null,
  ): RenAgent =>
    options.admitThread ? options.admitThread(thread, hostId, daemon, admitContext) : thread;

  const hostPool: HostPool = createHostPool({
    admitPeerThread: (hostId, thread) => {
      const peer = hostPool.getChannel(hostId);
      return admitThreadFor(thread, hostId, peer?.daemon ?? null);
    },
    onPeerThreadsListed: (hostId, listed) => {
      const selfId = primaryHostId();
      options.onThreadsListed?.(
        listed.map((agent) => mergedThreads.scopeItem(agent, hostId, selfId)),
      );
    },
    parseAlternateAccounts: options.parseAlternateAccounts,
  });

  const {
    primaryHostId,
    remoteHostId,
    createRoutedClient,
    getClientForHost,
    getClientForThread,
    getHostContext,
  } = createHostRouting({
    hostPool,
    connection,
    connected: () => connState() === "connected",
    primaryContext: () => ({
      projects: projects(),
      locations: primaryLocations(),
      profiles: profileStore.handle,
      alternateAccounts: alternateAccounts(),
    }),
  });

  const peerHostOrder = createMemo(() => {
    const order = new Map<string, number>();
    for (const [index, host] of hostPool.hosts().entries()) {
      if (host.serverId) order.set(host.serverId, index);
    }
    return order;
  });
  const orderedPeerChannels = createMemo(() => {
    const order = peerHostOrder();
    return hostPool.listedChannels().toSorted((a, b) => {
      const orderA = order.get(a.hostId) ?? Number.MAX_SAFE_INTEGER;
      const orderB = order.get(b.hostId) ?? Number.MAX_SAFE_INTEGER;
      return orderA - orderB || a.hostId.localeCompare(b.hostId);
    });
  });

  const mergedThreads = createMergedList<RenAgent>({
    local: primaryThreads,
    peers: hostPool.listedChannels,
    peerItems: (peer) => peer.threads(),
    primaryHostId,
    scope: scopeRemoteThread,
    sort: sortThreads,
  });
  const mergedLocations = createMergedList<RenWorkspace>({
    local: primaryLocations,
    peers: orderedPeerChannels,
    peerItems: (peer) => peer.locations(),
    primaryHostId,
    scope: scopeRemoteLocation,
    sort: (items) => sortMergedLocations(items, peerHostOrder()),
  });
  const threads = mergedThreads.items;
  const locations = mergedLocations.items;

  const admitThread = (thread: RenAgent): RenAgent =>
    admitThreadFor(thread, null, activeConn()?.daemon ?? null);

  const reconcileSelection = () => {
    const current = selectedId();
    if (current && isRemoteHostKey(current)) {
      const hostId = parseHostKey(current).hostId;
      if (hostId && hostPool.isPeerOfflineOrPending(hostId)) return;
    }
    const reconciled = options.reconcileSelectedId(current);
    if (reconciled !== current) {
      setSelectedId(reconciled);
    }
  };

  createEffect(() => {
    if (!initialLoaded()) return;
    const current = selectedId();
    if (!current || !isRemoteHostKey(current)) return;
    hostPool.loaded();
    hostPool.peerEpoch();
    for (const peer of hostPool.connectedChannels()) peer.threadsLoaded();
    threads();
    reconcileSelection();
  });

  const maybeCommitBoot = () => {
    if (bootCommitted || !auxSettled || pendingThreads === null || pendingLocations === null) {
      return;
    }
    const nextLocations = pendingLocations;
    const nextThreads = pendingThreads;
    pendingLocations = null;
    pendingThreads = null;
    bootCommitted = true;
    batch(() => {
      threadList.applyLocations(nextLocations);
      threadList.applyThreads(nextThreads);
      setInitialLoaded(true);
    });
    options.onThreadsListed?.(nextThreads);
  };

  const resolveThreadTarget = (key: HostKeyInput): ResolvedThreadTarget => {
    const { hostId: keyHostId, rawId } = parseHostKey(key);
    const hostId = remoteHostId(keyHostId);
    if (!hostId) {
      const conn = activeConn();
      if (!conn) throw new Error(i18n().t("errors.common.notConnected"));
      return {
        hostId,
        rawId,
        daemon: conn.daemon,
        api: conn.api,
        threadList,
        peer: null,
      };
    }
    const peer = hostPool.getChannel(hostId);
    if (!peer) throw new Error(i18n().t("errors.common.hostOffline"));
    return { hostId, rawId, daemon: peer.daemon, api: peer.api, threadList: peer.threadList, peer };
  };

  const isCurrentTarget = ({ hostId, daemon }: ResolvedThreadTarget) =>
    (hostId ? hostPool.getChannel(hostId) : activeConn())?.daemon === daemon;

  const upsertPrimaryThread = (daemon: DaemonClient, thread: RenAgent) => {
    if (activeConn()?.daemon === daemon) threadList.upsertLocalThread(thread);
  };

  const upsertPrimaryLocation = (daemon: DaemonClient, location: RenWorkspace) => {
    if (activeConn()?.daemon === daemon) threadList.upsertLocalLocation(location);
  };

  const patchLocalThread = (threadId: HostKeyInput, patch: Partial<RenAgent>) => {
    const { hostId, rawId } = parseHostKey(threadId);
    const remoteId = remoteHostId(hostId);
    const target = remoteId ? hostPool.getChannel(remoteId)?.threadList : threadList;
    target?.patchThread(rawId, patch);
  };

  const patchThreadStatus = (threadId: HostKeyInput, status: RenAgent["status"]) => {
    const existing = threads().find((a) => a.id === threadId);
    if (!existing || existing.status === status) return;
    patchLocalThread(threadId, { status });
  };

  const refreshThreads = async () => {
    if (!activeConn()) return;
    for (const peer of hostPool.connectedChannels()) {
      void peer.threadList.refreshThreads();
    }
    await threadList.refreshThreads();
  };

  const commitHarnessConfigs = (harnessConfigs: Record<string, unknown> | undefined) => {
    const next = options.parseAlternateAccounts
      ? options.parseAlternateAccounts(harnessConfigs)
      : [];
    batch(() => {
      options.onPrimaryHarnessConfigs?.(harnessConfigs);
      setAlternateAccounts(next);
    });
  };

  const profileStore = createProfilesStore(activeConn, commitHarnessConfigs);

  const refreshAuxSnapshots = async (seq: number, conn: DaemonConnection) => {
    const [, applyProfiles] = await Promise.all([
      conn.api.projects.list().then(
        (res) => {
          if (isCurrent(seq, conn)) setProjects(res.projects);
        },
        () => {},
      ),
      profileStore.capture(conn.api),
    ]);
    if (!isCurrent(seq, conn)) return;
    applyProfiles();
    if (!auxSettled) {
      auxSettled = true;
      maybeCommitBoot();
    }
  };

  const projectsHost = createProjectsHost({
    connection: activeConn,
    projects,
    setProjects,
    locations: primaryLocations,
    threads: primaryThreads,
    upsertLocation: threadList.upsertLocalLocation,
    refreshLocations: threadList.refreshLocations,
    refreshThreads,
  });

  const renameThread = async (threadId: HostKeyInput, name: string) => {
    const target = resolveThreadTarget(threadId);
    const trimmed = normalizeThreadTitle(name);
    if (!trimmed) return;
    await target.daemon.updateAgent(target.rawId, { name: trimmed });
    if (isCurrentTarget(target)) patchLocalThread(threadId, { title: trimmed });
  };

  const rewindThread = async (threadId: HostKeyInput, messageId: string, mode: RewindMode) => {
    const target = resolveThreadTarget(threadId);
    await target.daemon.rewindAgent(target.rawId, messageId, mode);
  };

  const buildForkContext = async (
    threadId: HostKeyInput,
    boundary?: ForkBoundary,
  ): Promise<ForkContextAttachment> => {
    const target = resolveThreadTarget(threadId);
    const { attachment } = await target.daemon.buildAgentForkContext(target.rawId, boundary);
    if (!attachment) throw new Error(i18n().t("locations.daemon.error.historyDidNotLoad"));
    return attachment;
  };

  const refreshThread = async (threadId: HostKeyInput): Promise<{ historyDiverged: boolean }> => {
    const target = resolveThreadTarget(threadId);
    const { historyDiverged } = await target.daemon.refreshAgent(target.rawId);
    const refreshed = await target.daemon.fetchAgent({ agentId: target.rawId });
    if (refreshed && isCurrentTarget(target)) {
      target.threadList.upsertLocalThread(refreshed.agent);
    }
    return { historyDiverged: Boolean(historyDiverged) };
  };

  const detachThread = async (threadId: HostKeyInput) => {
    const target = resolveThreadTarget(threadId);
    await target.daemon.detachAgent(target.rawId);
    if (!isCurrentTarget(target)) return;
    const {
      [PARENT_AGENT_ID_LABEL]: _parent,
      [PARENT_SERVER_ID_LABEL]: _parentServer,
      ...labels
    } = threads().find((a) => a.id === threadId)?.labels ?? {};
    patchLocalThread(threadId, { labels });
  };

  const updateThreadLabels = async (threadId: HostKeyInput, labels: Record<string, string>) => {
    const target = resolveThreadTarget(threadId);
    await target.daemon.updateAgent(target.rawId, { labels });
    if (!isCurrentTarget(target)) return;
    const current = threads().find((a) => a.id === threadId)?.labels ?? {};
    patchLocalThread(threadId, { labels: { ...current, ...labels } });
  };

  const listAllThreads = async (): Promise<RenAgent[]> => {
    const conn = activeConn();
    if (!conn) throw new Error(i18n().t("errors.common.notConnected"));
    const all: RenAgent[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof conn.daemon.fetchAgents>> =
        await conn.daemon.fetchAgents({
          filter: { includeBackground: true, includeArchived: true },
          sort: [{ key: "created_at", direction: "asc" }],
          page: { limit: THREAD_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
        });
      const { entries, pageInfo } = page;
      all.push(...entries.map((entry) => entry.agent));
      cursor = pageInfo.hasMore ? pageInfo.nextCursor : null;
    } while (cursor);
    return all;
  };

  const handleBootSubError = (err: unknown) => {
    if (!bootCommitted && err instanceof DaemonRpcError) {
      batch(() => {
        setError(errorText(err, { fallback: i18n().t("locations.daemon.error.couldNotConnect") }));
        setConnState("error");
      });
    }
  };

  const attachThreadsSubscription = (
    seq: number,
    conn: DaemonConnection,
    sub: ReturnType<DaemonClient["observeAgents"]>,
  ) => {
    let managed: ManagedSub | null = null;
    const off = sub.subscribe({
      snapshot: (snap) => {
        if (!isCurrent(seq, conn)) return;
        const sorted = threadList.admitThreads(snap.entries.map((e) => e.agent));
        if (!bootCommitted) {
          pendingThreads = sorted;
          maybeCommitBoot();
          return;
        }
        threadList.applyThreads(sorted);
        options.onThreadsListed?.(sorted);
      },
      update: (msg) => {
        if (!isCurrent(seq, conn) || msg.type !== "agent_update") return;
        if (!bootCommitted) {
          if (pendingThreads === null) return;
          pendingThreads = applyThreadDelta(pendingThreads, msg.payload, admitThread);
          return;
        }
        threadList.applyThreadUpdate(msg.payload);
      },
      error: (err) => {
        if (!isCurrent(seq, conn)) return;
        if (threadsSub === managed) threadsSub = null;
        handleBootSubError(err);
      },
    });
    managed = {
      release: () => {
        off();
        void sub.release().catch(() => {});
      },
    };
    threadsSub = managed;
  };

  const attachLocationsSubscription = (
    seq: number,
    conn: DaemonConnection,
    sub: ReturnType<DaemonClient["observeWorkspaces"]>,
  ) => {
    let managed: ManagedSub | null = null;
    const off = sub.subscribe({
      snapshot: (snap) => {
        if (!isCurrent(seq, conn)) return;
        const entries = snap.entries;
        if (!bootCommitted) {
          pendingLocations = entries;
          maybeCommitBoot();
          return;
        }
        threadList.applyLocations(entries);
      },
      update: (msg) => {
        if (!isCurrent(seq, conn) || msg.type !== "workspace_update") return;
        if (!bootCommitted) {
          if (pendingLocations === null) return;
          pendingLocations = applyLocationDelta(pendingLocations, msg.payload);
          return;
        }
        threadList.applyLocationUpdate(msg.payload);
      },
      error: (err) => {
        if (!isCurrent(seq, conn)) return;
        if (locationsSub === managed) locationsSub = null;
        handleBootSubError(err);
      },
    });
    managed = {
      release: () => {
        off();
        void sub.release().catch(() => {});
      },
    };
    locationsSub = managed;
  };

  const ensureSubscriptions = (seq: number, conn: DaemonConnection) => {
    if (!locationsSub) {
      attachLocationsSubscription(seq, conn, conn.daemon.observeWorkspaces());
    }
    if (!threadsSub) {
      attachThreadsSubscription(seq, conn, conn.daemon.observeAgents());
    }
    profileStore.observe(conn.api, () => isCurrent(seq, conn));
    if (!projectsSub) {
      const managed = observeProjects(
        conn.api,
        () => isCurrent(seq, conn),
        setProjects,
        () => {
          if (projectsSub === managed) projectsSub = null;
        },
      );
      projectsSub = managed;
    }
    releasePluginNotices ??= observePluginNotices(conn.daemon, conn.api);
    hostPool.ensureAttached(conn);
  };

  const epochForHost = (hostId: HostIdInput | null): number =>
    clientEpoch() + hostPool.peerEpochFor(hostId);

  const openConnection = (): DaemonConnection => {
    const codec = createWebDeflateRawCodec();
    const daemon = new DaemonClient({
      url: defaultDaemonWsUrl(),
      clientId: crypto.randomUUID(),
      clientType: "browser",
      connectTimeoutMs: BROWSER_CONNECT_TIMEOUT_MS,
      frameCodecs: codec ? [codec] : [],
      reconnect: {
        enabled: true,
        baseDelayMs: 400,
        maxDelayMs: 5000,
      },
    });
    const api = createRenApi(daemon);
    const primaryClient = createRenDaemonClient({
      daemon,
      api,
      projectsHost,
      confirmLocalThread: threadList.confirmLocalThread,
      mergeLocalOptions: threadList.mergeLocalOptions,
      upsertLocalThread: (thread) => upsertPrimaryThread(daemon, thread),
    });
    return { daemon, api, primaryClient, client: createRoutedClient(primaryClient) };
  };

  const failConnection = (err: unknown) => {
    batch(() => {
      setConnState("error");
      setError(errorText(err, { fallback: "" }));
    });
  };

  const connect = async () => {
    const mySeq = ++connectSeq;
    const resuming = untrack(initialLoaded);
    batch(() => {
      setConnState(resuming ? "reconnecting" : "connecting");
      setError(null);
    });

    let conn: DaemonConnection;
    try {
      conn = openConnection();
    } catch (err) {
      batch(() => {
        dispose();
        failConnection(err);
      });
      return;
    }

    try {
      batch(() => {
        dispose();
        setConnection(conn);
        setClientEpoch((n) => n + 1);
      });
      let sawConnected = false;
      let sawDisconnect = false;

      unsubStatus = conn.daemon.subscribeConnectionStatus((state) => {
        if (!isCurrent(mySeq, conn)) return;
        if (state.status === "connected") {
          sawConnected = true;
          batch(() => {
            setConnState("connected");
            setError(null);
          });
          if (sawDisconnect) {
            sawDisconnect = false;
            options.onReconnected?.(conn.client);
            ensureSubscriptions(mySeq, conn);
            void refreshAuxSnapshots(mySeq, conn);
          }
        } else if (state.status === "connecting") {
          setConnState(
            resuming || sawConnected || state.attempt > 1 ? "reconnecting" : "connecting",
          );
        } else if (state.status === "disconnected") {
          sawDisconnect = true;
          if (!bootCommitted) {
            pendingThreads = null;
            pendingLocations = null;
          }
          batch(() => {
            profileStore.markStale();
            setConnState(state.nextRetryAt ? "reconnecting" : "error");
            if (!state.nextRetryAt && state.reason) {
              setError(state.reason);
            }
          });
        }
      });

      await conn.daemon.connect();
      if (!isCurrent(mySeq, conn)) return;
      sawConnected = true;
      setConnState("connected");

      ensureSubscriptions(mySeq, conn);
      await refreshAuxSnapshots(mySeq, conn);
    } catch (err) {
      if (mySeq !== connectSeq) return;
      failConnection(err);
    }
  };

  const verifyConnection = () => {
    const conn = activeConn();
    if (!conn) {
      if (connState() !== "connecting") void connect();
      return;
    }
    conn.daemon.ensureConnected({ verify: true });
  };

  const dispose = () => {
    batch(() => {
      bootCommitted = false;
      auxSettled = false;
      pendingThreads = null;
      pendingLocations = null;
      if (unsubStatus) {
        unsubStatus();
        unsubStatus = null;
      }
      if (threadsSub) {
        threadsSub.release();
        threadsSub = null;
      }
      if (locationsSub) {
        locationsSub.release();
        locationsSub = null;
      }
      projectsSub?.release();
      projectsSub = null;
      releasePluginNotices?.();
      releasePluginNotices = null;
      profileStore.release();
      hostPool.detach();
      const conn = activeConn();
      if (conn) {
        setConnection(null);
        void conn.api
          .dispose()
          .catch(() => {})
          .finally(() => {
            void conn.daemon.close().catch(() => {});
          });
      }
      profileStore.reset();
      commitHarnessConfigs(undefined);
    });
  };

  const getClient = () => connection()?.client ?? null;

  return {
    connState,
    clientEpoch,
    error,
    threads,
    primaryThreads,
    locations,
    primaryLocations,
    projects,
    alternateAccounts,
    hostPool,
    profiles: profileStore.handle,
    initialLoaded,
    selectedId,
    setSelectedId,
    connect,
    refreshThreads,
    verifyConnection,
    projectsHost,
    renameThread,
    rewindThread,
    buildForkContext,
    refreshThread,
    detachThread,
    updateThreadLabels,
    listAllThreads,
    patchThreadStatus,
    dispose,
    getClient,
    getClientForThread,
    getClientForHost,
    epochForHost,
    getHostContext,
    activeConnection: activeConn,
    primaryHostId,
    remoteHostId,
    resolveThreadTarget,
    isCurrentTarget,
    patchLocalThread,
    upsertPrimaryThread,
    upsertPrimaryLocation,
  };
}

export function isDaemonConnectionLost(err: unknown): boolean {
  return err instanceof DaemonConnectionError && err.code === "DAEMON_CONNECTION_LOST";
}

export type { DaemonClient };
