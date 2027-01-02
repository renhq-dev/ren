import type { Thread } from "../daemon/domain";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { applyHarnessSubagentDelta } from "./activeWork";
import {
  asHostId,
  hostIdFromKey,
  rawIdFromKey,
  toHostKey,
  type HostId,
  type HostIdInput,
} from "../daemon/hostRef";
import {
  modelIconLabel,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import type { TimelineItem } from "../timeline/timeline";
import { isUnsupportedDaemonRequest } from "../daemon/client";
import { createCatalogRetry } from "../daemon/catalogRetry";
import type {
  DaemonConnState,
  HarnessSubagentInfo,
  HarnessSubagentTimelineEvent,
  HarnessSubagentUpdate,
  RenDaemonClient,
  RoutedRenDaemonClient,
} from "../daemon/daemon";

export type HarnessSubagentsByThread = ReadonlyMap<string, readonly HarnessSubagentInfo[]>;
type RunningSubagentIdsByThread = ReadonlyMap<string, ReadonlySet<string>>;

interface HarnessSubagentTracker {
  apply(update: HarnessSubagentUpdate): void;
  retain(listed: ReadonlyMap<string, unknown>): void;
  sync(threadIds: Iterable<string>): void;
  resync(threadIds: Iterable<string>): void;
  dispose(): void;
}

export function createHarnessSubagentTracker(options: {
  initial: HarnessSubagentsByThread;
  list: (threadId: string) => Promise<HarnessSubagentInfo[]>;
  onChange: (next: HarnessSubagentsByThread) => void;
}): HarnessSubagentTracker {
  let current = options.initial;
  let disposed = false;
  const requested = new Set<string>();
  const pendingDeltas = new Map<string, HarnessSubagentUpdate[]>();

  const replace = (threadId: string, subs: readonly HarnessSubagentInfo[]) => {
    if (subs.length === 0 && !current.has(threadId)) return;
    const next = new Map(current);
    if (subs.length > 0) next.set(threadId, subs);
    else next.delete(threadId);
    current = next;
    options.onChange(next);
  };

  const load = async (threadId: string) => {
    const deltas: HarnessSubagentUpdate[] = [];
    pendingDeltas.set(threadId, deltas);
    requested.add(threadId);
    const isLatest = () => pendingDeltas.get(threadId) === deltas;
    try {
      const snapshot = await options.list(threadId);
      if (!disposed && isLatest())
        replace(threadId, deltas.reduce(applyHarnessSubagentDelta, snapshot));
    } catch {
      if (isLatest()) requested.delete(threadId);
    } finally {
      if (isLatest()) pendingDeltas.delete(threadId);
    }
  };

  return {
    apply: (update) => {
      if (disposed) return;
      const threadId = update.parentThreadId;
      pendingDeltas.get(threadId)?.push(update);
      replace(threadId, applyHarnessSubagentDelta(current.get(threadId) ?? [], update));
    },
    retain: (listed) => {
      for (const id of requested) {
        if (listed.has(id)) continue;
        requested.delete(id);
        pendingDeltas.delete(id);
      }
      let next: Map<string, readonly HarnessSubagentInfo[]> | undefined;
      for (const id of current.keys()) {
        if (listed.has(id)) continue;
        next ??= new Map(current);
        next.delete(id);
      }
      if (next) {
        current = next;
        options.onChange(next);
      }
    },
    sync: (threadIds) => {
      for (const threadId of threadIds) {
        if (!requested.has(threadId)) void load(threadId);
      }
    },
    resync: (threadIds) => {
      for (const threadId of threadIds) void load(threadId);
    },
    dispose: () => {
      disposed = true;
    },
  };
}

export function selectThreadIdsWithRunningSubagents(
  threads: readonly Pick<Thread, "id" | "status">[],
  byThread: HarnessSubagentsByThread,
  runningByThread?: RunningSubagentIdsByThread,
): Set<string> {
  const ids = new Set<string>();
  for (const thread of threads) {
    if (thread.status === "closed") continue;
    const running = runningByThread
      ? (runningByThread.get(thread.id)?.size ?? 0) > 0
      : Boolean(byThread.get(thread.id)?.some((s) => s.status === "running"));
    if (running) ids.add(thread.id);
  }
  return ids;
}

const NO_HARNESS_SUBAGENTS: HarnessSubagentInfo[] = [];

type TrackedThread = { id: string; status?: Thread["status"] };

export function selectHarnessSubagents(
  thread: TrackedThread | null | undefined,
  byThread: HarnessSubagentsByThread,
): readonly HarnessSubagentInfo[] {
  const subs = thread && byThread.get(thread.id);
  if (!subs?.length) return NO_HARNESS_SUBAGENTS;
  return thread?.status === "closed" ? subs.filter((s) => s.status !== "running") : subs;
}

export function sortHarnessSubagents(subs: readonly HarnessSubagentInfo[]): HarnessSubagentInfo[] {
  if (!subs.length) return NO_HARNESS_SUBAGENTS;
  return subs.toSorted(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
  );
}

const COMPACT_CLAUDE_SLUG = /^claude-(opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2})(?=-|$))?(?:-.+)?$/i;
const COMPACT_CLAUDE_LABEL = /^Claude\s+(Opus|Sonnet|Haiku)\b(.*)$/i;

