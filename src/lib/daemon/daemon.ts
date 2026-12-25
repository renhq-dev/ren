import { batch, createEffect, createSignal, untrack } from "solid-js";
import {
  createRenApi,
  type RenAgent,
  type RenApi,
  type RenProject,
  type RenWorkspace,
  type RenWorkspaceHandle,
} from "@ren/client";
import {
  DaemonClient,
  DaemonConnectionError,
  DaemonRpcError,
} from "@ren/client/internal/daemon-client";
import { createWebDeflateRawCodec } from "@ren/protocol/web-frame-codec";
import { reportActionFailure } from "../actionFailure";
import { errorText } from "../errorText";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import {
  parseDisabledBaseHarnesses,
  parseAlternateAccounts,
  type AlternateAccount,
} from "../harnesses/harnessAccounts";
import { setRegisteredAlternateAccounts } from "../harnesses/accountRegistry";
import { normalizeThreadTitle, sortThreads } from "../threads/threads";
import {
  importRecentSession,
  restoreArchivedWorktree,
  resumeArchivedThread,
  type ArchivedWorktree,
  type RecentSession,
} from "../threads/archiveHistory";
import {
  createAttentionClearGuard,
  hasFinishedAttention,
  withoutAttention,
} from "../threads/autoRead";
import { buildWorktreeSource, type NewWorktreeOptions } from "../locations/worktreeOptions";
import type { QueueAttachment } from "../composer/queue";
import { senderLookup } from "../threads/senderLookup";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
import type { ForkBoundary, ForkContextAttachment, RewindMode } from "../threads/threadActions";
import { requestArchiveConfirm } from "../threads/archiveConfirm";
import { worktreeDisplayName } from "../threads/archiveWarnings";
import { archiveWorktreeIfEmpty, type WorktreeArchiveClient } from "../locations/worktreeArchive";
import { primeCachedTimeline } from "../timeline/timelineCache";
import { createHostPool, type HostPool, type PeerChannel } from "./hostPool";
import {
  asRawId,
  isRemoteHostKey,
  parseHostKey,
  scopeRemoteThread,
  scopeRemoteLocation,
  toHostKey,
  type HostId,
  type HostIdInput,
  type HostKey,
  type HostKeyInput,
  type RawId,
  type RawIdInput,
} from "./hostRef";
import {
  createRenDaemonClient,
  type ManagedSub,
  type RenDaemonClient,
  type RoutedRenDaemonClient,
} from "./client";
import { createHostRouting } from "./hostRouting";
import { createMergedList } from "./mergedList";
import { observePluginNotices } from "./pluginNotices";
import { createProfilesStore } from "./profiles";
import { createProjectsHost, observeProjects } from "./projects";
import { applyThreadDelta, applyLocationDelta, createThreadList } from "./threadList";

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
export type { HostSettingsContext } from "./hostRouting";
export type { HostProfiles, ProfileInput } from "./profiles";
export type { ProjectsHost } from "./projects";

export type DaemonConnState = "connecting" | "reconnecting" | "connected" | "error";

export interface CreateThreadOptions {
  mode: "reuse" | "worktree" | "directory";
  rawThreadId: RawIdInput;
  hostId?: HostIdInput;
  locationId?: HostKeyInput;
  projectId?: string;
  directoryPath?: string;
  worktreeOptions?: NewWorktreeOptions | null;
  harnessModel: string;
  permissionId?: string | null;
  thinkingOptionId?: string | null;
  systemPrompt?: string | null;
  options?: Record<string, unknown> | null;
  prompt?: string;
  clientMessageId: string;
  attachments?: QueueAttachment[];
  onLocationCreated: (locationId: string) => void;
}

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

interface DaemonConnection {
  daemon: DaemonClient;
  api: RenApi;
  primaryClient: RenDaemonClient;
  client: RoutedRenDaemonClient;
}

interface DaemonStoreOptions {
  reconcileSelectedId: (currentId: string | null) => string | null;
  canAutoClearAttention?: (thread: RenAgent) => boolean;
  onThreadsListed?: (threads: readonly RenAgent[]) => void;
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

  const attentionClears = createAttentionClearGuard();

  const sendAttentionClear = async (
    daemon: DaemonClient,
    threadKey: HostKey,
    rawId: RawId,
    attentionTimestamp: string | null | undefined,
  ) => {
    const settle = attentionClears.begin(threadKey, attentionTimestamp);
    try {
      await daemon.clearAgentAttention(rawId);
    } catch {
      return;
    } finally {
      settle();
    }
  };

