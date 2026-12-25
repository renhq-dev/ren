import { batch, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { OptimisticStore } from "../composer/optimistic";
import type { RenDaemonClient } from "../daemon/daemon";
import {
  FIRST_TAIL_REQUEST,
  pruneRetiredTimelineItems,
  shouldRefetchOnEvent,
  toTimelineItem,
  type TimelineItem,
} from "./timeline";
import { cacheTimeline, readCachedTimeline } from "./timelineCache";
import { isToolRunning, type TimelineTurnFloor } from "./turns";
import {
  computeTimelineFloor,
  type EarlyTail,
  type LoadRunState,
  type LoadSession,
  type PendingLiveEntry,
  type TimelineBufferState,
  type TimelineSessionView,
} from "./timelineTailCommit";

function dropRetired(entries: PendingLiveEntry[], retireFrom: number) {
  for (let k = entries.length - 1; k >= 0; k--) {
    if (entries[k].seq >= retireFrom) entries.splice(k, 1);
  }
}

export interface TimelineLiveStreamDeps {
  handle: ReturnType<RenDaemonClient["agents"]["ref"]>;
  threadId: string;
  session: LoadSession;
  state: TimelineBufferState;
  run: LoadRunState;
  skippedPrevious: boolean;
  view: Pick<TimelineSessionView, "isStuck" | "holdReadingAnchor">;
  items: () => TimelineItem[];
  optimistic: () => OptimisticStore | undefined;
  hasAnyOlder: () => boolean;
  dropSubscription: () => void;
  flushPendingLive: (session: LoadSession) => void;
  enqueueLiveEntry: (session: LoadSession, entry: PendingLiveEntry) => void;
  clearStartingIfSettled: (threadId: string) => void;
  setSessionError: (session: LoadSession, error: string | null) => void;
  setSessionBehind: (session: LoadSession, isBehind: boolean) => void;
  setHasOlder: (value: boolean) => void;
  setTurnFloor: (
    next: TimelineTurnFloor | null | ((prev: TimelineTurnFloor | null) => TimelineTurnFloor | null),
  ) => void;
  setStreamingItemKey: (value: string | null) => void;
  setLiveTurnStartMs: (value: number | null) => void;
  setStreamBusy: (value: boolean) => void;
  incrementTurnCompletions: () => void;
  onTurnStatusChange: (status: RenAgent["status"]) => void;
  refetch: (early?: EarlyTail | null) => Promise<void>;
}

export async function attachTimelineSubscription(deps: TimelineLiveStreamDeps): Promise<void> {
  const { handle, threadId, session, state, run, view } = deps;

  const currentTimelineFloor = () =>
    computeTimelineFloor(
      state.confirmedEpoch,
      state.confirmedMaxSeq,
      untrack(deps.items),
      state.pendingLive,
      run.earlyEvents,
    );

  const requestEarlyTail = async () => {
    if (deps.skippedPrevious) return;
    await Promise.resolve();
    if (!session.isCurrent() || session.subscribed || run.earlyTail) return;
    const early: EarlyTail = {
      turnEpoch: run.turnEpoch,
      page: handle.timeline.refetch(FIRST_TAIL_REQUEST),
    };
    run.earlyTail = early;
    early.page.catch(() => {
      if (!session.subscribed && run.earlyTail === early) run.earlyTail = null;
    });
  };

  state.activeRefetch = async (missedEvents) => {
    if (missedEvents) deps.setSessionBehind(session, true);
    if (!session.subscribed) {
      await requestEarlyTail();
      return;
    }
    await deps.refetch();
  };

  const sub = handle.timeline.subscribe((ev) => {
    if (!session.isCurrent()) return;
    const inner = ev.event;

    if (inner.type === "error") {
      session.live = false;
      deps.dropSubscription();
      batch(() => {
        deps.setSessionError(session, inner.error);
        deps.setSessionBehind(session, true);
      });
      return;
    }

    if (inner.type === "turn_started") {
      run.turnEpoch++;
      state.newTurnBoundary = true;
      deps.setTurnFloor(currentTimelineFloor());
      deps.setStreamingItemKey(null);
      deps.setLiveTurnStartMs(Date.now());
      deps.setStreamBusy(true);
      deps.optimistic()?.clearStarting(threadId);
      deps.onTurnStatusChange("running");
    } else if (
      inner.type === "turn_completed" ||
      inner.type === "turn_failed" ||
      inner.type === "turn_canceled"
    ) {
      run.turnEpoch++;
      if (state.pendingLive.length > 0) deps.flushPendingLive(session);
      const nextPending = inner.type !== "turn_failed" && Boolean(inner.nextTurnPending);
      const settleTurn = () => {
        batch(() => {
          deps.setTurnFloor(currentTimelineFloor());
          deps.setStreamingItemKey(null);
          deps.incrementTurnCompletions();
          if (!nextPending) {
            deps.setLiveTurnStartMs(null);
            deps.setStreamBusy(false);
          } else {
            deps.setLiveTurnStartMs(Date.now());
          }
        });
        if (!nextPending) {
          deps.clearStartingIfSettled(threadId);
          deps.onTurnStatusChange(inner.type === "turn_failed" ? "error" : "idle");
        }
      };
      if (!view.isStuck() && view.holdReadingAnchor) {
        view.holdReadingAnchor(settleTurn);
      } else {
        settleTurn();
      }
    }

    if (shouldRefetchOnEvent(inner.type)) {
      run.earlyTail = null;
      if (inner.type === "replacement") {
        state.confirmedEpoch = "";
        state.confirmedMaxSeq = -1;
        deps.setTurnFloor(null);
        state.bufferedOlder = [];
        state.expandedOlder = false;
        deps.setHasOlder(deps.hasAnyOlder());
        run.pendingRetirements.length = 0;
        state.pendingLive = [];
        run.earlyEvents.length = 0;
        run.recentLive.length = 0;
      } else if (inner.type === "rewind") {
        const { seq, retireFromSeq: retireFrom } = inner;
        const retirement = { seq, retireFromSeq: retireFrom };
        run.pendingRetirements.push(retirement);
        state.bufferedOlder = pruneRetiredTimelineItems(state.bufferedOlder, [retirement]);
        deps.setHasOlder(deps.hasAnyOlder());
        if (state.confirmedMaxSeq >= retireFrom) {
          state.confirmedMaxSeq = retireFrom > 0 ? retireFrom - 1 : -1;
        }
        deps.setTurnFloor((prev) =>
          prev && prev.seq >= retireFrom
            ? retireFrom > 0
              ? { epoch: prev.epoch, seq: retireFrom - 1 }
              : null
            : prev,
        );
        const cachedEntry = readCachedTimeline(threadId);
        if (cachedEntry) {
          cacheTimeline(
            threadId,
            pruneRetiredTimelineItems(cachedEntry.items, [retirement]),
            cachedEntry.olderCursor,
            cachedEntry.hasOlder,
            cachedEntry.expandedOlder,
            cachedEntry.confirmedEpoch,
            Math.min(cachedEntry.confirmedMaxSeq, retireFrom - 1),
            session.live,
          );
        }
        state.pendingLive = state.pendingLive.filter((p) => p.seq < retireFrom);
        dropRetired(run.earlyEvents, retireFrom);
        dropRetired(run.recentLive, retireFrom);
      }
      void state.activeRefetch?.(
        inner.type === "subscription_restored" ||
          inner.type === "replacement" ||
          inner.type === "rewind",
      );
      return;
    }

    if (
      session.subscribed &&
      !run.initialDone &&
      !run.retriedInitial &&
      run.pendingRefetch === 0 &&
      session.error !== null
    ) {
      run.retriedInitial = true;
      void deps.refetch();
    }

    if (inner.type === "timeline" && "timestamp" in ev) {
      const { epoch, seq, seqStart = seq, timestamp } = ev;
      if (epoch === undefined || seq === undefined) return;
      const nextItem = toTimelineItem(inner.item, `${epoch}:${seqStart}`, timestamp, {
        epoch,
        seqStart,
        seqEnd: seq,
        ...(inner.rejected ? { rejected: true } : {}),
      });
      if (nextItem.type === "tool_call" && isToolRunning(nextItem.status)) {
        deps.setStreamBusy(true);
      }

      const allowAppend = !state.newTurnBoundary;
      if (
        nextItem.type === "assistant_message" ||
        nextItem.type === "reasoning" ||
        nextItem.type === "user_message"
      ) {
        state.newTurnBoundary = false;
      }
      const entry: PendingLiveEntry = {
        item: nextItem,
        epoch,
        seq,
        allowAppend,
      };

      if (run.activeRefetches > 0) {
        run.recentLive.push(entry);
      }

      if (!run.initialDone) {
        run.earlyEvents.push(entry);
      } else {
        deps.enqueueLiveEntry(session, entry);
      }
    }
  });

  state.unsub = sub;
  await requestEarlyTail();
  if (!session.isCurrent()) return;
  try {
    await sub.ready;
  } catch (err) {
    if (!session.isCurrent()) return;
    deps.dropSubscription();
    throw err;
  }
  if (!session.isCurrent()) return;

  session.subscribed = true;
  await deps.refetch(run.earlyTail);
}
