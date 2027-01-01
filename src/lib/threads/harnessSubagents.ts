import type { RenAgent } from "@ren/client";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { applyHarnessSubagentDelta } from "./activeWork";
import { hostIdFromKey } from "../daemon/hostRef";
import {
  modelIconLabel,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import type { TimelineItem } from "../timeline/timeline";
import type {
  DaemonConnState,
  HarnessSubagentInfo,
  HarnessSubagentTimelineEvent,
  HarnessSubagentUpdate,
  RoutedRenDaemonClient,
} from "../daemon/daemon";

export type HarnessSubagentsByThread = ReadonlyMap<string, readonly HarnessSubagentInfo[]>;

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
      const threadId = update.parentAgentId;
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
  threads: readonly Pick<RenAgent, "id" | "status">[],
  byThread: HarnessSubagentsByThread,
): Set<string> {
  const ids = new Set<string>();
  for (const thread of threads) {
    if (thread.status === "closed") continue;
    if (byThread.get(thread.id)?.some((s) => s.status === "running")) ids.add(thread.id);
  }
  return ids;
}

const NO_HARNESS_SUBAGENTS: HarnessSubagentInfo[] = [];

export function selectHarnessSubagents(
  thread: Pick<RenAgent, "id" | "status"> | null | undefined,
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
  subagent: Pick<HarnessSubagentInfo, "model" | "provider">,
  catalog: readonly HarnessCatalogEntry[],
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string | null {
  const model = subagent.model?.trim();
  if (!model) return null;
  return (
    resolveModelIconLabel(catalog, subagent.provider, model, parentHarnessByAccountId) ||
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

export type HarnessSubagentStore = ReturnType<typeof createHarnessSubagentStore>;

export function createHarnessSubagentStore(options: {
  client: Accessor<RoutedRenDaemonClient | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  threads: Accessor<readonly RenAgent[]>;
  activeThreadId: Accessor<string | null>;
  extraThreadId?: Accessor<string | null>;
  reconnect: () => void;
}) {
  const [byThread, setByThread] = createSignal<HarnessSubagentsByThread>(new Map());
  const [failedHosts, setFailedHosts] = createSignal<ReadonlySet<string | null>>(
    new Set<string | null>(),
  );
  const [attempt, setAttempt] = createSignal(0);
  const source = createMemo(() => [options.client(), options.clientEpoch(), attempt()] as const);
  const [readyTracker, setReadyTracker] = createSignal<HarnessSubagentTracker | null>(() => {
    source();
    return null;
  });
  const [restoredHosts, setRestoredHosts] = createSignal<ReadonlySet<string | null> | null>(null);
  const connected = createMemo(() => options.connState() === "connected");
  const timelineHandlers = new Set<(event: HarnessSubagentTimelineEvent) => void>();

  const threadsById = createMemo(() => {
    const map = new Map<string, Pick<RenAgent, "id" | "status">>();
    for (const thread of options.threads()) {
      if (!map.has(thread.id)) map.set(thread.id, thread);
    }
    return map;
  });

  const trackedThreadIds = () => {
    const activeId = options.activeThreadId();
    const extraId = options.extraThreadId?.() ?? null;
    return options
      .threads()
      .filter((a) => a.status !== "closed" || a.id === activeId || a.id === extraId)
      .map((a) => a.id);
  };

  const refreshTimelines = (hostId: string | null) => {
    for (const [threadId, subs] of untrack(byThread)) {
      if (hostIdFromKey(threadId) !== hostId) continue;
      for (const { id: subagentId } of subs) {
        for (const handler of timelineHandlers) handler({ parentAgentId: threadId, subagentId });
      }
    }
  };

  const markRestored = (hostId: string | null) => {
    const restored = untrack(restoredHosts);
    if (!restored || restored.has(hostId)) refreshTimelines(hostId);
    else setRestoredHosts(new Set([...restored, hostId]));
  };

  const markFailed = (hostId: string | null) => {
    setFailedHosts((prev) => new Set([...prev, hostId]));
  };

  const clearFailed = (hostId: string | null): boolean => {
    const failed = untrack(failedHosts);
    if (!failed.has(hostId)) return false;
    setFailedHosts(new Set([...failed].filter((id) => id !== hostId)));
    return true;
  };

  createEffect(connected, (online) => {
    if (!online && untrack(readyTracker)) setRestoredHosts(new Set<string | null>());
  });

  createEffect(source, ([client]) => {
    if (!client) return undefined;

    let active = true;
    const tracker = createHarnessSubagentTracker({
      initial: untrack(byThread),
      list: (threadId) => client.listProviderSubagents(threadId),
      onChange: setByThread,
    });
    const subscription = client.subscribeProviderSubagents(
      (event) => {
        if (untrack(threadsById).has(event.parentAgentId)) tracker.apply(event);
      },
      (event) => {
        for (const handler of timelineHandlers) handler(event);
      },
      {
        onRestored: (hostId) => {
          if (!active) return;
          tracker.resync(untrack(trackedThreadIds).filter((id) => hostIdFromKey(id) === hostId));
          markRestored(hostId);
          if (clearFailed(hostId) && hostId === null) setReadyTracker(tracker);
        },
        onFailed: (hostId) => {
          if (!active) return;
          markFailed(hostId);
        },
      },
    );
    const isActive = () => active;
    void (async () => {
      try {
        await subscription.ready;
        if (isActive()) setReadyTracker(tracker);
      } catch {
        if (!isActive()) return;
        markFailed(null);
      }
    })();

    return () => {
      active = false;
      tracker.dispose();
      subscription.release();
      setRestoredHosts(null);
      setFailedHosts(new Set<string | null>());
    };
  });

  const subscription = (threadId: string | null): HarnessSubagentSubscription => {
    const hostId = hostIdFromKey(threadId);
    const failed = failedHosts();
    if (failed.has(null) || failed.has(hostId) || options.connState() === "error") return "failed";
    const restored = restoredHosts();
    return readyTracker() && (!restored || restored.has(hostId)) ? "ready" : "pending";
  };

  createEffect(
    () => {
      const tracker = readyTracker();
      return tracker ? { tracker, threads: threadsById(), ids: trackedThreadIds() } : null;
    },
    (current) => {
      if (!current) return;
      current.tracker.retain(current.threads);
      current.tracker.sync(current.ids);
    },
  );

  const runningThreadIds = createMemo<ReadonlySet<string>>(
    () => selectThreadIdsWithRunningSubagents(options.threads(), byThread()),
    { equals: isSameIdSet },
  );

  return {
    forThread: (threadId: string | null): readonly HarnessSubagentInfo[] =>
      selectHarnessSubagents(
        threadId !== null ? threadsById().get(threadId) : undefined,
        byThread(),
      ),
    runningThreadIds,
    subscription,
    recover: () => {
      if (options.connState() === "error") options.reconnect();
      else setAttempt((n) => n + 1);
    },
    onTimeline: (handler: (event: HarnessSubagentTimelineEvent) => void): (() => void) => {
      timelineHandlers.add(handler);
      return () => timelineHandlers.delete(handler);
    },
  };
}
