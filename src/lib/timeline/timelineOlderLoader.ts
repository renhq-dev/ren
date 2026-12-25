import { batch, untrack } from "solid-js";
import { errorText } from "../errorText";
import type { RenDaemonClient } from "../daemon/daemon";
import {
  fetchTimelineMessagePage,
  reconcileTimelineItems,
  sameTimelineCursor,
  sliceCachedTimelineTail,
  stripReplacedTimelineKeys,
  type TimelineItem,
} from "./timeline";
import { cacheTimeline } from "./timelineCache";
import { findLocationItem, type SearchLocation } from "./timelineSearch";
import type { LoadSession, TimelineBufferState, TimelineSessionView } from "./timelineTailCommit";

const SEARCH_MAX_LOADS = 12;

function earliestSeq(items: readonly TimelineItem[]): number | null {
  let min = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const seq = typeof item.seqStart === "number" ? item.seqStart : item.seqEnd;
    if (typeof seq === "number" && seq < min) min = seq;
  }
  return Number.isFinite(min) ? min : null;
}

function peelBufferedOlder(
  items: TimelineItem[],
  untilSeq?: number,
): { remaining: TimelineItem[]; chunk: TimelineItem[]; reachedUntil: boolean } {
  let remaining = items;
  const parts: TimelineItem[][] = [];
  let minSeq = Number.POSITIVE_INFINITY;
  while (remaining.length > 0) {
    const step = sliceCachedTimelineTail(remaining);
    parts.push(step.visible);
    remaining = step.older;
    const stepMin = earliestSeq(step.visible);
    if (stepMin !== null && stepMin < minSeq) minSeq = stepMin;
    if (untilSeq === undefined || (Number.isFinite(minSeq) && minSeq <= untilSeq)) break;
  }
  const chunk = parts.length === 1 ? parts[0] : parts.slice().reverse().flat();
  return {
    remaining,
    chunk,
    reachedUntil: untilSeq === undefined || (Number.isFinite(minSeq) && minSeq <= untilSeq),
  };
}

interface TimelineOlderLoaderDeps {
  state: TimelineBufferState;
  client: () => RenDaemonClient | null;
  view: Pick<TimelineSessionView, "measure" | "holdOffset">;
  items: () => TimelineItem[];
  loadingOlder: () => boolean;
  olderError: () => string | null;
  setLoadingOlder: (value: boolean) => void;
  setOlderError: (value: string | null) => void;
  setHasOlder: (value: boolean) => void;
  hasAnyOlder: () => boolean;
  fullCachedItems: (visible: TimelineItem[]) => TimelineItem[];
  commitItems: (session: LoadSession, updater: (prev: TimelineItem[]) => TimelineItem[]) => void;
  commitPendingLive: () => void;
}