  const admitThreadFor = (
    thread: RenAgent,
    hostId: HostId | null,
    daemon: DaemonClient | null,
  ): RenAgent => {
    if (!thread.requiresAttention) return thread;
    const selfId = primaryHostId();
    const rawId = asRawId(thread.id);
    const key = toHostKey(hostId, rawId, selfId);
    const scoped = hostId ? scopeRemoteThread(thread, hostId, selfId) : thread;
    if (attentionClears.masks({ ...scoped, id: key })) {
      const current = threads().find((a) => a.id === key);
      if (!current?.requiresAttention || attentionClears.masks(current)) {
        return withoutAttention(thread);
      }
      const { requiresAttention, attentionReason, attentionTimestamp } = current;
      return { ...thread, requiresAttention, attentionReason, attentionTimestamp };
    }
    if (!daemon || !hasFinishedAttention(thread) || !options.canAutoClearAttention?.(scoped)) {
      return thread;
    }
    void sendAttentionClear(daemon, key, rawId, thread.attentionTimestamp);
    return withoutAttention(thread);
  };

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
    peers: hostPool.listedChannels,
    peerItems: (peer) => peer.locations(),
    primaryHostId,
    scope: scopeRemoteLocation,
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

  const resolveThreadTarget = (key: HostKeyInput) => {
    const { hostId: keyHostId, rawId } = parseHostKey(key);
    const hostId = remoteHostId(keyHostId);
    if (!hostId) {
      const conn = activeConn();
      if (!conn) throw new Error("Not connected");
      return {
        hostId,
        rawId,
        daemon: conn.daemon,
        api: conn.api,
        threadList,
        peer: null as PeerChannel | null,
      };
    }
    const peer = hostPool.getChannel(hostId);
    if (!peer) throw new Error("Host is offline.");
    return { hostId, rawId, daemon: peer.daemon, api: peer.api, threadList: peer.threadList, peer };
  };

  const isCurrentTarget = ({ hostId, daemon }: ReturnType<typeof resolveThreadTarget>) =>
    (hostId ? hostPool.getChannel(hostId) : activeConn())?.daemon === daemon;

