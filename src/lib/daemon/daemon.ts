import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import { createRenApi, type RenAgent, type RenWorkspace } from "@ren/client";
import { DaemonClient, DaemonRpcError } from "@ren/client/internal/daemon-client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
import { createWebDeflateRawCodec } from "@ren/protocol/web-frame-codec";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import { isCoarsePointer } from "../platform/media";
import { nativeShell } from "../platform/platform";
import { createHostPool, type HostPool } from "./hostPool";
import {
  hostIdFromKey,
  parseHostKey,
  scopeRemoteThread,
  scopeRemoteLocation,
  type HostId,
  type HostIdInput,
  type HostKeyInput,
  type HostConnection,
} from "./hostRef";
import {
  isDaemonConnectionError,
  type RenDaemonClient,
  type RoutedRenDaemonClient,
} from "./client";
import { getHostConfigStore } from "./hostConfigStore";
import { createHostRouting, type AlternateAccount, type ResolvedThreadTarget } from "./hostRouting";
import { createHostSession, type HostSessionConnection } from "./hostSession";
import { createMergedList } from "./mergedList";
import { createThreadCache } from "./threadCache";
import { applyThreadDelta, applyLocationDelta } from "./threadList";
import { normalizeThreadTitle, sortThreads } from "./threads";

export type {
  AdminClient,
  DictationEventHandlers,
  HarnessSubagentInfo,
  HarnessSubagentRow,
  HarnessSubagentTimelineEvent,
  HarnessSubagentUpdate,
  RenDaemonClient,
  RoutedRenDaemonClient,
} from "./client";

const THREAD_PAGE_SIZE = 200;
const BROWSER_CONNECT_TIMEOUT_MS = 8_000;
export const MOBILE_LIVENESS_HEARTBEAT_INTERVAL_MS = 20_000;

export function resolveLivenessHeartbeatIntervalMs(): number | undefined {
  return nativeShell()?.platform === "ios" || isCoarsePointer()
    ? MOBILE_LIVENESS_HEARTBEAT_INTERVAL_MS
    : undefined;
}
export type { HostSettingsContext, ResolvedThreadTarget } from "./hostRouting";
export type { HostProfiles, ProfileInput } from "./profiles";
export type { ProjectsHost } from "./projects";

export type DaemonConnState = "connecting" | "reconnecting" | "connected" | "error";

export type RewindMode = Parameters<DaemonClient["rewindAgent"]>[2];
type ForkOptions = NonNullable<Parameters<DaemonClient["buildAgentForkContext"]>[1]>;
export type ForkBoundary =
  | Required<Pick<ForkOptions, "boundaryMessageId">>
  | Required<Pick<ForkOptions, "boundaryCursor">>;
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

