import { createEffect } from "solid-js";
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

export function readCachedTimeline(threadId: string): CachedTimeline | undefined {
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
  if (!cached || cached.stale) return;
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
      markCachedTimelineStale(id);
    } else if (cached.stale) {
      timelineCache.set(id, { ...cached, stale: false });
    }
  }
}

export function bindTimelineCache(options: {
  threads: () => readonly Pick<RenAgent, "id" | "status">[];
  connState: () => DaemonConnState | undefined;
}) {
  createEffect(
    () => options.connState() === "connected",
    () => {
      for (const cached of timelineCache.values()) cached.stale = true;
    },
    { defer: true },
  );
  createEffect(
    () => {
      const active = new Map<string, boolean>();
      for (const { id, status } of options.threads()) {
        if (timelineCache.has(id)) active.set(id, isTurnActive(status));
      }
      return active;
    },
    (active, previous) => {
      for (const id of timelineCache.keys()) {
        if (active.get(id) !== false || previous?.get(id)) markCachedTimelineStale(id);
      }
    },
  );
}
