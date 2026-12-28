import { batch } from "solid-js";
import type { RenAgent, RenWorkspaceHandle } from "@ren/client";
import { reportActionFailure } from "../actionFailure";
import {
  createDaemonStore,
  isDaemonConnectionLost,
  type DaemonAdmitContext,
  type DaemonClient,
  type ResolvedThreadTarget,
} from "../daemon/daemon";
import {
  asRawId,
  parseHostKey,
  scopeRemoteThread,
  toHostKey,
  type HostId,
  type HostKey,
  type HostKeyInput,
  type RawId,
} from "../daemon/hostRef";
import { rebaseThreadLinksForHost } from "../daemon/threadLinks";
import { setRegisteredAlternateAccounts } from "../harnesses/accountRegistry";
import { i18n } from "../i18n/runtime";
import { parseAlternateAccounts, parseDisabledBaseHarnesses } from "../harnesses/harnessAccounts";
import { buildWorktreeSource } from "../locations/worktreeOptions";
import { requestArchiveConfirm } from "../threads/archiveConfirm";
import {
  importRecentSession,
  restoreArchivedWorktree,
  resumeArchivedThread,
  type ArchivedWorktree,
  type RecentSession,
} from "../threads/archiveHistory";
import { worktreeDisplayName } from "../threads/archiveWarnings";
import {
  createAttentionClearGuard,
  hasFinishedAttention,
  withoutAttention,
} from "../threads/autoRead";
import type { CreateThreadOptions } from "../threads/threadLaunch";
import { PENDING_WORKSPACE_HOST } from "../threads/pendingThreads";
import { senderLookup } from "../threads/senderLookup";
import { archiveWorktreeIfEmpty, type WorktreeArchiveClient } from "../threads/worktreeArchive";
import { primeCachedTimeline } from "../timeline/timelineCache";
import { preloadVisuals } from "../visuals/visualPreload";

export type { CreateThreadOptions };

export interface AppDaemonOptions {
  reconcileSelectedId: (currentId: string | null) => string | null;
  canAutoClearAttention?: (thread: RenAgent) => boolean;
  onThreadsListed?: (threads: readonly RenAgent[]) => void;
}