interface DaemonConnection extends HostConnection {
  primaryClient: RenDaemonClient;
  client: RoutedRenDaemonClient;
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

interface DaemonStoreOptions {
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

export type DaemonStore = StoreAccessors<ReturnType<typeof createDaemonStore>>;

export function createDaemonStore(options: DaemonStoreOptions) {
  const [connState, setConnState] = createSignal<DaemonConnState>("connecting");
  const [error, setError] = createSignal<string | null>(null);
  const [initialLoaded, setInitialLoaded] = createSignal(false);
  const [selectedId, setSelectedIdSignal] = createSignal<string | null>(loadSelectedThreadId());
  const [clientEpoch, setClientEpoch] = createSignal(0);

  const setSelectedId = (id: HostKeyInput | null) => {
    setSelectedIdSignal(id);
    saveSelectedThreadId(id);
  };

  const [connection, publishConnection] = createSignal<DaemonConnection | null>(null);
  let currentConnection: DaemonConnection | null = null;
  const activeConn = () => currentConnection;
  const setConnection = (next: DaemonConnection | null) => {
    currentConnection = next;
    publishConnection(next);
  };
  let unsubStatus: (() => void) | null = null;
  let connectSeq = 0;

  let bootCommitted = false;
  let auxSettled = false;
  let pendingThreads: RenAgent[] | null = null;
  let pendingLocations: RenWorkspace[] | null = null;

  const isCurrent = (seq: number, conn: DaemonConnection) =>
    seq === connectSeq && activeConn() === conn;

  const admitContext: DaemonAdmitContext = {
    primaryHostId: () => primaryHostId(),
    threads: () => threads(),
  };

  const threadCache = createThreadCache();
  const admitThreadFor = (
    thread: RenAgent,
    hostId: HostId | null,
    daemon: DaemonClient | null,
  ): RenAgent => {
    const hydrated = threadCache.hydrate(hostId ?? primaryHostId(), thread);
    return options.admitThread
      ? options.admitThread(hydrated, hostId, daemon, admitContext)
      : hydrated;
  };

  const admitThread = (thread: RenAgent): RenAgent =>
    admitThreadFor(thread, null, activeConn()?.daemon ?? null);

  const [threadListRevision, notifyListed] = createSignal(undefined, { equals: false });
  const primarySession = createHostSession({
    hostId: null,
    connection: activeConn,
    admitThread,
    onThreadsApplied: notifyListed,
    refreshThreads: () => refreshThreads(),
    parseAlternateAccounts: options.parseAlternateAccounts,
    onHarnessConfigs: options.onPrimaryHarnessConfigs,
  });
  const {
    threadList,
    projects,
    alternateAccounts,
    projectsHost,
    profiles: profileStore,
  } = primarySession;
  const { threads: primaryThreads, locations: primaryLocations } = threadList;

  const hostPool: HostPool = createHostPool({
    admitPeerThread: (hostId, thread, daemon) => admitThreadFor(thread, hostId, daemon),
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
    resolveThreadTarget: targetForKey,
    resolveHostKey,
    createRoutedClient,
    getClientForHost,
    getRoutedClientForHost,
    getClientForThread,
    getHostContext,
  } = createHostRouting({
    hostPool,
    connection,
    connected: () => connState() === "connected",
    primaryContext: () => ({
      loaded: initialLoaded() && primarySession.projectSnapshot.hasSuccessfulList(),
      projectsFailed: primarySession.projectsFailed(),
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

  createEffect(
    () => {
      if (!initialLoaded()) return null;
      const primary = primaryHostId();
      const lists = hostPool
        .connectedChannels()
        .filter((peer) => peer.threadsAuthoritative())
        .map((peer) => ({ hostId: peer.hostId, list: peer.threads() }));
      if (primary) lists.unshift({ hostId: primary, list: primaryThreads() });
      return { lists, selected: parseHostKey(selectedId() ?? ""), primary };
    },
    (snapshot) => {
      if (!snapshot) return;
      const { lists, selected, primary } = snapshot;
      for (const { hostId, list } of lists)
        threadCache.sync(
          hostId,
          list,
          (selected.hostId ?? primary) === hostId ? selected.rawId : null,
        );
    },
  );

  createEffect(
    threadListRevision,
    () => {
      const change = untrack(() => {
        const current = selectedId();
        const hostId = hostIdFromKey(current);
        if (hostId && hostPool.isPeerOfflineOrPending(hostId)) return null;
        return { current, next: options.reconcileSelectedId(current) };
      });
      if (change && change.current !== change.next) setSelectedId(change.next);
    },
    { defer: true },
  );

  createEffect(
    () => {
      if (!initialLoaded()) return undefined;
      const current = selectedId();
      const host = hostIdFromKey(current);
      if (!host || hostPool.isPeerOfflineOrPending(host)) return undefined;
      threads();
      return { current, next: options.reconcileSelectedId(current) };
    },
    (change) => {
      if (change && change.current !== change.next) setSelectedId(change.next);
    },
  );

  const maybeCommitBoot = () => {
    if (bootCommitted || !auxSettled || pendingThreads === null || pendingLocations === null) {
      return;
    }
    const nextLocations = pendingLocations;
    const nextThreads = pendingThreads;
    pendingLocations = null;
    pendingThreads = null;
    bootCommitted = true;
    threadList.applyLocations(nextLocations);
    threadList.applyThreads(nextThreads);
    setInitialLoaded(true);
    options.onThreadsListed?.(nextThreads);
  };

  const resolveThreadTarget = (key: HostKeyInput) => targetForKey(key, activeConn(), threadList);

  const isCurrentTarget = ({ hostId, daemon }: ResolvedThreadTarget) =>
    (hostId ? hostPool.getChannel(hostId) : activeConn())?.daemon === daemon;

  const upsertPrimaryThread = (daemon: DaemonClient, thread: RenAgent) => {
    if (activeConn()?.daemon === daemon) threadList.upsertLocalThread(thread);
  };

  const upsertPrimaryLocation = (daemon: DaemonClient, location: RenWorkspace) => {
    if (activeConn()?.daemon === daemon) threadList.upsertLocalLocation(location);
  };

  const patchLocalThread = (threadId: HostKeyInput, patch: Partial<RenAgent>) => {
    const route = resolveHostKey(threadId);
    if (route) (route.peer?.threadList ?? threadList).patchThread(route.rawId, patch);
  };

  const patchThreadStatus = (threadId: HostKeyInput, status: RenAgent["status"]) => {
    const existing = threads().find((a) => a.id === threadId);
    if (!existing || existing.status === status) return;
    patchLocalThread(threadId, { status });
  };

  const refreshThreads = async () => {
    if (!activeConn()) return;
    for (const peer of untrack(hostPool.connectedChannels)) {
      void peer.threadList.refreshThreads();
    }
    await threadList.refreshThreads();
  };

  const sessionConnectionOf = (conn: DaemonConnection): HostSessionConnection => ({
    daemon: conn.daemon,
    api: conn.api,
    client: conn.primaryClient,
  });

  const refreshAuxSnapshots = async (seq: number, conn: DaemonConnection) => {
    await primarySession.refreshAux(sessionConnectionOf(conn), () => isCurrent(seq, conn));
    if (!isCurrent(seq, conn)) return;
    if (!auxSettled) {
      auxSettled = true;
      maybeCommitBoot();
    }
  };

  const renameThread = async (threadId: HostKeyInput, name: string) => {
    const target = resolveThreadTarget(threadId);
    const trimmed = normalizeThreadTitle(name);
    if (!trimmed) return;
    await target.daemon.updateAgent(target.rawId, { name: trimmed });
    if (isCurrentTarget(target)) target.threadList.patchThread(target.rawId, { title: trimmed });
  };

  const rewindThread = async (threadId: HostKeyInput, messageId: string, mode: RewindMode) => {
    const target = resolveThreadTarget(threadId);
    await target.daemon.rewindAgent(target.rawId, messageId, mode);
  };

  const buildForkContext = async (
    threadId: HostKeyInput,
    boundary?: ForkOptions,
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
    target.threadList.patchThread(target.rawId, { labels });
  };

  const updateThreadLabels = async (threadId: HostKeyInput, labels: Record<string, string>) => {
    const target = resolveThreadTarget(threadId);
    await target.daemon.updateAgent(target.rawId, { labels });
    if (!isCurrentTarget(target)) return;
    const current = threads().find((a) => a.id === threadId)?.labels ?? {};
    target.threadList.patchThread(target.rawId, { labels: { ...current, ...labels } });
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
      setError(errorText(err, { fallback: i18n().t("locations.daemon.error.couldNotConnect") }));
      setConnState("error");
    }
  };

  const ensureSubscriptions = (seq: number, conn: DaemonConnection) => {
    primarySession.ensureObservers(sessionConnectionOf(conn), {
      isCurrent: () => isCurrent(seq, conn),
      onLocationsSnapshot: (entries) => {
        if (!bootCommitted) {
          pendingLocations = entries;
          maybeCommitBoot();
          return;
        }
        threadList.applyLocations(entries);
      },
      onLocationsUpdate: (payload) => {
        if (!bootCommitted) {
          if (pendingLocations === null) return;
          pendingLocations = applyLocationDelta(pendingLocations, payload);
          return;
        }
        threadList.applyLocationUpdate(payload);
      },
      onLocationsError: handleBootSubError,
      onThreadsSnapshot: (sorted) => {
        if (!bootCommitted) {
          pendingThreads = sorted;
          maybeCommitBoot();
          return;
        }
        threadList.applyThreads(sorted);
        options.onThreadsListed?.(sorted);
      },
      onThreadsUpdate: (payload) => {
        if (!bootCommitted) {
          if (pendingThreads === null) return;
          pendingThreads = applyThreadDelta(pendingThreads, payload, admitThread);
          return;
        }
        threadList.applyThreadUpdate(payload);
      },
      onThreadsError: handleBootSubError,
    });
    hostPool.ensureAttached(conn);
  };

  const epochForHost = (hostId: HostIdInput | null): number =>
    clientEpoch() + hostPool.peerEpochFor(hostId);

  const openConnection = (): DaemonConnection => {
    const codec = createWebDeflateRawCodec();
    const livenessHeartbeatIntervalMs = resolveLivenessHeartbeatIntervalMs();
    const daemon = new DaemonClient({
      url: defaultDaemonWsUrl(),
      clientId: crypto.randomUUID(),
      clientType: "browser",
      connectTimeoutMs: BROWSER_CONNECT_TIMEOUT_MS,
      frameCodecs: codec ? [codec] : [],
      ...(livenessHeartbeatIntervalMs !== undefined ? { livenessHeartbeatIntervalMs } : {}),
      reconnect: {
        enabled: true,
        baseDelayMs: 400,
        maxDelayMs: 5000,
      },
    });
    const api = createRenApi(daemon);
    const primaryClient = primarySession.createClient(daemon, api, (thread) =>
      upsertPrimaryThread(daemon, thread),
    );
    return { daemon, api, primaryClient, client: createRoutedClient(primaryClient) };
  };

  const failConnection = (err: unknown) => {
    setConnState("error");
    setError(errorText(err, { fallback: "" }));
  };

  const connect = async () => {
    const mySeq = ++connectSeq;
    const resuming = untrack(initialLoaded);
    setConnState(resuming ? "reconnecting" : "connecting");
    setError(null);

    let conn: DaemonConnection;
    try {
      conn = openConnection();
    } catch (err) {
      dispose();
      failConnection(err);
      return;
    }

    try {
      dispose();
      setConnection(conn);
      setClientEpoch((n) => n + 1);
      let sawConnected = false;
      let sawDisconnect = false;

      unsubStatus = conn.daemon.subscribeConnectionStatus((state) => {
        if (!isCurrent(mySeq, conn)) return;
        if (state.status === "connected") {
          sawConnected = true;
          setConnState("connected");
          setError(null);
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
          primarySession.projectSnapshot.invalidate();
          profileStore.markStale();
          getHostConfigStore(conn.primaryClient).cancelPending();
          setConnState(state.nextRetryAt ? "reconnecting" : "error");
          if (!state.nextRetryAt && state.reason) {
            setError(state.reason);
          }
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
    threadCache.flush();
    bootCommitted = false;
    auxSettled = false;
    pendingThreads = null;
    pendingLocations = null;
    if (unsubStatus) {
      unsubStatus();
      unsubStatus = null;
    }
    primarySession.releaseObservers();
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
    primarySession.reset();
  };

  const getClient = () => connection()?.client ?? null;

  return {
    connState,
    clientEpoch,
    error,
    threads,
    threadCache,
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
    getRoutedClientForHost,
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
  return isDaemonConnectionError(err) && err.code === "DAEMON_CONNECTION_LOST";
}

export type { DaemonClient };
