import { batch, untrack } from "solid-js";
import type { RenThreadHandle } from "../daemon/client";
import type { TimelineItem } from "./timeline";
import {
  fetchTimelineMessagePage,
  FIRST_TAIL_REQUEST,
  sameTimelineCursor,
  sliceCachedTimelineTail,
  TIMELINE_BATCH_LIMIT,
} from "./timelinePaging";
import {
  filterTimelineOlderPrefix,
  mergeTimelineTailPage,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import { stampCachedTimeline } from "./timelineCache";
import { isStepItem, type TimelineTurnFloor } from "./turns";
import type { TimelinePresentation } from "./timelinePresentation";
import type {
  LoadRunState,
  LoadSession,
  PendingLiveEntry,
  TimelineSessionCore,
} from "./timelineState";

function settledStreamingKey(items: readonly TimelineItem[], key: string | null): string | null {
  if (key === null) return null;
  const index = items.findIndex((item) => item.key === key);
  if (index < 0 || items[index]?.type !== "assistant_message") return null;
  for (let i = index + 1; i < items.length; i++) {
    const item = items[i];
    if (!item || !isStepItem(item)) return null;
  }
  return key;
}

export function computeTimelineFloor(
  confirmedEpoch: string,
  confirmedMaxSeq: number,
  items: readonly TimelineItem[],
  pendingLive: readonly PendingLiveEntry[],
  earlyEvents: readonly PendingLiveEntry[],
): TimelineTurnFloor | null {
  let floorEpoch = confirmedEpoch;
  let floorSeq = confirmedMaxSeq;
  const scanItem = (item: TimelineItem) => {
    const itemSeq = item.seqEnd ?? item.seqStart;
    if (!item.epoch || typeof itemSeq !== "number") return;
    if (!floorEpoch || item.epoch !== floorEpoch) {
      floorEpoch = item.epoch;
      floorSeq = itemSeq;
    } else if (itemSeq > floorSeq) {
      floorSeq = itemSeq;
    }
  };
  for (const item of items) scanItem(item);
  for (const entry of pendingLive) scanItem(entry.item);
  for (const entry of earlyEvents) scanItem(entry.item);
  return floorEpoch && floorSeq >= 0 ? { epoch: floorEpoch, seq: floorSeq } : null;
}

export interface TimelineTailCommitContext {
  core: TimelineSessionCore;
  presentation: TimelinePresentation;
  handle: RenThreadHandle;
  threadId: string;
  session: LoadSession;
  run: LoadRunState;
  bridgeInitial: boolean;
  applyLiveBatch: (
    prev: readonly TimelineItem[],
    entries: readonly PendingLiveEntry[],
  ) => { items: TimelineItem[]; streamingKey: string | null | undefined };
  cancelLiveFlush: () => void;
  clearStartingIfSettled: (threadId: string) => void;
  commitItems: (session: LoadSession, updater: (prev: TimelineItem[]) => TimelineItem[]) => void;
  setSessionBehind: (session: LoadSession, isBehind: boolean) => void;
  setSessionError: (session: LoadSession, error: string | null) => void;
}

export async function fetchTimelineTail(
  ctx: TimelineTailCommitContext,
  myRefetch: number,
  startTurnEpoch: number,
  firstPage = ctx.handle.timeline.refetch(FIRST_TAIL_REQUEST),
): Promise<void> {
  const { core, presentation, handle, threadId, session, run } = ctx;
  const { state, view, stage } = core;
  const startDrops = state.connDrops;
  void firstPage
    .then(() => {
      if (session.landing === "waiting") session.landing = "arrived";
    })
    .catch(() => {});
  const canBridge =
    (run.initialDone || ctx.bridgeInitial) &&
    Boolean(state.confirmedEpoch) &&
    state.confirmedMaxSeq >= 0;
  const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
    direction: "tail",
    firstPage,
    bridgeEpoch: canBridge ? state.confirmedEpoch : undefined,
    bridgeToSeq: canBridge ? state.confirmedMaxSeq : undefined,
    shouldContinue: () => session.isCurrent() && myRefetch === run.refetchSeq,
  });
  const coldOverPage = !canBridge && (page.hasOlder || page.items.length > TIMELINE_BATCH_LIMIT);
  const narrowed =
    !run.initialDone && coldOverPage && !state.pagedOlder
      ? sliceCachedTimelineTail(page.items)
      : null;
  await view.measure(narrowed ? narrowed.visible : page.items, session.threadId);
  if (
    narrowed &&
    narrowed.older.length > 0 &&
    (state.pagedOlder || (!view.isStuck() && presentation.showsRows(threadId)))
  ) {
    await view.measure(narrowed.older, session.threadId);
  }
  const stageOpening = presentation.stageOpened();
  if (stageOpening) await stageOpening;
  if (page.aborted || !session.isCurrent() || myRefetch !== run.refetchSeq) return;

  const pendingStatus = page.agent && run.turnEpoch === startTurnEpoch ? page.agent.status : null;

  const epoch = page.epoch;
  const pageMinSeq = Number.isFinite(page.minEntrySeq) ? page.minEntrySeq : 0;
  const snapMaxSeq = Math.max(page.windowMaxSeq, page.maxEntrySeq);
  const drainedRetirements = run.pendingRetirements.splice(0, run.pendingRetirements.length);
  const allRetirements =
    drainedRetirements.length > 0 || page.retirements.length > 0
      ? [...drainedRetirements, ...page.retirements]
      : undefined;
  const continuesShown =
    !canBridge &&
    !page.reset &&
    state.confirmedEpoch !== "" &&
    state.confirmedEpoch === epoch &&
    state.confirmedMaxSeq >= 0 &&
    pageMinSeq <= state.confirmedMaxSeq + 1 &&
    untrack(core.renderedThreadId) === threadId &&
    untrack(core.items).length > 0;
  const isReset = !(canBridge || continuesShown) || page.reset || page.gapReset || !page.hasOlder;

  const buffered = !run.initialDone ? run.earlyEvents.splice(0, run.earlyEvents.length) : [];
  const queued = state.pendingLive.splice(0, state.pendingLive.length);
  presentation.cancelSwitchHold();
  ctx.cancelLiveFlush();
  const candidates = Array.from(new Set([...buffered, ...run.recentLive, ...queued]));
  const uncovered = candidates.filter((e) => e.epoch === epoch && e.seq > snapMaxSeq);

  const arrive = presentation.takeArrival(threadId);
  const wasSwappedFromOther = untrack(core.renderedThreadId) !== threadId;
  const wasInitial = !run.initialDone;
  const wasReady = untrack(core.ready);
  const swapsStage = untrack(stage.holding);
  const needsReveal =
    wasSwappedFromOther ||
    (wasInitial &&
      (!wasReady ||
        presentation.reportedReadyThreadId() !== threadId ||
        (untrack(core.items).length === 0 && session.error !== null)));
  const liveDuring = Array.from(new Set([...run.recentLive, ...queued]), ({ item }) => item);
  const landed =
    liveDuring.length > 0 && wasReady && !wasInitial && !needsReveal && !untrack(core.switching)
      ? view.landLive?.(threadId, liveDuring, true)
      : undefined;
  state.confirmedEpoch = epoch;
  state.confirmedMaxSeq = snapMaxSeq;
  run.initialDone = true;
  state.showingFallback = false;
  core.setHydratingSnapshot(true);
  let settledKey: string | null | undefined;
  const commitTail = () => {
    session.live =
      Boolean(state.unsub) &&
      startDrops === state.connDrops &&
      untrack(core.connState) === "connected";
    batch(() => {
      if (pendingStatus !== null) {
        if (pendingStatus !== "running" && pendingStatus !== "initializing") {
          core.setStreamBusy(false);
          ctx.clearStartingIfSettled(threadId);
        }
        core.onTurnStatusChange(pendingStatus);
      }
      if (needsReveal) {
        view.stick();
      }
      if (swapsStage) core.dispatchPhase({ type: "mark-ready", threadId });
      ctx.commitItems(session, (prev) => {
        if (isReset) {
          state.bufferedOlder = [];
        } else {
          state.bufferedOlder = filterTimelineOlderPrefix(
            state.bufferedOlder,
            page.items,
            epoch,
            pageMinSeq,
            false,
            allRetirements,
          );
        }
        const base = mergeTimelineTailPage(
          prev,
          page.items,
          epoch,
          pageMinSeq,
          isReset,
          allRetirements,
        );
        const live = uncovered.length > 0 ? ctx.applyLiveBatch(base, uncovered) : undefined;
        const applied = live ? live.items : base;
        if (isReset || (state.bufferedOlder.length === 0 && base.length === page.items.length)) {
          if (!sameTimelineCursor(state.olderCursor, page.startCursor)) {
            core.dispatchOlder({ type: "clear-error", hasOlder: core.hasAnyOlder() });
          }
          state.olderCursor = page.startCursor;
          state.hasNetworkOlder = Boolean(page.hasOlder && state.olderCursor);
        }
        if (isReset) {
          state.expandedOlder = applied.length > TIMELINE_BATCH_LIMIT;
        }
        if (uncovered.length > 0) {
          state.bufferedOlder = stripReplacedTimelineKeys(state.bufferedOlder, applied);
        }
        let visible = applied;
        if (wasInitial && !state.pagedOlder && (state.slicedOnReopen || coldOverPage)) {
          state.slicedOnReopen = false;
          if (!page.reset && !page.gapReset && view.isStuck()) {
            const sliced = sliceCachedTimelineTail(applied);
            if (sliced.older.length > 0) {
              const priorOlder =
                state.bufferedOlder.length > 0
                  ? stripReplacedTimelineKeys(state.bufferedOlder, [
                      ...sliced.older,
                      ...sliced.visible,
                    ])
                  : [];
              state.bufferedOlder =
                priorOlder.length > 0 ? [...priorOlder, ...sliced.older] : sliced.older;
              visible = sliced.visible;
            }
          }
        }
        settledKey = settledStreamingKey(
          visible,
          live?.streamingKey !== undefined ? live.streamingKey : untrack(core.streamingItemKey),
        );
        core.dispatchOlder({ type: "sync-availability", hasOlder: core.hasAnyOlder() });
        return visible;
      });
      stampCachedTimeline(threadId, page.agent?.updatedAt);
      if (
        pendingStatus !== null &&
        pendingStatus !== "running" &&
        pendingStatus !== "initializing" &&
        !untrack(core.streamBusy)
      ) {
        core.setTurnFloor(
          computeTimelineFloor(
            state.confirmedEpoch,
            state.confirmedMaxSeq,
            untrack(core.items),
            state.pendingLive,
            run.earlyEvents,
          ),
        );
      }
      if (settledKey !== undefined) core.setStreamingItemKey(settledKey);
      core.dispatchPhase({ type: "stop-loading" });
      core.setHandoffPending(false);
      ctx.setSessionBehind(session, session.behind && !state.unsub);
      if (state.unsub) ctx.setSessionError(session, null);
      core.setHistoryVersion(`${threadId}:${epoch}:${snapMaxSeq}`);
    });
  };
  if (!needsReveal && !view.isStuck() && view.holdReadingAnchor) {
    view.holdReadingAnchor(commitTail);
  } else {
    commitTail();
  }
  core.setHydratingSnapshot(false);

  if (needsReveal) {
    view.grace(450);
    if (wasReady || swapsStage) {
      view.beforeWrite?.();
      view.write();
    }
    presentation.revealAtBottom(session, arrive);
  } else if (wasInitial) {
    if (view.isStuck()) {
      view.grace(450);
      view.sync();
    }
  } else {
    (landed ?? view.follow)();
  }
}
