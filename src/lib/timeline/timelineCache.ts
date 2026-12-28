import { createEffect, createMemo, on, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import type { TimelineCursor, TimelineItem } from "./timeline";
import {
  fetchTimelineMessagePage,
  sliceCachedTimelineTail,
  TIMELINE_BATCH_LIMIT,
} from "./timelinePaging";
import { mergeTimelineTailPage } from "./timelineReconcile";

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

const PRIME_TIMEOUT_MS = 1500;

export async function primeCachedTimeline(
  client: RoutedRenDaemonClient | null | undefined,
  threadId: string,
  updatedAt?: string,
  preload?: (items: readonly TimelineItem[], threadId: string) => Promise<void>,
): Promise<void> {
  if (!client || activeThreadSessions.has(threadId)) return;
  const existing = timelineCache.get(threadId);
  if (existing && !existing.stale && existing.items.length > 0) return;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const untouched = () => !timedOut && !activeThreadSessions.has(threadId);
  const handle = client.agents.ref(threadId);
  const run = async () => {
    const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
      direction: "tail",
      shouldContinue: untouched,
    });
    if (page.aborted || page.staleCursor || page.items.length === 0 || !untouched()) return;
    const keepSinglePage = !page.hasOlder && page.items.length <= TIMELINE_BATCH_LIMIT;
    const visible = keepSinglePage ? page.items : sliceCachedTimelineTail(page.items).visible;
    await preload?.(visible, threadId);
    if (!untouched()) return;
    const olderCursor = page.startCursor;
    cacheTimeline(
      threadId,
      page.items,
      olderCursor,
      Boolean(page.hasOlder && olderCursor),
      false,
      page.epoch,
      Math.max(page.windowMaxSeq, page.maxEntrySeq),
      true,
    );
    stampCachedTimeline(threadId, page.agent?.updatedAt ?? updatedAt);
  };
  try {
    await Promise.race([
      run().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, PRIME_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function stampCachedTimeline(threadId: string, updatedAt: string | undefined) {
  const cached = timelineCache.get(threadId);
  if (cached) cached.updatedAt = updatedAt ?? null;
}

async function warmCachedTimeline(client: RoutedRenDaemonClient, threadId: string): Promise<void> {
  const cached = timelineCache.get(threadId);
  if (!cached || activeThreadSessions.has(threadId)) return;
  if (!cached.confirmedEpoch || cached.confirmedMaxSeq < 0) return;
  const untouched = () =>
    timelineCache.get(threadId) === cached && !activeThreadSessions.has(threadId);
  const handle = client.agents.ref(threadId);
  const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
    direction: "tail",
    bridgeEpoch: cached.confirmedEpoch,
    bridgeToSeq: cached.confirmedMaxSeq,
    shouldContinue: untouched,
  });
  if (page.aborted || page.staleCursor || page.retirements.length > 0 || !untouched()) return;
  const epoch = page.epoch;
  const pageMinSeq = Number.isFinite(page.minEntrySeq) ? page.minEntrySeq : 0;
  const isReset = page.reset || page.gapReset || !page.hasOlder;
  const items = mergeTimelineTailPage(
    cached.items,
    page.items,
    epoch,
    pageMinSeq,
    isReset,
    page.retirements,
  );
  const coversAll = isReset || items.length === page.items.length;
  const olderCursor = coversAll ? page.startCursor : cached.olderCursor;
  cacheTimeline(
    threadId,
    items,
    olderCursor,
    coversAll ? Boolean(page.hasOlder && olderCursor) : cached.hasOlder,
    isReset ? false : cached.expandedOlder,
    epoch,
    Math.max(page.windowMaxSeq, page.maxEntrySeq),
    true,
  );
  stampCachedTimeline(threadId, page.agent?.updatedAt);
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

export function createCachedTimelineWarmer(options: {
  threads: () => readonly Pick<RenAgent, "id" | "status">[];
  clientFor: (threadId: string) => RoutedRenDaemonClient | null;
  connState: () => DaemonConnState | undefined;
}) {
  const statuses = new Map<string, RenAgent["status"]>();
  const queued = new Set<string>();
  let queue: Promise<void> = Promise.resolve();

  const warm = (threadId: string) => {
    markCachedTimelineStale(threadId);
    if (queued.has(threadId) || !timelineCache.has(threadId) || activeThreadSessions.has(threadId))
      return;
    const client = untrack(() => options.clientFor(threadId));
    if (!client) return;
    queued.add(threadId);
    queue = queue.then(async () => {
      queued.delete(threadId);
      try {
        await warmCachedTimeline(client, threadId);
      } catch {
        return;
      }
    });
  };

  createEffect(() => {
    const seen = new Set<string>();
    for (const thread of options.threads()) {
      seen.add(thread.id);
      const prev = statuses.get(thread.id);
      statuses.set(thread.id, thread.status);
      if (prev === undefined) markCachedTimelineStale(thread.id);
      else if (isTurnActive(prev) && !isTurnActive(thread.status)) warm(thread.id);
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