export function createTimelineOlderLoader(deps: TimelineOlderLoaderDeps) {
  const { state, view } = deps;
  let olderTask: Promise<void> | null = null;

  const fetchOlder = async (untilSeq?: number, isWanted: () => boolean = () => true) => {
    const session = state.current;
    if (!session || deps.loadingOlder()) return;
    if (state.bufferedOlder.length === 0 && (!deps.client() || !state.olderCursor)) return;
    const { threadId } = session;
    deps.setLoadingOlder(true);
    deps.setOlderError(null);
    state.pagedOlder = true;
    try {
      if (state.bufferedOlder.length > 0) {
        const beforeBuffer = state.bufferedOlder;
        const { remaining, chunk, reachedUntil } = peelBufferedOlder(beforeBuffer, untilSeq);
        try {
          await view.measure(chunk, threadId);
        } catch (err) {
          if (isWanted() && session.isCurrent() && state.bufferedOlder === beforeBuffer) {
            deps.setOlderError(errorText(err));
          }
          return;
        }
        if (!isWanted() || !session.isCurrent() || state.bufferedOlder !== beforeBuffer) {
          return;
        }
        view.holdOffset(() =>
          batch(() => {
            state.bufferedOlder = remaining;
            state.expandedOlder = true;
            deps.setHasOlder(deps.hasAnyOlder());
            deps.commitItems(session, (prev) => {
              const safeChunk = stripReplacedTimelineKeys(chunk, prev);
              return reconcileTimelineItems(prev, [...safeChunk, ...prev]);
            });
          }),
        );
        if (reachedUntil) return;
      }

      const client = deps.client();
      const cursor = state.olderCursor;
      if (!client || !cursor || !isWanted() || !session.isCurrent()) return;
      const handle = client.agents.ref(threadId);
      try {
        const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
          direction: "before",
          cursor,
          untilSeq,
          shouldContinue: () =>
            isWanted() && session.isCurrent() && sameTimelineCursor(state.olderCursor, cursor),
        });
        if (
          page.aborted ||
          !isWanted() ||
          !session.isCurrent() ||
          !sameTimelineCursor(state.olderCursor, cursor)
        ) {
          return;
        }
        const peeled = page.items.length > 0 ? peelBufferedOlder(page.items, untilSeq) : null;
        if (peeled) {
          await view.measure(peeled.chunk, threadId);
          if (
            !isWanted() ||
            !session.isCurrent() ||
            !sameTimelineCursor(state.olderCursor, cursor)
          ) {
            return;
          }
        }
        if ((page.staleCursor || page.reset) && page.items.length === 0) {
          void state.activeRefetch?.();
          return;
        }
        state.olderCursor = page.startCursor;
        state.hasNetworkOlder = Boolean(page.hasOlder && state.olderCursor);
        if (peeled) {
          view.holdOffset(() =>
            batch(() => {
              state.expandedOlder = true;
              deps.commitItems(session, (prev) => {
                const safeChunk = stripReplacedTimelineKeys(peeled.chunk, prev);
                const next = reconcileTimelineItems(prev, [...safeChunk, ...prev]);
                state.bufferedOlder = stripReplacedTimelineKeys(peeled.remaining, next);
                deps.setHasOlder(deps.hasAnyOlder());
                return next;
              });
            }),
          );
        } else {
          deps.setHasOlder(deps.hasAnyOlder());
          cacheTimeline(
            threadId,
            deps.fullCachedItems(untrack(deps.items)),
            state.olderCursor,
            state.hasNetworkOlder,
            state.expandedOlder,
            state.confirmedEpoch,
            state.confirmedMaxSeq,
            session.live,
          );
        }
      } catch (err) {
        if (isWanted() && session.isCurrent() && sameTimelineCursor(state.olderCursor, cursor)) {
          deps.setOlderError(errorText(err));
        }
      }
    } finally {
      if (session.isCurrent()) deps.setLoadingOlder(false);
    }
  };

  const loadOlder = (untilSeq?: number, isWanted?: () => boolean): Promise<void> => {
    if (olderTask) return olderTask;
    const task = fetchOlder(untilSeq, isWanted).finally(() => {
      if (olderTask === task) olderTask = null;
    });
    olderTask = task;
    return task;
  };

  const ensureLoaded = (
    location: SearchLocation,
    epoch: string,
    isCurrent: () => boolean,
  ): boolean | Promise<boolean> => {
    deps.commitPendingLive();
    const isLoaded = () => findLocationItem(deps.items(), epoch, location) !== undefined;
    if (isLoaded()) return true;
    return (async () => {
      for (let i = 0; i < SEARCH_MAX_LOADS; i++) {
        await olderTask;
        if (!isCurrent()) return false;
        if (isLoaded()) return true;
        const prevBuffered = state.bufferedOlder;
        const cursor = state.olderCursor;
        const inBuffered = findLocationItem(prevBuffered, epoch, location) !== undefined;
        const canNetworkReach = Boolean(
          cursor && cursor.epoch === epoch && cursor.seq >= location.seq,
        );
        if (!inBuffered && !canNetworkReach) return false;
        await loadOlder(location.seq, isCurrent);
        if (!isCurrent()) return false;
        if (isLoaded()) return true;
        if (
          untrack(deps.olderError) !== null ||
          (state.bufferedOlder === prevBuffered && sameTimelineCursor(state.olderCursor, cursor))
        ) {
          return false;
        }
      }
      return isLoaded();
    })();
  };

  return {
    loadOlder,
    ensureLoaded,
    resetOlderTask: () => {
      olderTask = null;
    },
  };
}
