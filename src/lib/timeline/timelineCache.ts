import { createEffect, createMemo, on } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import type { TimelineCursor, TimelineItem } from "./timeline";
import { TIMELINE_BATCH_LIMIT } from "./timelinePaging";

export interface CachedTimeline {
  items: TimelineItem[];
  olderCursor: TimelineCursor | null;
  hasOlder: boolean;
  expandedOlder: boolean;
  confirmedEpoch: string;
  confirmedMaxSeq: number;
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

export function touchCachedTimeline(threadId: string, cached: CachedTimeline) {
  timelineCache.delete(threadId);
  timelineCache.set(threadId, cached);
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
  if (sessions.size === 0) activeThreadSessions.delete(threadId);
}

export function setCachedBehind(threadId: string, behind: boolean) {
  const cached = timelineCache.get(threadId);
  if (cached) cached.behind = behind;
}

export function cacheTimeline(
  threadId: string,
  items: TimelineItem[],
  olderCursor: TimelineCursor | null,
  hasOlder: boolean,
  expandedOlder: boolean,
  confirmedEpoch: string,
  confirmedMaxSeq: number,
  fresh: boolean,
) {
  const previous = timelineCache.get(threadId);
  timelineCache.delete(threadId);
  timelineCache.set(threadId, {
    items,
    olderCursor,
    hasOlder,
    expandedOlder: expandedOlder || items.length > TIMELINE_BATCH_LIMIT,
    confirmedEpoch,
    confirmedMaxSeq,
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
  const statuses = new Map<string, RenAgent["status"]>();

  createEffect(() => {
    const seen = new Set<string>();
    for (const thread of options.threads()) {
      seen.add(thread.id);
      const prev = statuses.get(thread.id);
      statuses.set(thread.id, thread.status);
      if (prev === undefined || (isTurnActive(prev) && !isTurnActive(thread.status))) {
        markCachedTimelineStale(thread.id);
      }
    }
    for (const id of statuses.keys()) {
      if (!seen.has(id)) statuses.delete(id);
    }
  });

  const connected = createMemo(() => options.connState() === "connected");
  createEffect(
    on(
      connected,
      () => {
        for (const [id, cached] of timelineCache) timelineCache.set(id, { ...cached, stale: true });
      },
      { defer: true },
    ),
  );
}
