import { batch, untrack } from "solid-js";
import { isTurnActive } from "../daemon/threads";
import { arrivesWithMotion, threadArrivalStartOpacity, type ThreadWait } from "./threadArrival";
import type { TimelineItem } from "./timeline";
import { sliceCachedTimelineTail, TIMELINE_BATCH_LIMIT } from "./timelinePaging";
import { reconcileTimelineItems } from "./timelineReconcile";
import { readCachedTimeline, touchCachedTimeline, type CachedTimeline } from "./timelineCache";
import type { LoadSession, TimelineSessionCore } from "./timelineState";

interface TimelinePresentationOptions {
  core: TimelineSessionCore;
  switchHoldMs: number;
  switchLeaveMs: number;
  reconnectHoldMs: number;
}

export interface LoadPresentationInput {
  threadId: string;
  session: LoadSession;
  sameThread: boolean;
  wasReady: boolean;
  returning: boolean;
  retryingEmpty: boolean;
  preservedBufferedOlder: TimelineItem[];
  preservedExpandedOlder: boolean;
}

export type TimelinePresentation = ReturnType<typeof createTimelinePresentation>;

export function createTimelinePresentation(options: TimelinePresentationOptions) {
  const { core } = options;
  const { state, view, stage } = core;

  let switchClearTimer: ReturnType<typeof setTimeout> | undefined;
  let switchStartedAt = 0;
  let wait: ThreadWait | null = null;
  let reportedReadyThreadId: string | null = null;

  const showThread = (threadId: string | null) => {
    if (untrack(core.renderedThreadId) !== threadId) {
      core.dispatchOlder({ type: "reset" });
    }
    core.setBehind(state.current?.behind ?? false);
    core.dispatchPhase({
      type: "show-thread",
      threadId,
      error: state.current?.error ?? null,
    });
    if (threadId) stage.commit(threadId);
  };

  const stageOpened = (): Promise<void> | null => {
    const gate = { opened: false };
    const promise = new Promise<void>((resolve) =>
      stage.whenOpen(() => {
        gate.opened = true;
        resolve();
      }),
    );
    return gate.opened ? null : promise;
  };

  const whenStageOpens = (session: LoadSession, run: () => void) =>
    stage.whenOpen(() => {
      if (session.isCurrent()) run();
    });

  const showsRows = (threadId: string) =>
    untrack(core.renderedThreadId) === threadId && untrack(core.items).length > 0;

  const reportReady = (id: string | null) => {
    if (reportedReadyThreadId === id) return;
    reportedReadyThreadId = id;
    core.onReadyChange(id);
  };

  const beginWait = () => {
    wait ??= { since: performance.now(), left: false };
  };

  const clearWait = () => {
    wait = null;
  };

  const takeArrival = (threadId: string) => {
    const showing = showsRows(threadId);
    const currentWait = wait;
    const arrive = !showing && arrivesWithMotion(currentWait, performance.now());
    const fromOpacity = threadArrivalStartOpacity(currentWait);
    wait = null;
    return { arrive, fromOpacity };
  };

  const cancelSwitchHold = () => {
    clearTimeout(switchClearTimer);
  };

  const revealAtBottom = (
    session: LoadSession,
    arrival: { arrive: boolean; fromOpacity: number },
  ) => {
    view.reveal(
      session.isCurrent,
      () => {
        core.dispatchPhase({ type: "mark-ready", threadId: session.threadId });
        reportReady(session.threadId);
      },
      arrival.arrive,
      arrival.fromOpacity,
    );
  };

  const adoptCache = (threadId: string, cached: CachedTimeline) => {
    touchCachedTimeline(threadId, cached);
    state.olderCursor = cached.olderCursor;
    state.hasNetworkOlder = Boolean(cached.hasOlder && cached.olderCursor);
    state.expandedOlder = cached.expandedOlder;
    state.confirmedEpoch = cached.confirmedEpoch;
    state.confirmedMaxSeq = cached.confirmedMaxSeq;
  };

  const showCached = (session: LoadSession, cached: CachedTimeline) => {
    const { threadId } = session;
    adoptCache(threadId, cached);
    const keepSinglePage =
      !cached.hasOlder && !cached.expandedOlder && cached.items.length <= TIMELINE_BATCH_LIMIT;
    const { older, visible } = keepSinglePage
      ? { older: [], visible: cached.items }
      : sliceCachedTimelineTail(cached.items);
    state.bufferedOlder = older;
    state.slicedOnReopen = older.length > 0;
    const arrive = takeArrival(threadId);
    batch(() => {
      showThread(threadId);
      core.dispatchOlder({ type: "sync-availability", hasOlder: core.hasAnyOlder() });
      view.stick();
      core.setItems(visible);
      core.dispatchPhase({ type: "mark-ready", threadId });
      core.dispatchPhase({ type: "stop-loading" });
    });
    view.grace(450);
    queueMicrotask(() => {
      if (!session.isCurrent()) return;
      view.beforeWrite?.();
      view.write();
    });
    revealAtBottom(session, arrive);
  };

  const showFallback = (session: LoadSession): boolean => {
    const cached = readCachedTimeline(session.threadId);
    if (!cached || cached.items.length === 0) return false;
    showCached(session, cached);
    state.showingFallback = true;
    return true;
  };

  const showLoadError = (threadId: string) => {
    wait = null;
    batch(() => {
      if (untrack(core.renderedThreadId) !== threadId) core.setItems([]);
      showThread(threadId);
      const err = state.current?.error;
      if (err != null) {
        core.dispatchPhase({ type: "show-error", threadId, error: err });
      } else {
        core.dispatchPhase({ type: "mark-ready", threadId });
      }
      reportReady(core.connState() === "connected" || showsRows(threadId) ? threadId : null);
    });
  };

  const showEmptyLoading = (threadId: string) => {
    if (state.current?.error != null) {
      showLoadError(threadId);
      return;
    }
    batch(() => {
      showThread(threadId);
      core.dispatchPhase({ type: "start-loading", threadId });
      reportReady(null);
      view.stick();
      core.setItems([]);
    });
  };

  const holdSwitch = (session: LoadSession, delay: number, leave: boolean) => {
    switchClearTimer = setTimeout(() => {
      if (!session.isCurrent()) return;
      if (session.landing === "arrived") {
        session.landing = "extended";
        holdSwitch(session, options.switchHoldMs, leave);
        return;
      }
      if (showFallback(session) || !leave) return;
      if (untrack(core.items).length === 0) {
        showEmptyLoading(session.threadId);
        return;
      }
      if (wait) wait.left = true;
      core.dispatchPhase({ type: "start-leaving" });
      switchClearTimer = setTimeout(() => {
        if (session.isCurrent()) showEmptyLoading(session.threadId);
      }, options.switchLeaveMs);
    }, delay);
  };

  const failLoad = (session: LoadSession, errText: string) => {
    cancelSwitchHold();
    core.setHandoffPending(false);
    session.error = errText;
    whenStageOpens(session, () =>
      batch(() => {
        if (!showsRows(session.threadId)) showFallback(session);
        showLoadError(session.threadId);
      }),
    );
  };

  const holdForStage = (session: LoadSession, cached: CachedTimeline) => {
    adoptCache(session.threadId, cached);
    beginWait();
    core.dispatchPhase({ type: "start-switching" });
    whenStageOpens(session, () => {
      if (untrack(core.renderedThreadId) === session.threadId) return;
      showCached(session, readCachedTimeline(session.threadId) ?? cached);
    });
  };

  const resumeShown = (threadId: string, cached: CachedTimeline): boolean => {
    const firstKey = untrack(core.items)[0]?.key;
    const start = cached.items.findIndex((item) => item.key === firstKey);
    if (start < 0) return false;
    adoptCache(threadId, cached);
    state.bufferedOlder = cached.items.slice(0, start);
    wait = null;
    batch(() => {
      core.setItems((prev) => reconcileTimelineItems(prev, cached.items.slice(start)));
      core.dispatchOlder({ type: "sync-availability", hasOlder: core.hasAnyOlder() });
      core.dispatchPhase({ type: "cancel-switching" });
      core.dispatchPhase({ type: "stop-loading" });
    });
    return true;
  };

  const prepareLoadPresentation = (input: LoadPresentationInput): boolean => {
    const {
      threadId,
      session,
      sameThread,
      wasReady,
      returning,
      retryingEmpty,
      preservedBufferedOlder,
      preservedExpandedOlder,
    } = input;
    const cached = readCachedTimeline(threadId);
    const showing = showsRows(threadId);
    const hasPending = untrack(() => (core.optimistic()?.messagesFor(threadId) ?? []).length > 0);
    const droppedAt = core.getDroppedAt();
    const offline =
      untrack(core.connState) !== "connected" &&
      droppedAt !== null &&
      performance.now() - droppedAt > options.reconnectHoldMs;
    const usableCache =
      cached !== undefined &&
      cached.items.length > 0 &&
      (showing ||
        hasPending ||
        offline ||
        !(cached.stale || isTurnActive(untrack(core.threadStatus))));
    const reloadingFallback = sameThread && showing && state.showingFallback;
    state.showingFallback = reloadingFallback;
    const bridgeInitial = usableCache && !reloadingFallback;
    if (usableCache && sameThread && showing) {
      adoptCache(threadId, cached);
      state.bufferedOlder = preservedBufferedOlder;
      state.expandedOlder = cached.expandedOlder || preservedExpandedOlder;
      core.dispatchOlder({ type: "sync-availability", hasOlder: core.hasAnyOlder() });
      core.dispatchPhase({ type: "stop-loading" });
    } else if (usableCache && returning && resumeShown(threadId, cached)) {
      reportReady(threadId);
    } else if (
      returning &&
      untrack(core.items).length === 0 &&
      (session.error !== null || cached?.items.length === 0)
    ) {
      wait = null;
      core.dispatchPhase({ type: "cancel-switching" });
      core.dispatchPhase({ type: "stop-loading" });
      reportReady(threadId);
    } else if (usableCache) {
      if (untrack(stage.holding)) holdForStage(session, cached);
      else showCached(session, cached);
    } else if (sameThread && untrack(core.switching) && !untrack(core.leaving)) {
      holdSwitch(
        session,
        Math.max(0, switchStartedAt + options.switchHoldMs - performance.now()),
        true,
      );
    } else if (sameThread && wasReady && !untrack(core.switching) && !retryingEmpty) {
      core.dispatchPhase({ type: "stop-loading" });
    } else {
      const holdsShown =
        !sameThread &&
        !hasPending &&
        untrack(
          () =>
            !core.leaving() &&
            ((core.renderedThreadId() !== null && core.items().length > 0) ||
              returning ||
              stage.holding()),
        );
      if (hasPending) wait = null;
      else beginWait();
      if (holdsShown) {
        switchStartedAt = performance.now();
        core.dispatchPhase({ type: "start-switching" });
        holdSwitch(session, options.switchHoldMs, true);
      } else {
        whenStageOpens(session, () => showEmptyLoading(threadId));
        holdSwitch(session, options.switchHoldMs, false);
      }
    }
    return bridgeInitial;
  };

  const prepareForSentTurn = (threadId: string): boolean => {
    if (state.current?.threadId !== threadId) return false;
    wait = null;
    if (untrack(core.switching) || untrack(core.renderedThreadId) !== threadId) {
      cancelSwitchHold();
      if (showFallback(state.current)) return true;
      batch(() => {
        showThread(threadId);
        core.dispatchPhase({ type: "start-loading", threadId });
        core.setItems([]);
        view.stick();
      });
    }
    return true;
  };

  return {
    reportedReadyThreadId: () => reportedReadyThreadId,
    showThread,
    stageOpened,
    showsRows,
    reportReady,
    clearWait,
    takeArrival,
    cancelSwitchHold,
    failLoad,
    revealAtBottom,
    prepareLoadPresentation,
    prepareForSentTurn,
  };
}
