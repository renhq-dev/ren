import { batch, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import type { StageGate } from "../threads/stageSwitch";
import {
  fetchTimelineMessagePage,
  filterTimelineOlderPrefix,
  FIRST_TAIL_REQUEST,
  mergeTimelineTailPage,
  sameTimelineCursor,
  sliceCachedTimelineTail,
  stripReplacedTimelineKeys,
  TIMELINE_BATCH_LIMIT,
  type TimelineCursor,
  type TimelineItem,
  type TimelineRetirement,
} from "./timeline";
import { stampCachedTimeline } from "./timelineCache";
import { isStepItem, type TimelineTurnFloor } from "./turns";

export interface PendingLiveEntry {
  item: TimelineItem;
  epoch: string;
  seq: number;
  allowAppend: boolean;
}

export interface LoadSession {
  threadId: string;
  isCurrent: () => boolean;
  creating: boolean;
  subscribed: boolean;
  landing: "waiting" | "arrived" | "extended";
  live: boolean;
  error: string | null;
  behind: boolean;
}

export interface EarlyTail {
  turnEpoch: number;
  page: ReturnType<ReturnType<RenDaemonClient["agents"]["ref"]>["timeline"]["refetch"]>;
}

export interface TimelineSessionView {
  measure: (items: readonly TimelineItem[], threadId: string) => Promise<void>;
  requestFrame: (run: () => void) => number;
  cancelFrame: (id: number) => void;
  reveal: (
    isCurrent: () => boolean,
    shown: () => void,
    arrive: boolean,
    fromOpacity?: number,
  ) => void;
  grace: (ms?: number) => void;
  stick: () => void;
  write: () => void;
  beforeWrite?: () => void;
  sync: () => void;
  follow: () => void;
  isStuck: () => boolean;
  holdOffset: (update: () => void) => void;
  holdReadingAnchor?: (update: () => void) => void;
  landLive?: (threadId: string, items: readonly TimelineItem[], snapshot?: boolean) => () => void;
  reset: () => void;
}

export interface TimelineBufferState {
  current: LoadSession | null;
  pendingLive: PendingLiveEntry[];
  newTurnBoundary: boolean;
  bufferedOlder: TimelineItem[];
  olderCursor: TimelineCursor | null;
  hasNetworkOlder: boolean;
  expandedOlder: boolean;
  slicedOnReopen: boolean;
  pagedOlder: boolean;
  showingFallback: boolean;
  connDrops: number;
  confirmedEpoch: string;
  confirmedMaxSeq: number;
  activeRefetch: ((missedEvents?: boolean) => Promise<void>) | null;
  unsub: (() => void) | null;
}

export interface LoadRunState {
  refetchSeq: number;
  pendingRefetch: number;
  activeRefetches: number;
  turnEpoch: number;
  initialDone: boolean;
  retriedInitial: boolean;
  earlyTail: EarlyTail | null;
  pendingRetirements: TimelineRetirement[];
  earlyEvents: PendingLiveEntry[];
  recentLive: PendingLiveEntry[];
}

function settledStreamingKey(items: readonly TimelineItem[], key: string | null): string | null {
  if (key === null) return null;
  const index = items.findIndex((item) => item.key === key);
  if (index < 0 || items[index].type !== "assistant_message") return null;
  for (let i = index + 1; i < items.length; i++) {
    if (!isStepItem(items[i])) return null;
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

export interface TimelineTailCommitDeps {
  handle: ReturnType<RenDaemonClient["agents"]["ref"]>;
  threadId: string;
  session: LoadSession;
  state: TimelineBufferState;
  run: LoadRunState;
  bridgeInitial: boolean;
  view: TimelineSessionView;
  stage: StageGate;
  connState: () => DaemonConnState | undefined;
  items: () => TimelineItem[];
  renderedThreadId: () => string | null;
  ready: () => boolean;
  switching: () => boolean;
  streamBusy: () => boolean;
  streamingItemKey: () => string | null;
  reportedReadyThreadId: () => string | null;
  applyLiveBatch: (
    prev: readonly TimelineItem[],
    entries: readonly PendingLiveEntry[],
  ) => { items: TimelineItem[]; streamingKey: string | null | undefined };
  hasAnyOlder: () => boolean;
  showsRows: (threadId: string) => boolean;
  stageOpened: () => Promise<void> | null;
  cancelSwitchHold: () => void;
  cancelLiveFlush: () => void;
  takeArrival: (threadId: string) => { arrive: boolean; fromOpacity: number };
  clearStartingIfSettled: (threadId: string) => void;
  commitItems: (session: LoadSession, updater: (prev: TimelineItem[]) => TimelineItem[]) => void;
  revealAtBottom: (session: LoadSession, arrival: { arrive: boolean; fromOpacity: number }) => void;
  setSessionBehind: (session: LoadSession, isBehind: boolean) => void;
  setSessionError: (session: LoadSession, error: string | null) => void;
  setHydratingSnapshot: (value: boolean) => void;
  setStreamBusy: (value: boolean) => void;
  setReady: (value: boolean) => void;
  setOlderError: (value: string | null) => void;
  setHasOlder: (value: boolean) => void;
  setTurnFloor: (value: TimelineTurnFloor | null) => void;
  setStreamingItemKey: (value: string | null) => void;
  setLoading: (value: boolean) => void;
  setHandoffPending: (value: boolean) => void;
  setHistoryVersion: (value: string) => void;
  onTurnStatusChange: (status: RenAgent["status"]) => void;
}

export async function fetchTimelineTail(
  deps: TimelineTailCommitDeps,
  myRefetch: number,
  startTurnEpoch: number,
  firstPage = deps.handle.timeline.refetch(FIRST_TAIL_REQUEST),
): Promise<void> {
  const { handle, threadId, session, state, run, view, stage } = deps;
  const startDrops = state.connDrops;
  void firstPage
    .then(() => {
      if (session.landing === "waiting") session.landing = "arrived";
    })
    .catch(() => {});
  const canBridge =
    (run.initialDone || deps.bridgeInitial) &&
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
    (state.pagedOlder || (!view.isStuck() && deps.showsRows(threadId)))
  ) {
    await view.measure(narrowed.older, session.threadId);
  }
  const stageOpening = deps.stageOpened();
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
    untrack(deps.renderedThreadId) === threadId &&
    untrack(deps.items).length > 0;
  const isReset = !(canBridge || continuesShown) || page.reset || page.gapReset || !page.hasOlder;

  const buffered = !run.initialDone ? run.earlyEvents.splice(0, run.earlyEvents.length) : [];
  const queued = state.pendingLive.splice(0, state.pendingLive.length);
  deps.cancelSwitchHold();
  deps.cancelLiveFlush();
  const candidates = Array.from(new Set([...buffered, ...run.recentLive, ...queued]));
  const uncovered = candidates.filter((e) => e.epoch === epoch && e.seq > snapMaxSeq);

  const arrive = deps.takeArrival(threadId);
  const wasSwappedFromOther = untrack(deps.renderedThreadId) !== threadId;
  const wasInitial = !run.initialDone;
  const wasReady = untrack(deps.ready);
  const swapsStage = untrack(stage.holding);
  const needsReveal =
    wasSwappedFromOther ||
    (wasInitial &&
      (!wasReady ||
        deps.reportedReadyThreadId() !== threadId ||
        (untrack(deps.items).length === 0 && session.error !== null)));
  const liveDuring = Array.from(new Set([...run.recentLive, ...queued]), ({ item }) => item);
  const landed =
    liveDuring.length > 0 && wasReady && !wasInitial && !needsReveal && !untrack(deps.switching)
      ? view.landLive?.(threadId, liveDuring, true)
      : undefined;
  state.confirmedEpoch = epoch;
  state.confirmedMaxSeq = snapMaxSeq;
  run.initialDone = true;
  state.showingFallback = false;
  deps.setHydratingSnapshot(true);
  let settledKey: string | null | undefined;
  const commitTail = () => {
    session.live =
      Boolean(state.unsub) &&
      startDrops === state.connDrops &&
      untrack(deps.connState) === "connected";
    batch(() => {
      if (pendingStatus !== null) {
        if (pendingStatus !== "running" && pendingStatus !== "initializing") {
          deps.setStreamBusy(false);
          deps.clearStartingIfSettled(threadId);
        }
        deps.onTurnStatusChange(pendingStatus);
      }
      if (needsReveal) {
        view.stick();
      }
      if (swapsStage) deps.setReady(true);
      deps.commitItems(session, (prev) => {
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
        const live = uncovered.length > 0 ? deps.applyLiveBatch(base, uncovered) : undefined;
        const applied = live ? live.items : base;
        if (isReset || (state.bufferedOlder.length === 0 && base.length === page.items.length)) {
          if (!sameTimelineCursor(state.olderCursor, page.startCursor)) deps.setOlderError(null);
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
          live?.streamingKey !== undefined ? live.streamingKey : untrack(deps.streamingItemKey),
        );
        deps.setHasOlder(deps.hasAnyOlder());
        return visible;
      });
      stampCachedTimeline(threadId, page.agent?.updatedAt);
      if (
        pendingStatus !== null &&
        pendingStatus !== "running" &&
        pendingStatus !== "initializing" &&
        !untrack(deps.streamBusy)
      ) {
        deps.setTurnFloor(
          computeTimelineFloor(
            state.confirmedEpoch,
            state.confirmedMaxSeq,
            untrack(deps.items),
            state.pendingLive,
            run.earlyEvents,
          ),
        );
      }
      if (settledKey !== undefined) deps.setStreamingItemKey(settledKey);
      deps.setLoading(false);
      deps.setHandoffPending(false);
      deps.setSessionBehind(session, session.behind && !state.unsub);
      if (state.unsub) deps.setSessionError(session, null);
      deps.setHistoryVersion(`${threadId}:${epoch}:${snapMaxSeq}`);
    });
  };
  if (!needsReveal && !view.isStuck() && view.holdReadingAnchor) {
    view.holdReadingAnchor(commitTail);
  } else {
    commitTail();
  }
  deps.setHydratingSnapshot(false);

  if (needsReveal) {
    view.grace(450);
    if (wasReady || swapsStage) {
      view.beforeWrite?.();
      view.write();
    }
    deps.revealAtBottom(session, arrive);
  } else if (wasInitial) {
    if (view.isStuck()) {
      view.grace(450);
      view.sync();
    }
  } else {
    (landed ?? view.follow)();
  }
}
