import { createEffect, createMemo, onCleanup, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import type { TimelineCursor, TimelineItem } from "./timeline";
import { sliceCachedTimelineTail, TIMELINE_BATCH_LIMIT } from "./timelinePaging";

interface TimelineSnapshot {
  items: TimelineItem[];
  olderCursor: TimelineCursor | null;
  hasOlder: boolean;
  expandedOlder: boolean;
  confirmedEpoch: string;
  confirmedMaxSeq: number;
}

export interface CachedTimeline extends TimelineSnapshot {
  updatedAt: string | null;
  stale: boolean;
  behind: boolean;
}

interface CacheUser {
  readonly live: boolean;
}

export const MAX_CACHED_THREADS = 40;
const timelineCache = new Map<string, CachedTimeline>();
const activeThreadSessions = new Map<string, Set<CacheUser>>();

let syncFreshness: (() => void) | undefined;

export function readCachedTimeline(threadId: string): CachedTimeline | undefined {
  syncFreshness?.();
  return timelineCache.get(threadId);
}

export function cachedPage(cached: CachedTimeline) {
  if (!cached.hasOlder && !cached.expandedOlder) return { older: [], visible: cached.items };
  return sliceCachedTimelineTail(cached.items);
}

function inactivePage(cached: CachedTimeline): CachedTimeline {
  const { older, visible } = cachedPage(cached);
  const head = visible[0];
  if (!older.length || !head?.epoch || head.seqStart === undefined) return cached;
  return {
    ...cached,
    items: visible,
    olderCursor: { epoch: head.epoch, seq: head.seqStart },
    hasOlder: true,
    expandedOlder: true,
  };
}

export function touchCachedTimeline(threadId: string, cached: CachedTimeline) {
  timelineCache.delete(threadId);
  timelineCache.set(threadId, activeThreadSessions.has(threadId) ? cached : inactivePage(cached));
}

export function retainThreadSession(threadId: string, session: CacheUser) {
  let sessions = activeThreadSessions.get(threadId);
  if (!sessions) {
    sessions = new Set();
    activeThreadSessions.set(threadId, sessions);
  }
  sessions.add(session);
}

export function releaseThreadSession(threadId: string, session: CacheUser) {
  const sessions = activeThreadSessions.get(threadId);
  if (!sessions) return;
  sessions.delete(session);
  if (sessions.size) return;
  activeThreadSessions.delete(threadId);
  const cached = timelineCache.get(threadId);
  if (cached) timelineCache.set(threadId, inactivePage(cached));
}

export function setCachedBehind(threadId: string, behind: boolean) {
  const cached = timelineCache.get(threadId);
  if (cached) cached.behind = behind;
}

export function cacheTimeline(threadId: string, snapshot: TimelineSnapshot, fresh: boolean) {
  const previous = timelineCache.get(threadId);
  touchCachedTimeline(threadId, {
    ...snapshot,
    expandedOlder: snapshot.expandedOlder || snapshot.items.length > TIMELINE_BATCH_LIMIT,
    updatedAt: previous?.updatedAt ?? null,
    stale: !fresh && (previous?.stale ?? false),
    behind: previous?.behind ?? false,
  });
  if (timelineCache.size > MAX_CACHED_THREADS) {
    for (const candidate of timelineCache.keys()) {
      if (timelineCache.size <= MAX_CACHED_THREADS) break;
      if (candidate === threadId || activeThreadSessions.has(candidate)) continue;
      timelineCache.delete(candidate);
    }
  }
}

export function stampCachedTimeline(threadId: string, updatedAt: string | undefined) {
  const cached = timelineCache.get(threadId);
  if (cached) cached.updatedAt = updatedAt ?? null;
}

function markCachedTimelineStale(threadId: string) {
  const cached = timelineCache.get(threadId);
  if (!cached) return;
  for (const session of activeThreadSessions.get(threadId) ?? []) {
    if (session.live) return;
  }
  timelineCache.set(threadId, { ...cached, stale: true });
}

export function reconcileCachedTimelines(
  threads: readonly Pick<RenAgent, "id" | "status" | "updatedAt">[],
) {
  for (const { id, status, updatedAt } of threads) {
    const cached = timelineCache.get(id);
    if (!cached) continue;
    const unchanged =
      cached.updatedAt !== null && Date.parse(updatedAt) <= Date.parse(cached.updatedAt);
    if (!unchanged || isTurnActive(status)) {
      if (!cached.stale) markCachedTimelineStale(id);
    } else if (cached.stale) {
      timelineCache.set(id, { ...cached, stale: false });
    }
  }
}

export function trackCachedTimelineFreshness(options: {
  threads: () => readonly Pick<RenAgent, "id" | "status">[];
  connState: () => DaemonConnState | undefined;
}) {
  const connected = createMemo(() => options.connState() === "connected");
  const snapshot = createMemo(() => ({
    connected: connected(),
    statuses: new Map(options.threads().map(({ id, status }) => [id, status])),
  }));
  let previous: ReturnType<typeof snapshot> | undefined;
  const sync = () => {
    const next = untrack(snapshot);
    if (previous === next) return;
    for (const [id, cached] of timelineCache) {
      if (previous && previous.connected !== next.connected) {
        timelineCache.set(id, { ...cached, stale: true });
        continue;
      }
      const status = next.statuses.get(id);
      if (status === undefined) continue;
      const prev = previous?.statuses.get(id);
      if (prev === undefined || (isTurnActive(prev) && !isTurnActive(status))) {
        markCachedTimelineStale(id);
      }
    }
    previous = next;
  };
  syncFreshness = sync;
  createEffect(snapshot, sync);
  onCleanup(() => {
    if (syncFreshness === sync) syncFreshness = undefined;
  });
}