export function createAppDaemon(options: AppDaemonOptions) {
  const attentionClears = createAttentionClearGuard();

  const sendAttentionClear = async (
    daemonClient: DaemonClient,
    threadKey: HostKey,
    rawId: RawId,
    attentionTimestamp: string | null | undefined,
  ) => {
    const settle = attentionClears.begin(threadKey, attentionTimestamp);
    try {
      await daemonClient.clearAgentAttention(rawId);
    } catch {
      return;
    } finally {
      settle();
    }
  };

  const admitThread = (
    thread: RenAgent,
    hostId: HostId | null,
    daemonClient: DaemonClient | null,
    context: DaemonAdmitContext,
  ): RenAgent => {
    const selfId = context.primaryHostId();
    const rawId = asRawId(thread.id);
    const key = toHostKey(hostId, rawId, selfId);
    senderLookup.seed(key, thread);
    if (!thread.requiresAttention) return thread;
    const scoped = hostId ? scopeRemoteThread(thread, hostId, selfId) : thread;
    if (attentionClears.masks({ ...scoped, id: key })) {
      const current = context.threads().find((a) => a.id === key);
      if (!current?.requiresAttention || attentionClears.masks(current)) {
        return withoutAttention(thread);
      }
      const { requiresAttention, attentionReason, attentionTimestamp } = current;
      return { ...thread, requiresAttention, attentionReason, attentionTimestamp };
    }
    if (
      !daemonClient ||
      !hasFinishedAttention(thread) ||
      !options.canAutoClearAttention?.(scoped)
    ) {
      return thread;
    }
    void sendAttentionClear(daemonClient, key, rawId, thread.attentionTimestamp);
    return withoutAttention(thread);
  };

  const base = createDaemonStore({
    reconcileSelectedId: options.reconcileSelectedId,
    onThreadsListed: options.onThreadsListed,
    admitThread,
    onReconnected: (client) => senderLookup.reconnected(client),
    parseAlternateAccounts,
    onPrimaryHarnessConfigs: (harnessConfigs) => {
      if (!harnessConfigs) return;
      const next = parseAlternateAccounts(harnessConfigs);
      const disabledBases = parseDisabledBaseHarnesses(harnessConfigs);
      setRegisteredAlternateAccounts(next, { disabledBaseHarnesses: disabledBases });
    },
  });

  const createThread = async (threadOptions: CreateThreadOptions): Promise<void> => {
    const conn = base.activeConnection();
    if (!conn) throw new Error(i18n().t("errors.common.notConnected"));
    const locationRef = threadOptions.locationId ? parseHostKey(threadOptions.locationId) : null;
    const workspaceHost = base.remoteHostId(locationRef?.hostId ?? null);
    const targetHostId = threadOptions.hostId
      ? base.remoteHostId(threadOptions.hostId)
      : workspaceHost;
    if (
      locationRef &&
      (locationRef.hostId === PENDING_WORKSPACE_HOST || workspaceHost !== targetHostId)
    ) {
      throw new Error(i18n().t("threads.draft.selectedLocationUnavailable"));
    }
    const peer = targetHostId ? base.hostPool.getChannel(targetHostId) : null;
    if (targetHostId && !peer) throw new Error(i18n().t("errors.common.hostOffline"));
    const targetApi = peer ? peer.api : conn.api;

    const text = threadOptions.prompt?.trim() ?? "";
    const prompt = targetHostId
      ? rebaseThreadLinksForHost(text, base.primaryHostId(), targetHostId)
      : text;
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
    const scopeLocationId = (id: RawId): HostKey =>
      toHostKey(targetHostId, id, base.primaryHostId());

    const adoptCreatedLocation = (location: RenWorkspaceHandle) => {
      const createdId = asRawId(location.id);
      rawLocationId = createdId;
      const snap = location.current();
      batch(() => {
        if (snap && peer) peer.threadList.upsertLocalLocation(snap);
        else if (snap) base.upsertPrimaryLocation(conn.daemon, snap);
        threadOptions.onLocationCreated(scopeLocationId(createdId));
      });
    };

    if (threadOptions.mode === "worktree") {
      if (!threadOptions.projectId) throw new Error(i18n().t("threads.create.chooseProject"));
      adoptCreatedLocation(
        await targetApi.workspaces.create({
          source: buildWorktreeSource(threadOptions.projectId, threadOptions.worktreeOptions),
        }),
      );
    } else if (threadOptions.mode === "directory") {
      if (!threadOptions.directoryPath) throw new Error(i18n().t("threads.create.chooseDirectory"));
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

    if (!rawLocationId) throw new Error(i18n().t("threads.create.chooseLocation"));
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
    if (snap) base.upsertPrimaryThread(conn.daemon, snap);
    void base.refreshThreads();
  };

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
    const target = base.resolveThreadTarget(threadId);
    const scopedLocationId = base.threads().find((a) => a.id === threadId)?.workspaceId;
    const locationId: RawId | undefined = scopedLocationId
      ? target.peer
        ? parseHostKey(scopedLocationId).rawId
        : asRawId(scopedLocationId)
      : undefined;
    const location = locationId
      ? target.threadList.locations().find((w) => w.id === locationId)
      : undefined;
    await target.daemon.archiveAgent(target.rawId);
    if (base.isCurrentTarget(target)) target.threadList.removeThread(target.rawId);
    if (!locationId) return;
    const worktreeKey = `${target.hostId ?? ""}:${locationId}`;
    pendingWorktreeCleanups.get(worktreeKey)?.abort();
    const controller = new AbortController();
    pendingWorktreeCleanups.set(worktreeKey, controller);
    archivedThreadWorktrees.set(threadId, worktreeKey);
    const client: WorktreeArchiveClient = {
      agents: target.api.agents,
      terminals: target.api.terminals,
      archive: async (id, archiveOptions) => {
        const prev = inFlightWorktreeArchives.get(worktreeKey);
        const run = (async () => {
          if (prev) await prev.catch(() => {});
          if (controller.signal.aborted) return { archivedAt: null, error: null };
          return target.daemon.archiveWorkspace(id, undefined, archiveOptions);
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
      isConnectionLost: (err) => !target.daemon.isConnected || isDaemonConnectionLost(err),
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
            ? i18n().t("threads.archive.emptyWorktreeFailedNamed", { name })
            : i18n().t("threads.archive.emptyWorktreeFailed"),
        ),
      )
      .finally(() => {
        if (pendingWorktreeCleanups.get(worktreeKey) === controller) {
          pendingWorktreeCleanups.delete(worktreeKey);
          pruneArchivedThreadWorktrees(worktreeKey);
        }
      });
  };

  const primeThread = async (key: HostKey, updatedAt: string) => {
    const client = base.getClientForThread(key);
    if (!client) return;
    await primeCachedTimeline(client, key, updatedAt, (items) => {
      senderLookup.preload(client, items, key, base.primaryHostId(), base.threads());
      return preloadVisuals(items, key);
    });
  };

  const adoptThread = async (target: ResolvedThreadTarget, thread: RenAgent): Promise<HostKey> => {
    const key = toHostKey(target.hostId, asRawId(thread.id), base.primaryHostId());
    if (base.isCurrentTarget(target)) target.threadList.upsertLocalThread(thread);
    await Promise.all([target.threadList.refreshThreads(), primeThread(key, thread.updatedAt)]);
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
    const target = base.resolveThreadTarget(thread.id);
    const resumed = await resumeArchivedThread(target.daemon, target.rawId);
    return adoptThread(target, resumed);
  };

  const restoreWorktree = async (
    worktree: Pick<ArchivedWorktree, "id" | "lastThreadId">,
  ): Promise<HostKey | null> => {
    const target = base.resolveThreadTarget(worktree.id);
    const thread = await restoreArchivedWorktree(target.daemon, {
      id: target.rawId,
      lastThreadId: worktree.lastThreadId,
    });
    if (thread) return adoptThread(target, thread);
    await target.threadList.refreshThreads();
    return null;
  };

  const importSession = async (session: RecentSession): Promise<HostKey> => {
    const conn = base.activeConnection();
    if (!conn) throw new Error(i18n().t("errors.common.notConnected"));
    const thread = await importRecentSession(conn.daemon, session);
    base.upsertPrimaryThread(conn.daemon, thread);
    const key = toHostKey(null, asRawId(thread.id), base.primaryHostId());
    await Promise.all([base.refreshThreads(), primeThread(key, thread.updatedAt)]);
    return key;
  };

  const clearThreadAttention = async (threadId: HostKeyInput) => {
    const existing = base.threads().find((a) => a.id === threadId);
    if (!existing?.requiresAttention) return;
    let target: ReturnType<typeof base.resolveThreadTarget>;
    try {
      target = base.resolveThreadTarget(threadId);
    } catch {
      return;
    }
    base.patchLocalThread(threadId, { requiresAttention: false, attentionReason: null });
    await sendAttentionClear(
      target.daemon,
      toHostKey(target.hostId, target.rawId, base.primaryHostId()),
      target.rawId,
      existing.attentionTimestamp,
    );
  };

  return {
    ...base,
    createThread,
    archiveThread,
    resumeThread,
    restoreWorktree,
    importSession,
    clearThreadAttention,
  };
}

export type AppDaemonStore = ReturnType<typeof createAppDaemon>;
