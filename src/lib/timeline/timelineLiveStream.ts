import { batch, untrack } from "solid-js";
import type { RenThreadHandle } from "../daemon/client";
import { shouldRefetchOnEvent, toTimelineItem } from "./timeline";
import { FIRST_TAIL_REQUEST } from "./timelinePaging";
import { pruneRetiredTimelineItems } from "./timelineReconcile";
import { cacheTimeline, readCachedTimeline } from "./timelineCache";
import { isToolRunning } from "./turns";
import { computeTimelineFloor } from "./timelineTailCommit";
import type {
  EarlyTail,
  LoadRunState,
  LoadSession,
  PendingLiveEntry,
  TimelineSessionCore,
} from "./timelineState";

function dropRetired(entries: PendingLiveEntry[], retireFrom: number) {
  for (let k = entries.length - 1; k >= 0; k--) {
    if ((entries[k]?.seq ?? -1) >= retireFrom) entries.splice(k, 1);
  }
}

export interface TimelineLiveStreamContext {
  core: TimelineSessionCore;
  handle: RenThreadHandle;
  threadId: string;
  session: LoadSession;
  run: LoadRunState;
  skippedPrevious: boolean;
  dropSubscription: () => void;
  flushPendingLive: (session: LoadSession) => void;
  enqueueLiveEntry: (session: LoadSession, entry: PendingLiveEntry) => void;
  clearStartingIfSettled: (threadId: string) => void;
  setSessionError: (session: LoadSession, error: string | null) => void;
  setSessionBehind: (session: LoadSession, isBehind: boolean) => void;
  refetch: (early?: EarlyTail | null) => Promise<void>;
}

export async function attachTimelineSubscription(ctx: TimelineLiveStreamContext): Promise<void> {
  const { core, handle, threadId, session, run } = ctx;
  const { state, view } = core;

  const currentTimelineFloor = () =>
    computeTimelineFloor(
      state.confirmedEpoch,
      state.confirmedMaxSeq,
      untrack(core.items),
      state.pendingLive,
      run.earlyEvents,
    );

  const requestEarlyTail = async () => {
    if (ctx.skippedPrevious) return;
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
    if (missedEvents) ctx.setSessionBehind(session, true);
    if (!session.subscribed) {
      await requestEarlyTail();
      return;
    }
    await ctx.refetch();
  };

  const sub = handle.timeline.subscribe((ev) => {
    if (!session.isCurrent()) return;
    const inner = ev.event;

    if (inner.type === "error") {
      session.live = false;
      ctx.dropSubscription();
      batch(() => {
        ctx.setSessionError(session, inner.error);
        ctx.setSessionBehind(session, true);
      });
      return;
    }

    if (inner.type === "turn_started") {
      run.turnEpoch++;
      state.newTurnBoundary = true;
      core.setTurnFloor(currentTimelineFloor());
      core.setStreamingItemKey(null);
      core.setLiveTurnStartMs(Date.now());
      core.setStreamBusy(true);
      core.optimistic()?.clearStarting(threadId);
      core.onTurnStatusChange("running");
    } else if (
      inner.type === "turn_completed" ||
      inner.type === "turn_failed" ||
      inner.type === "turn_canceled"
    ) {
      run.turnEpoch++;
      if (state.pendingLive.length > 0) ctx.flushPendingLive(session);
      const nextPending = inner.type !== "turn_failed" && Boolean(inner.nextTurnPending);
      const settleTurn = () => {
        batch(() => {
          core.setTurnFloor(currentTimelineFloor());
          core.setStreamingItemKey(null);
          core.incrementTurnCompletions();
          if (!nextPending) {
            core.setLiveTurnStartMs(null);
            core.setStreamBusy(false);
          } else {
            core.setLiveTurnStartMs(Date.now());
          }
        });
        if (!nextPending) {
          ctx.clearStartingIfSettled(threadId);
          core.onTurnStatusChange(inner.type === "turn_failed" ? "error" : "idle");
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
        core.setTurnFloor(null);
        state.bufferedOlder = [];
        state.expandedOlder = false;
        core.dispatchOlder({ type: "sync-availability", hasOlder: core.hasAnyOlder() });
        run.pendingRetirements.length = 0;
        state.pendingLive = [];
        run.earlyEvents.length = 0;
        run.recentLive.length = 0;
      } else if (inner.type === "rewind") {
        const { seq, retireFromSeq: retireFrom } = inner;
        const retirement = { seq, retireFromSeq: retireFrom };
        run.pendingRetirements.push(retirement);
        state.bufferedOlder = pruneRetiredTimelineItems(state.bufferedOlder, [retirement]);
        core.dispatchOlder({ type: "sync-availability", hasOlder: core.hasAnyOlder() });
        if (state.confirmedMaxSeq >= retireFrom) {
          state.confirmedMaxSeq = retireFrom > 0 ? retireFrom - 1 : -1;
        }
        core.setTurnFloor((prev) =>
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
      void ctx.refetch();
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
        core.setStreamBusy(true);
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
        ctx.enqueueLiveEntry(session, entry);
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
    ctx.dropSubscription();
    throw err;
  }
  if (!session.isCurrent()) return;

  session.subscribed = true;
  await ctx.refetch(run.earlyTail);
}