export function formatCompactSubagentModelLabel(label: string): string {
  const trimmed = label.trim();
  const slug = COMPACT_CLAUDE_SLUG.exec(trimmed);
  if (slug?.[1]) {
    const family = slug[1];
    const titled = family.slice(0, 1).toUpperCase() + family.slice(1).toLowerCase();
    return slug[3] ? `${titled} ${slug[2]}.${slug[3]}` : `${titled} ${slug[2]}`;
  }
  const named = COMPACT_CLAUDE_LABEL.exec(trimmed);
  if (named?.[1]) {
    const family = named[1];
    const titled = family.slice(0, 1).toUpperCase() + family.slice(1).toLowerCase();
    return `${titled}${named[2] ?? ""}`.trim();
  }
  return trimmed;
}

export function formatHarnessSubagentModelLabel(
  subagent: Pick<HarnessSubagentInfo, "model" | "harnessId">,
  catalog: readonly HarnessCatalogEntry[],
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string | null {
  const model = subagent.model?.trim();
  if (!model) return null;
  return (
    resolveModelIconLabel(catalog, subagent.harnessId, model, parentHarnessByAccountId) ||
    modelIconLabel(model)
  );
}

type SubagentSource = readonly HarnessSubagentInfo[] | Accessor<readonly HarnessSubagentInfo[]>;

export function findInvokedSubagent(
  item: TimelineItem,
  source: SubagentSource,
): HarnessSubagentInfo | null {
  if (
    item.type !== "tool_call" ||
    (item.name !== "invoke_subagent" && item.detail.type !== "sub_agent")
  )
    return null;
  const subs = typeof source === "function" ? source() : source;
  const nativeSubagentId =
    item.detail.type === "sub_agent" ? item.detail.childSessionId?.trim() : undefined;
  const byNativeId = nativeSubagentId ? subs.find((sub) => sub.id === nativeSubagentId) : undefined;
  if (byNativeId) return byNativeId;
  return (item.callId ? subs.find((sub) => sub.toolCallId === item.callId) : undefined) ?? null;
}

export function matchInvokedSubagent(item: TimelineItem, subs: SubagentSource): string | null {
  return findInvokedSubagent(item, subs)?.id ?? null;
}

export function isSameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

export type HarnessSubagentSubscription = "pending" | "ready" | "failed";

export type HarnessSubagentHostClient = Pick<
  RenDaemonClient,
  "listHarnessSubagents" | "subscribeHarnessSubagents"
> &
  Partial<Pick<RenDaemonClient, "listRunningHarnessSubagents" | "listHarnessSubagentsBatch">>;

export interface HarnessSubagentPeerChannel {
  hostId: HostId;
  client: HarnessSubagentHostClient;
}

export type HarnessSubagentStore = ReturnType<typeof createHarnessSubagentStore>;

const NO_THREAD_IDS: readonly string[] = [];

type HostSummaryMode = "pending" | "summary" | "legacy" | "failed";

interface HostBinding {
  hostId: HostId | null;
  listThread: (threadId: string) => Promise<HarnessSubagentInfo[]>;
  listBatch?:
    | ((threadIds: readonly string[]) => Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>)
    | undefined;
  listRunning?: (() => Promise<RunningSubagentIdsByThread | null>) | undefined;
  subscribe: (
    handler: (event: HarnessSubagentUpdate) => void,
    onTimeline: (event: HarnessSubagentTimelineEvent) => void,
    lifecycle: {
      onRestored: (hostId: HostIdInput | null) => void;
      onFailed: (hostId: HostIdInput | null) => void;
    },
  ) => { ready: Promise<unknown>; release: () => void };
}

interface HostController {
  hostId: HostId | null;
  binding: HostBinding;
  active: () => boolean;
  retrySummary: () => boolean;
  dispose: (updateSignals?: boolean) => void;
}

function replaceThreadSubagents(
  current: HarnessSubagentsByThread,
  threadId: string,
  subs: readonly HarnessSubagentInfo[],
): HarnessSubagentsByThread {
  if (subs.length === 0 && !current.has(threadId)) return current;
  const next = new Map(current);
  if (subs.length > 0) next.set(threadId, subs);
  else next.delete(threadId);
  return next;
}

function runningIdsFromSubagents(subs: readonly HarnessSubagentInfo[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const sub of subs) {
    if (sub.status === "running") ids.add(sub.id);
  }
  return ids;
}

function replaceRunningForThread(
  current: RunningSubagentIdsByThread,
  threadId: string,
  ids: ReadonlySet<string>,
): RunningSubagentIdsByThread {
  const existing = current.get(threadId);
  if (ids.size === 0) {
    if (!existing) return current;
    const next = new Map(current);
    next.delete(threadId);
    return next;
  }
  if (existing && isSameIdSet(existing, ids)) return current;
  const next = new Map(current);
  next.set(threadId, ids);
  return next;
}

function applyRunningDelta(
  current: RunningSubagentIdsByThread,
  update: HarnessSubagentUpdate,
): RunningSubagentIdsByThread {
  const threadId = update.parentThreadId;
  const existing = current.get(threadId);
  if (update.kind === "upsert" && update.subagent.status === "running") {
    if (existing?.has(update.subagent.id)) return current;
    const nextIds = new Set(existing);
    nextIds.add(update.subagent.id);
    const next = new Map(current);
    next.set(threadId, nextIds);
    return next;
  }
  const subagentId = update.kind === "remove" ? update.subagentId : update.subagent.id;
  if (!existing?.has(subagentId)) return current;
  const nextIds = new Set(existing);
  nextIds.delete(subagentId);
  const next = new Map(current);
  if (nextIds.size > 0) next.set(threadId, nextIds);
  else next.delete(threadId);
  return next;
}

function replaceRunningForHost(
  current: RunningSubagentIdsByThread,
  hostId: HostId | null,
  scopedSummary: RunningSubagentIdsByThread,
  deltas: readonly HarnessSubagentUpdate[],
): RunningSubagentIdsByThread {
  const next = new Map<string, ReadonlySet<string>>();
  for (const [threadId, ids] of current) {
    if (hostIdFromKey(threadId) !== hostId) next.set(threadId, ids);
  }
  for (const [threadId, ids] of scopedSummary) {
    if (ids.size > 0) next.set(threadId, ids);
  }
  let result: RunningSubagentIdsByThread = next;
  for (const delta of deltas) {
    result = applyRunningDelta(result, delta);
  }
  return result;
}

function dropHostThreads(
  current: HarnessSubagentsByThread,
  hostId: HostId | null,
  keepIds: ReadonlySet<string>,
): HarnessSubagentsByThread {
  let next: Map<string, readonly HarnessSubagentInfo[]> | undefined;
  for (const id of current.keys()) {
    if (hostIdFromKey(id) !== hostId || keepIds.has(id)) continue;
    next ??= new Map(current);
    next.delete(id);
  }
  return next ?? current;
}

export function createHarnessSubagentStore(options: {
  client: Accessor<RoutedRenDaemonClient | null>;
  primaryClient?: Accessor<HarnessSubagentHostClient | null>;
  peerChannels?: Accessor<readonly HarnessSubagentPeerChannel[]>;
  primaryHostId?: Accessor<HostId | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  threads: Accessor<readonly Thread[]>;
  activeThreadId: Accessor<string | null>;
  extraThreadId?: Accessor<string | null>;
  extraThreadIds?: Accessor<readonly string[]>;
  reconnect: () => void;
}) {
  const [byThread, setByThread] = createSignal<HarnessSubagentsByThread>(new Map());
  const [runningByThread, setRunningByThread] = createSignal<RunningSubagentIdsByThread>(new Map());
  const [readyHosts, setReadyHosts] = createSignal<ReadonlySet<HostId | null>>(
    new Set<HostId | null>(),
  );
  const [hostModes, setHostModes] = createSignal<ReadonlyMap<HostId | null, HostSummaryMode>>(
    new Map(),
  );
  const [failedHosts, setFailedHosts] = createSignal<ReadonlySet<string | null>>(
    new Set<string | null>(),
  );
  const [attempt, setAttempt] = createSignal(0);
  const [restoredHosts, setRestoredHosts] = createSignal<ReadonlySet<string | null> | null>(null);
  const [allThreadsRequired, setAllThreadsRequiredState] = createSignal(false);
  const [switcherHydratedSubagents, setSwitcherHydratedSubagents] =
    createSignal<RunningSubagentIdsByThread>(new Map());
  const setAllThreadsRequired = (required: boolean) => {
    setAllThreadsRequiredState(required);
    if (!required && untrack(switcherHydratedSubagents).size > 0) {
      setSwitcherHydratedSubagents(new Map());
    }
  };
  const connected = createMemo(() => options.connState() === "connected");
  const timelineHandlers = new Set<(event: HarnessSubagentTimelineEvent) => void>();
  const perHostMode = Boolean(options.peerChannels);

  const requested = new Set<string>();
  const pendingThreadDeltas = new Map<string, HarnessSubagentUpdate[]>();
  const controllers = new Map<HostId | null, HostController>();

  const trackedThreads = createMemo(() => {
    const map = new Map<string, TrackedThread>();
    for (const thread of options.threads()) {
      if (!map.has(thread.id)) map.set(thread.id, thread);
    }
    const extraId = options.extraThreadId?.();
    if (extraId && !map.has(extraId)) map.set(extraId, { id: extraId });
    for (const id of options.extraThreadIds?.() ?? NO_THREAD_IDS) {
      if (!map.has(id)) map.set(id, { id });
    }
    return map;
  });

  const controllerKeyForThread = (threadId: string): HostId | null =>
    perHostMode ? hostIdFromKey(threadId) : null;

  const requiredThreadIdsForHost = (targetHostId: string | null): string[] => {
    const listed = untrack(trackedThreads);
    const seen = new Set<string>();
    const ids: string[] = [];
    const add = (id: string | null) => {
      if (id === null || seen.has(id) || !listed.has(id) || hostIdFromKey(id) !== targetHostId) {
        return;
      }
      seen.add(id);
      ids.push(id);
    };
    add(untrack(options.activeThreadId));
    add(untrack(() => options.extraThreadId?.() ?? null));
    for (const id of untrack(() => options.extraThreadIds?.() ?? NO_THREAD_IDS)) add(id);
    if (untrack(allThreadsRequired)) {
      for (const thread of untrack(options.threads)) add(thread.id);
    }
    return ids;
  };

  const trackedThreadIdsForHost = (targetHostId: string | null): string[] => {
    const required = new Set(requiredThreadIdsForHost(targetHostId));
    return [...untrack(trackedThreads).values()]
      .filter(
        (a) =>
          hostIdFromKey(a.id) === targetHostId && (a.status !== "closed" || required.has(a.id)),
      )
      .map((a) => a.id);
  };

  const refreshTimelines = (hostId: string | null) => {
    for (const [threadId, subs] of untrack(byThread)) {
      if (hostIdFromKey(threadId) !== hostId) continue;
      for (const { id: subagentId } of subs) {
        for (const handler of timelineHandlers) handler({ parentThreadId: threadId, subagentId });
      }
    }
  };

  const markRestored = (hostId: string | null) => {
    const restored = untrack(restoredHosts);
    if (!restored || restored.has(hostId)) refreshTimelines(hostId);
    else setRestoredHosts(new Set([...restored, hostId]));
  };

  const markFailed = (hostId: string | null) => {
    setFailedHosts((prev) => (prev.has(hostId) ? prev : new Set([...prev, hostId])));
  };

  const clearFailed = (hostId: string | null): boolean => {
    const failed = untrack(failedHosts);
    if (!failed.has(hostId)) return false;
    setFailedHosts(new Set([...failed].filter((id) => id !== hostId)));
    return true;
  };

  const setHostReady = (hostId: HostId | null, ready: boolean) => {
    setReadyHosts((prev) => {
      if (ready === prev.has(hostId)) return prev;
      const next = new Set(prev);
      if (ready) next.add(hostId);
      else next.delete(hostId);
      return next;
    });
  };

  const setHostMode = (hostId: HostId | null, mode: HostSummaryMode | null) => {
    setHostModes((prev) => {
      if (mode === null) {
        if (!prev.has(hostId)) return prev;
        const next = new Map(prev);
        next.delete(hostId);
        return next;
      }
      if (prev.get(hostId) === mode) return prev;
      const next = new Map(prev);
      next.set(hostId, mode);
      return next;
    });
  };

  const commitLoadedSubagents = (
    entries: readonly {
      threadId: string;
      snapshot: readonly HarnessSubagentInfo[];
      merged: readonly HarnessSubagentInfo[];
    }[],
  ) => {
    setByThread((prev) => {
      let next = prev;
      for (const { threadId, merged } of entries) {
        next = replaceThreadSubagents(next, threadId, merged);
      }
      return next;
    });
    setRunningByThread((prev) => {
      let next = prev;
      for (const { threadId, merged } of entries) {
        next = replaceRunningForThread(next, threadId, runningIdsFromSubagents(merged));
      }
      return next;
    });
    if (!untrack(allThreadsRequired)) return;
    const hydratedEntries: Array<{ threadId: string; ids: readonly string[] }> = [];
    for (const { threadId, snapshot, merged } of entries) {
      if (snapshot.length === 0 || merged.length === 0) continue;
      const snapshotIds = new Set(snapshot.map((sub) => sub.id));
      const ids = merged.filter((sub) => snapshotIds.has(sub.id)).map((sub) => sub.id);
      if (ids.length > 0) hydratedEntries.push({ threadId, ids });
    }
    if (hydratedEntries.length > 0) {
      setSwitcherHydratedSubagents((prev) => {
        let next: Map<string, ReadonlySet<string>> | undefined;
        for (const { threadId, ids } of hydratedEntries) {
          const existing = prev.get(threadId);
          let nextIds: Set<string> | undefined;
          for (const id of ids) {
            if (existing?.has(id)) continue;
            nextIds ??= new Set(existing);
            nextIds.add(id);
          }
          if (nextIds) {
            next ??= new Map(prev);
            next.set(threadId, nextIds);
          }
        }
        return next ?? prev;
      });
    }
  };

  const loadThread = async (threadId: string, controller: HostController) => {
    const deltas: HarnessSubagentUpdate[] = [];
    pendingThreadDeltas.set(threadId, deltas);
    requested.add(threadId);
    const isLatest = () => controller.active() && pendingThreadDeltas.get(threadId) === deltas;
    try {
      const snapshot = await controller.binding.listThread(threadId);
      if (isLatest()) {
        const merged = deltas.reduce(applyHarnessSubagentDelta, snapshot);
        commitLoadedSubagents([{ threadId, snapshot, merged }]);
      }
    } catch {
      if (isLatest()) requested.delete(threadId);
    } finally {
      if (pendingThreadDeltas.get(threadId) === deltas) pendingThreadDeltas.delete(threadId);
    }
  };

  const loadBatch = async (threadIds: readonly string[], controller: HostController) => {
    const listBatch = controller.binding.listBatch;
    if (threadIds.length <= 1 || !listBatch) {
      for (const threadId of threadIds) void loadThread(threadId, controller);
      return;
    }
    const deltasByThread = new Map<string, HarnessSubagentUpdate[]>();
    for (const threadId of threadIds) {
      const deltas: HarnessSubagentUpdate[] = [];
      deltasByThread.set(threadId, deltas);
      pendingThreadDeltas.set(threadId, deltas);
      requested.add(threadId);
    }
    const isLatest = (threadId: string, deltas: HarnessSubagentUpdate[]) =>
      controller.active() && pendingThreadDeltas.get(threadId) === deltas;
    const fallbackPerThread = () => {
      const retryIds: string[] = [];
      for (const [threadId, deltas] of deltasByThread) {
        if (!isLatest(threadId, deltas)) continue;
        requested.delete(threadId);
        pendingThreadDeltas.delete(threadId);
        retryIds.push(threadId);
      }
      for (const threadId of retryIds) void loadThread(threadId, controller);
    };
    try {
      const batch = await listBatch(threadIds);
      if (batch === null) {
        fallbackPerThread();
        return;
      }
      const resolved: Array<{
        threadId: string;
        snapshot: readonly HarnessSubagentInfo[];
        merged: readonly HarnessSubagentInfo[];
      }> = [];
      for (const [threadId, deltas] of deltasByThread) {
        if (!isLatest(threadId, deltas)) continue;
        const snapshot = batch.get(threadId) ?? NO_HARNESS_SUBAGENTS;
        resolved.push({
          threadId,
          snapshot,
          merged: deltas.reduce(applyHarnessSubagentDelta, snapshot),
        });
      }
      if (resolved.length > 0) {
        commitLoadedSubagents(resolved);
      }
    } catch (err) {
      if (isUnsupportedDaemonRequest(err)) {
        fallbackPerThread();
        return;
      }
      for (const [threadId, deltas] of deltasByThread) {
        if (isLatest(threadId, deltas)) requested.delete(threadId);
      }
    } finally {
      for (const [threadId, deltas] of deltasByThread) {
        if (pendingThreadDeltas.get(threadId) === deltas) pendingThreadDeltas.delete(threadId);
      }
    }
  };

  const loadThreadsForHost = (threadIds: readonly string[], controller: HostController) => {
    if (threadIds.length === 0) return;
    if (threadIds.length === 1 || !controller.binding.listBatch) {
      for (const threadId of threadIds) void loadThread(threadId, controller);
      return;
    }
    void loadBatch(threadIds, controller);
  };

  const resyncThreads = (threadIds: readonly string[], controller: HostController) => {
    loadThreadsForHost(threadIds, controller);
  };

  const clearHostThreadCache = (targetHostId: HostId | null, keepIds: ReadonlySet<string>) => {
    for (const id of requested) {
      if (hostIdFromKey(id) !== targetHostId || keepIds.has(id)) continue;
      requested.delete(id);
      pendingThreadDeltas.delete(id);
    }
    setByThread((prev) => dropHostThreads(prev, targetHostId, keepIds));
  };

  const openHost = (binding: HostBinding): HostController => {
    let active = true;
    let pendingSummaryDeltas: HarnessSubagentUpdate[] | null = null;
    let summarySeq = 0;
    let summaryFailed = false;
    let pendingRestoreSummary: { restoredHostId: HostId | null } | undefined;
    const { hostId } = binding;
    const summaryRetry = createCatalogRetry(() => {
      if (!active) return;
      void loadRunningSummary(pendingRestoreSummary);
    });

    const scopeId = (rawId: string): string =>
      hostId === null
        ? rawId
        : toHostKey(
            hostId,
            rawId,
            untrack(() => options.primaryHostId?.() ?? null),
          );

    const scopeUpdate = (update: HarnessSubagentUpdate): HarnessSubagentUpdate =>
      hostId === null ? update : { ...update, parentThreadId: scopeId(update.parentThreadId) };

    const scopeTimeline = (event: HarnessSubagentTimelineEvent): HarnessSubagentTimelineEvent =>
      hostId === null ? event : { ...event, parentThreadId: scopeId(event.parentThreadId) };

    const loadRunningSummary = async (restoreOptions?: { restoredHostId: HostId | null }) => {
      const applyLegacyFallback = () => {
        summaryFailed = false;
        pendingRestoreSummary = undefined;
        summaryRetry.reset();
        setHostMode(hostId, "legacy");
        if (!restoreOptions) return;
        const remaining = trackedThreadIdsForHost(restoreOptions.restoredHostId).filter(
          (id) => !requested.has(id),
        );
        resyncThreads(remaining, controller);
      };
      if (!binding.listRunning) {
        if (active) applyLegacyFallback();
        return;
      }
      summaryFailed = false;
      const seq = ++summarySeq;
      const deltas: HarnessSubagentUpdate[] = [];
      pendingSummaryDeltas = deltas;
      const isLatest = () => active && summarySeq === seq;
      try {
        const rawSummary = await binding.listRunning();
        if (!isLatest()) return;
        if (rawSummary === null) {
          applyLegacyFallback();
          return;
        }
        const scopedSummary = new Map<string, ReadonlySet<string>>();
        for (const [rawParentId, subIds] of rawSummary) {
          if (subIds.size > 0) scopedSummary.set(scopeId(rawParentId), subIds);
        }
        pendingRestoreSummary = undefined;
        summaryRetry.reset();
        setHostMode(hostId, "summary");
        setRunningByThread((prev) =>
          perHostMode
            ? replaceRunningForHost(prev, hostId, scopedSummary, deltas)
            : deltas.reduce<RunningSubagentIdsByThread>(applyRunningDelta, scopedSummary),
        );
      } catch (err) {
        if (!isLatest()) return;
        if (isUnsupportedDaemonRequest(err)) {
          applyLegacyFallback();
          return;
        }
        summaryFailed = true;
        pendingRestoreSummary = restoreOptions;
        setHostMode(hostId, "failed");
        summaryRetry.schedule();
      } finally {
        if (pendingSummaryDeltas === deltas) pendingSummaryDeltas = null;
      }
    };

    const controller: HostController = {
      hostId,
      binding,
      active: () => active,
      retrySummary: () => {
        if (!active || !summaryFailed) return false;
        summaryRetry.reset();
        void loadRunningSummary(pendingRestoreSummary);
        return true;
      },
      dispose: (updateSignals = true) => {
        if (!active) return;
        active = false;
        summaryFailed = false;
        pendingRestoreSummary = undefined;
        pendingSummaryDeltas = null;
        summaryRetry.reset();
        if (controllers.get(hostId) === controller) controllers.delete(hostId);
        subscription.release();
        if (updateSignals) {
          setHostReady(hostId, false);
          setHostMode(hostId, null);
          clearFailed(hostId);
        }
        if (hostId !== null) {
          for (const id of requested) {
            if (hostIdFromKey(id) === hostId) {
              requested.delete(id);
              pendingThreadDeltas.delete(id);
            }
          }
        }
      },
    };

    controllers.set(hostId, controller);
    setHostMode(hostId, "pending");

    const subscription = binding.subscribe(
      (rawUpdate) => {
        if (!active) return;
        const update = scopeUpdate(rawUpdate);
        pendingSummaryDeltas?.push(update);
        setRunningByThread((prev) => applyRunningDelta(prev, update));
        const threadId = update.parentThreadId;
        pendingThreadDeltas.get(threadId)?.push(update);
        if (untrack(trackedThreads).has(threadId) || pendingThreadDeltas.has(threadId)) {
          setByThread((prev) =>
            replaceThreadSubagents(
              prev,
              threadId,
              applyHarnessSubagentDelta(prev.get(threadId) ?? [], update),
            ),
          );
        }
      },
      (rawEvent) => {
        if (!active) return;
        const event = scopeTimeline(rawEvent);
        for (const handler of timelineHandlers) handler(event);
      },
      {
        onRestored: (eventHostId) => {
          if (!active) return;
          const restoredHostId = hostId ?? (eventHostId ? asHostId(eventHostId) : null);
          if (!binding.listRunning || restoredHostId !== hostId) {
            resyncThreads(trackedThreadIdsForHost(restoredHostId), controller);
          } else {
            const focused = requiredThreadIdsForHost(restoredHostId);
            clearHostThreadCache(restoredHostId, new Set(focused));
            resyncThreads(focused, controller);
            summaryRetry.reset();
            void loadRunningSummary({ restoredHostId });
          }
          markRestored(restoredHostId);
          if (clearFailed(restoredHostId) && restoredHostId === hostId) setHostReady(hostId, true);
        },
        onFailed: (eventHostId) => {
          if (!active) return;
          const failedHostId = hostId ?? eventHostId;
          markFailed(failedHostId);
        },
      },
    );

    const isActive = () => active;
    void (async () => {
      try {
        await subscription.ready;
        if (!isActive()) return;
        setHostReady(hostId, true);
        const restored = untrack(restoredHosts);
        if (restored && !restored.has(hostId)) {
          setRestoredHosts(new Set([...restored, hostId]));
        }
        void loadRunningSummary();
      } catch {
        if (!isActive()) return;
        markFailed(hostId);
      }
    })();

    return controller;
  };

  createEffect(connected, (online) => {
    if (!online && untrack(readyHosts).size > 0) setRestoredHosts(new Set<string | null>());
  });

  const primaryBinding = createMemo<HostBinding | null>(() => {
    options.clientEpoch();
    attempt();
    if (options.primaryClient) {
      const primary = options.primaryClient();
      if (!primary) return null;
      return {
        hostId: null,
        listThread: (threadId) => primary.listHarnessSubagents(rawIdFromKey(threadId)),
        listBatch: primary.listHarnessSubagentsBatch
          ? (threadIds) =>
              primary.listHarnessSubagentsBatch?.(threadIds.map((id) => rawIdFromKey(id))) ??
              Promise.resolve(null)
          : undefined,
        listRunning: primary.listRunningHarnessSubagents
          ? () => primary.listRunningHarnessSubagents?.() ?? Promise.resolve(null)
          : undefined,
        subscribe: (handler, onTimeline, lifecycle) =>
          primary.subscribeHarnessSubagents(handler, onTimeline, lifecycle),
      };
    }
    const routed = options.client();
    if (!routed) return null;
    return {
      hostId: null,
      listThread: (threadId) => routed.listHarnessSubagents(threadId),
      listBatch:
        "listHarnessSubagentsBatch" in routed &&
        typeof routed.listHarnessSubagentsBatch === "function"
          ? (threadIds) => routed.listHarnessSubagentsBatch(threadIds)
          : undefined,
      listRunning:
        "listRunningHarnessSubagents" in routed &&
        typeof routed.listRunningHarnessSubagents === "function"
          ? () => routed.listRunningHarnessSubagents()
          : undefined,
      subscribe: (handler, onTimeline, lifecycle) =>
        routed.subscribeHarnessSubagents(handler, onTimeline, lifecycle),
    };
  });

  createEffect(primaryBinding, (binding) => {
    if (!binding) return undefined;
    const controller = openHost(binding);
    return () => {
      controller.dispose();
      for (const id of requested) {
        if (!perHostMode || hostIdFromKey(id) === null) {
          requested.delete(id);
          pendingThreadDeltas.delete(id);
        }
      }
      setRestoredHosts(null);
      setFailedHosts(new Set<string | null>());
    };
  });

  if (options.peerChannels) {
    const peerChannelsAccessor = options.peerChannels;
    const peerSource = createMemo(() => [peerChannelsAccessor(), attempt()] as const);
    const activePeers = new Map<
      HostId,
      {
        client: HarnessSubagentPeerChannel["client"];
        attempt: number;
        controller: HostController;
      }
    >();

    createEffect(peerSource, ([channels, currentAttempt]) => {
      const desired = new Map<HostId, HarnessSubagentPeerChannel["client"]>();
      for (const channel of channels) desired.set(channel.hostId, channel.client);

      for (const [hostId, entry] of activePeers) {
        if (desired.get(hostId) !== entry.client || entry.attempt !== currentAttempt) {
          entry.controller.dispose();
          activePeers.delete(hostId);
        }
      }

      for (const [hostId, peerClient] of desired) {
        if (activePeers.has(hostId)) continue;
        const controller = openHost({
          hostId,
          listThread: (threadId) => peerClient.listHarnessSubagents(rawIdFromKey(threadId)),
          listBatch: peerClient.listHarnessSubagentsBatch
            ? async (threadIds) => {
                const rawBatch = await peerClient.listHarnessSubagentsBatch?.(
                  threadIds.map((id) => rawIdFromKey(id)),
                );
                if (!rawBatch) return null;
                const primaryId = untrack(() => options.primaryHostId?.() ?? null);
                const scoped = new Map<string, HarnessSubagentInfo[]>();
                for (const [rawParentId, subagents] of rawBatch) {
                  scoped.set(toHostKey(hostId, rawParentId, primaryId), subagents);
                }
                return scoped;
              }
            : undefined,
          listRunning: peerClient.listRunningHarnessSubagents
            ? () => peerClient.listRunningHarnessSubagents?.() ?? Promise.resolve(null)
            : undefined,
          subscribe: (handler, onTimeline, lifecycle) =>
            peerClient.subscribeHarnessSubagents(handler, onTimeline, lifecycle),
        });
        activePeers.set(hostId, { client: peerClient, attempt: currentAttempt, controller });
      }
    });

    onCleanup(() => {
      for (const entry of activePeers.values()) entry.controller.dispose(false);
      activePeers.clear();
    });
  }

  let prevThreadIds = new Set<string>();
  createEffect(trackedThreads, (listed) => {
    const removedIds: string[] = [];
    for (const id of prevThreadIds) {
      if (!listed.has(id)) {
        removedIds.push(id);
        requested.delete(id);
        pendingThreadDeltas.delete(id);
      }
    }
    prevThreadIds = new Set(listed.keys());
    if (removedIds.length === 0) return;
    setByThread((prev) => {
      let next: Map<string, readonly HarnessSubagentInfo[]> | undefined;
      for (const id of removedIds) {
        if (!prev.has(id)) continue;
        next ??= new Map(prev);
        next.delete(id);
      }
      return next ?? prev;
    });
    setRunningByThread((prev) => {
      let next: Map<string, ReadonlySet<string>> | undefined;
      for (const id of removedIds) {
        if (!prev.has(id)) continue;
        next ??= new Map(prev);
        next.delete(id);
      }
      return next ?? prev;
    });
  });

  const subscription = (threadId: string | null): HarnessSubagentSubscription => {
    const hostId = hostIdFromKey(threadId);
    const failed = failedHosts();
    const hostFailed = perHostMode ? failed.has(hostId) : failed.has(null) || failed.has(hostId);
    if (hostFailed || options.connState() === "error") return "failed";
    const controllerKey = perHostMode ? hostId : null;
    if (!readyHosts().has(controllerKey)) return "pending";
    const restored = restoredHosts();
    return !restored || restored.has(hostId) ? "ready" : "pending";
  };

  createEffect(
    () => {
      const ready = readyHosts();
      if (ready.size === 0) return null;
      const modes = hostModes();
      const listed = trackedThreads();
      const activeId = options.activeThreadId();
      const extraId = options.extraThreadId?.() ?? null;
      const extraIds = options.extraThreadIds?.() ?? NO_THREAD_IDS;
      const allRequired = allThreadsRequired();
      let hasLegacy = false;
      for (const mode of modes.values()) {
        if (mode === "legacy") {
          hasLegacy = true;
          break;
        }
      }
      return {
        ready,
        modes,
        listed,
        activeId,
        extraId,
        extraIds,
        allRequired,
        threads: hasLegacy || allRequired ? options.threads() : null,
      };
    },
    (current) => {
      if (!current) return;
      const { ready, modes, listed, activeId, extraId, extraIds, allRequired, threads } = current;
      const byHost = new Map<HostId | null, string[]>();
      const enqueue = (threadId: string) => {
        if (requested.has(threadId) || !listed.has(threadId)) return;
        const controllerKey = controllerKeyForThread(threadId);
        if (!ready.has(controllerKey)) return;
        let list = byHost.get(controllerKey);
        if (!list) {
          list = [];
          byHost.set(controllerKey, list);
        }
        if (!list.includes(threadId)) list.push(threadId);
      };
      if (activeId !== null) enqueue(activeId);
      if (extraId !== null) enqueue(extraId);
      for (const threadId of extraIds) enqueue(threadId);
      if (threads) {
        for (const thread of threads) {
          if (allRequired) {
            enqueue(thread.id);
            continue;
          }
          if (thread.status === "closed") continue;
          const controllerKey = controllerKeyForThread(thread.id);
          if (modes.get(controllerKey) !== "legacy") continue;
          enqueue(thread.id);
        }
      }
      for (const [controllerKey, ids] of byHost) {
        const controller = controllers.get(controllerKey);
        if (controller) loadThreadsForHost(ids, controller);
      }
    },
  );

  const runningThreadIds = createMemo<ReadonlySet<string>>(
    () => selectThreadIdsWithRunningSubagents(options.threads(), byThread(), runningByThread()),
    { equals: isSameIdSet },
  );

  return {
    forThread: (threadId: string | null): readonly HarnessSubagentInfo[] =>
      selectHarnessSubagents(
        threadId !== null ? trackedThreads().get(threadId) : undefined,
        byThread(),
      ),
    runningThreadIds,
    subscription,
    setAllThreadsRequired,
    switcherHydratedSubagents,
    recover: () => {
      if (options.connState() === "error") {
        options.reconnect();
        return;
      }
      if (untrack(failedHosts).size > 0) {
        setAttempt((n) => n + 1);
        return;
      }
      let retriedSummary = false;
      for (const controller of controllers.values()) {
        if (controller.retrySummary()) retriedSummary = true;
      }
      if (!retriedSummary) setAttempt((n) => n + 1);
    },
    onTimeline: (handler: (event: HarnessSubagentTimelineEvent) => void): (() => void) => {
      timelineHandlers.add(handler);
      return () => timelineHandlers.delete(handler);
    },
  };
}