  const upsertPrimaryThread = (daemon: DaemonClient, thread: RenAgent) => {
    if (activeConn()?.daemon === daemon) threadList.upsertLocalThread(thread);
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
    const next = parseAlternateAccounts(harnessConfigs);
    const disabledBases = parseDisabledBaseHarnesses(harnessConfigs);
    batch(() => {
      setRegisteredAlternateAccounts(next, { disabledBaseHarnesses: disabledBases });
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

  const createThread = async (threadOptions: CreateThreadOptions): Promise<void> => {
    const conn = activeConn();
    if (!conn) throw new Error("Not connected");
    const locationRef = threadOptions.locationId ? parseHostKey(threadOptions.locationId) : null;
    const targetHostId = remoteHostId(threadOptions.hostId ?? locationRef?.hostId ?? null);
    const peer = targetHostId ? hostPool.getChannel(targetHostId) : null;
    if (targetHostId && !peer) throw new Error("Host is offline.");
    const targetApi = peer ? peer.api : conn.api;

    const prompt = threadOptions.prompt?.trim() || undefined;
    const threadConfig = {
      provider: threadOptions.harnessModel,
      ...(threadOptions.permissionId ? { modeId: threadOptions.permissionId } : {}),
      ...(threadOptions.thinkingOptionId
        ? { thinkingOptionId: threadOptions.thinkingOptionId }
        : {}),
      ...(threadOptions.systemPrompt?.trim()
        ? { systemPrompt: threadOptions.systemPrompt.trim() }
        : {}),
      ...(threadOptions.options && Object.keys(threadOptions.options).length > 0
        ? { options: threadOptions.options }
        : {}),
    };

    let rawLocationId: RawId | undefined = locationRef?.rawId;
    const scopeLocationId = (id: RawId): HostKey => toHostKey(targetHostId, id, primaryHostId());

    const adoptCreatedLocation = (location: RenWorkspaceHandle) => {
      const createdId = asRawId(location.id);
      rawLocationId = createdId;
      const snap = location.current();
      batch(() => {
        if (snap && peer) peer.threadList.upsertLocalLocation(snap);
        else if (snap && activeConn()?.daemon === conn.daemon) threadList.upsertLocalLocation(snap);
        threadOptions.onLocationCreated(scopeLocationId(createdId));
      });
    };

    if (threadOptions.mode === "worktree") {
      if (!threadOptions.projectId) throw new Error("Choose a project for the new worktree.");
      adoptCreatedLocation(
        await targetApi.workspaces.create({
          source: buildWorktreeSource(threadOptions.projectId, threadOptions.worktreeOptions),
        }),
      );
    } else if (threadOptions.mode === "directory") {
      if (!threadOptions.directoryPath) throw new Error("Choose a directory.");
      adoptCreatedLocation(
        await targetApi.workspaces.create({
          source: {
            kind: "directory",
            path: threadOptions.directoryPath,
            ...(threadOptions.projectId ? { projectId: threadOptions.projectId } : {}),
          },
        }),
      );
    }

    if (!rawLocationId) throw new Error("Choose a location.");
    const created = await targetApi.workspaces.ref(rawLocationId).agents.create({
      agentId: threadOptions.rawThreadId,
      idempotencyKey: threadOptions.rawThreadId,
      config: threadConfig,
      ...(prompt ? { prompt } : {}),
      clientMessageId: threadOptions.clientMessageId,
      ...(threadOptions.attachments?.length ? { attachments: threadOptions.attachments } : {}),
    });

    const snap = created.current();
    if (peer) {
      if (snap) peer.threadList.upsertLocalThread(snap);
      void peer.threadList.refreshThreads();
      return;
    }
    if (snap) upsertPrimaryThread(conn.daemon, snap);
    void refreshThreads();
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

  const pendingWorktreeCleanups = new Map<string, AbortController>();
  const inFlightWorktreeArchives = new Map<string, Promise<unknown>>();
  const archivedThreadWorktrees = new Map<string, string>();

  const pruneArchivedThreadWorktrees = (worktreeKey: string) => {
    if (pendingWorktreeCleanups.has(worktreeKey) || inFlightWorktreeArchives.has(worktreeKey))
      return;
    for (const [tid, key] of archivedThreadWorktrees) {
      if (key === worktreeKey) archivedThreadWorktrees.delete(tid);
    }
  };

  const archiveThread = async (threadId: HostKeyInput) => {
    const target = resolveThreadTarget(threadId);
    const scopedLocationId = threads().find((a) => a.id === threadId)?.workspaceId;
    const locationId: RawId | undefined = scopedLocationId
      ? target.peer
        ? parseHostKey(scopedLocationId).rawId
        : asRawId(scopedLocationId)
      : undefined;
    const location = locationId
      ? target.threadList.locations().find((w) => w.id === locationId)
      : undefined;
    await target.daemon.archiveAgent(target.rawId);
    if (isCurrentTarget(target)) target.threadList.removeThread(target.rawId);
    if (!locationId) return;
    const worktreeKey = `${target.hostId ?? ""}:${locationId}`;
    pendingWorktreeCleanups.get(worktreeKey)?.abort();
    const controller = new AbortController();
    pendingWorktreeCleanups.set(worktreeKey, controller);
    archivedThreadWorktrees.set(threadId, worktreeKey);
    const client: WorktreeArchiveClient = {
      agents: target.api.agents,
      terminals: target.api.terminals,
      archive: async (id, options) => {
        const prev = inFlightWorktreeArchives.get(worktreeKey);
        const run = (async () => {
          if (prev) await prev.catch(() => {});
          if (controller.signal.aborted) return { archivedAt: null, error: null };
          return target.daemon.archiveWorkspace(id, undefined, options);
        })();
        inFlightWorktreeArchives.set(worktreeKey, run);
        try {
          return await run;
        } finally {
          if (inFlightWorktreeArchives.get(worktreeKey) === run) {
            inFlightWorktreeArchives.delete(worktreeKey);
            pruneArchivedThreadWorktrees(worktreeKey);
          }
        }
      },
      inspect: (ids) => target.daemon.inspectWorkspaceArchive(ids),
      isActive: async (id) => {
        const recovery = await target.daemon.inspectWorkspaceRecovery(id);
        return recovery.kind === "unavailable" && recovery.reason === "workspace_not_archived";
      },
      isConnectionLost: (err) =>
        !target.daemon.isConnected ||
        (err instanceof DaemonConnectionError && err.code === "DAEMON_CONNECTION_LOST"),
      subscribeConnectionStatus: (listener) => target.daemon.subscribeConnectionStatus(listener),
    };
    const name = location ? worktreeDisplayName(location) : "";
    void archiveWorktreeIfEmpty(client, locationId, {
      name,
      confirm: requestArchiveConfirm,
      signal: controller.signal,
    })
      .catch(() =>
        reportActionFailure(
          name
            ? `Couldn't archive the empty worktree “${name}”`
            : "Couldn't archive the empty worktree",
        ),
      )
      .finally(() => {
        if (pendingWorktreeCleanups.get(worktreeKey) === controller) {
          pendingWorktreeCleanups.delete(worktreeKey);
          pruneArchivedThreadWorktrees(worktreeKey);
        }
      });
  };

  const adoptThread = async (daemon: DaemonClient, thread: RenAgent): Promise<HostKey> => {
    upsertPrimaryThread(daemon, thread);
    const key = toHostKey(null, asRawId(thread.id), primaryHostId());
    await Promise.all([
      refreshThreads(),
      primeCachedTimeline(getClientForThread(key), key, thread.updatedAt),
    ]);
    return key;
  };

  const resumeThread = async (thread: { id: HostKeyInput }): Promise<HostKey> => {
    const worktreeKey = archivedThreadWorktrees.get(thread.id);
    if (worktreeKey) {
      pendingWorktreeCleanups.get(worktreeKey)?.abort();
      while (inFlightWorktreeArchives.has(worktreeKey)) {
        const inFlight = inFlightWorktreeArchives.get(worktreeKey);
        if (!inFlight) break;
        await inFlight.catch(() => {});
      }
    }
    const target = resolveThreadTarget(thread.id);
    const resumed = await resumeArchivedThread(target.daemon, target.rawId);
    if (target.peer) {
      const key = toHostKey(target.hostId, asRawId(resumed.id), primaryHostId());
      target.threadList.upsertLocalThread(resumed);
      void target.threadList.refreshThreads();
      await primeCachedTimeline(getClientForThread(key), key, resumed.updatedAt);
      return key;
    }
    return adoptThread(target.daemon, resumed);
  };

  const restoreWorktree = async (worktree: ArchivedWorktree): Promise<HostKey | null> => {
    const conn = activeConn();
    if (!conn) throw new Error("Not connected");
    const thread = await restoreArchivedWorktree(conn.daemon, worktree);
    if (thread) return adoptThread(conn.daemon, thread);
    await refreshThreads();
    return null;
  };

  const importSession = async (session: RecentSession): Promise<HostKey> => {
    const conn = activeConn();
    if (!conn) throw new Error("Not connected");
    return adoptThread(conn.daemon, await importRecentSession(conn.daemon, session));
  };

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
    if (!attachment) throw new Error("This thread's history didn't load.");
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
    if (!conn) throw new Error("Not connected");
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

  const clearThreadAttention = async (threadId: HostKeyInput) => {
    const existing = threads().find((a) => a.id === threadId);
    if (!existing?.requiresAttention) return;
    let target: ReturnType<typeof resolveThreadTarget>;
    try {
      target = resolveThreadTarget(threadId);
    } catch {
      return;
    }
    patchLocalThread(threadId, { requiresAttention: false, attentionReason: null });
    await sendAttentionClear(
      target.daemon,
      toHostKey(target.hostId, target.rawId, primaryHostId()),
      target.rawId,
      existing.attentionTimestamp,
    );
  };

  const handleBootSubError = (err: unknown) => {
    if (!bootCommitted && err instanceof DaemonRpcError) {
      batch(() => {
        setError(errorText(err, { fallback: "Couldn't connect" }));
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
            senderLookup.reconnected(conn.client);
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
    alternateAccounts: alternateAccounts,
    hostPool,
    profiles: profileStore.handle,
    initialLoaded,
    selectedId,
    setSelectedId,
    connect,
    refreshThreads,
    verifyConnection,
    createThread,
    projectsHost,
    archiveThread,
    resumeThread,
    restoreWorktree,
    importSession,
    renameThread,
    rewindThread,
    buildForkContext,
    refreshThread,
    detachThread,
    updateThreadLabels,
    listAllThreads,
    clearThreadAttention,
    patchThreadStatus,
    dispose,
    getClient,
    getClientForThread,
    getClientForHost,
    epochForHost,
    getHostContext,
  };
}
