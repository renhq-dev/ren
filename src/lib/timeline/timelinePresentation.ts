import { batch, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { OptimisticStore } from "../composer/optimistic";
import type { DaemonConnState } from "../daemon/daemon";
import type { StageGate } from "../threads/stageSwitch";
import { isTurnActive } from "../threads/threadActions";
import { arrivesWithMotion, threadArrivalStartOpacity, type ThreadWait } from "./threadArrival";
import {
  reconcileTimelineItems,
  sliceCachedTimelineTail,
  TIMELINE_BATCH_LIMIT,
  type TimelineItem,
} from "./timeline";
import { readCachedTimeline, touchCachedTimeline, type CachedTimeline } from "./timelineCache";
import type { LoadSession, TimelineBufferState, TimelineSessionView } from "./timelineTailCommit";

interface TimelinePresentationDeps {
  state: TimelineBufferState;
  view: TimelineSessionView;
  stage: StageGate;
  switchHoldMs: number;
  switchLeaveMs: number;
  reconnectHoldMs: number;
  connState: () => DaemonConnState | undefined;
  threadStatus: () => RenAgent["status"] | null | undefined;
  optimistic: () => OptimisticStore | undefined;
  items: () => TimelineItem[];
  setItems: (next: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])) => void;
  renderedThreadId: () => string | null;
  setRenderedThreadId: (id: string | null) => void;
  ready: () => boolean;
  setReady: (value: boolean) => void;
  switching: () => boolean;
  setSwitching: (value: boolean) => void;
  leaving: () => boolean;
  setLeaving: (value: boolean) => void;
  setLoading: (value: boolean) => void;
  setLoadingOlder: (value: boolean) => void;
  setOlderError: (value: string | null) => void;
  setHasOlder: (value: boolean) => void;
  setLoadError: (value: string | null) => void;
  setBehind: (value: boolean) => void;
  setHandoffPending: (value: boolean) => void;
  hasAnyOlder: () => boolean;
  getDroppedAt: () => number | null;
  onReadyChange: (threadId: string | null) => void;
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

export function createTimelinePresentation(deps: TimelinePresentationDeps) {
  const { state, view, stage } = deps;

  let switchClearTimer: ReturnType<typeof setTimeout> | undefined;
  let switchStartedAt = 0;
  let wait: ThreadWait | null = null;
  let reportedReadyThreadId: string | null = null;

  const showThread = (threadId: string | null) => {
    if (untrack(deps.renderedThreadId) !== threadId) {
      deps.setHasOlder(false);
      deps.setLoadingOlder(false);
      deps.setOlderError(null);
    }
    deps.setLoadError(state.current?.error ?? null);
    deps.setBehind(state.current?.behind ?? false);
    deps.setSwitching(false);
    deps.setLeaving(false);
    deps.setRenderedThreadId(threadId);
    if (threadId) stage.commit(threadId);
  };

  const stageOpened = (): Promise<void> | null => {
    const state = { opened: false };
    const promise = new Promise<void>((resolve) =>
      stage.whenOpen(() => {
        state.opened = true;
        resolve();
      }),
    );
    return state.opened ? null : promise;
  };

  const whenStageOpens = (session: LoadSession, run: () => void) =>
    stage.whenOpen(() => {
      if (session.isCurrent()) run();
    });

  const showsRows = (threadId: string) =>
    untrack(deps.renderedThreadId) === threadId && untrack(deps.items).length > 0;

  const reportReady = (id: string | null) => {
    if (reportedReadyThreadId === id) return;
    reportedReadyThreadId = id;
    deps.onReadyChange(id);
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
        deps.setReady(true);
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
      deps.setHasOlder(deps.hasAnyOlder());
      view.stick();
      deps.setItems(visible);
      deps.setReady(true);
      deps.setLoading(false);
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
      if (untrack(deps.renderedThreadId) !== threadId) deps.setItems([]);
      showThread(threadId);
      deps.setLoading(false);
      deps.setReady(true);
      reportReady(deps.connState() === "connected" || showsRows(threadId) ? threadId : null);
    });
  };

  const showEmptyLoading = (threadId: string) => {
    if (state.current?.error != null) {
      showLoadError(threadId);
      return;
    }
    batch(() => {
      showThread(threadId);
      deps.setReady(false);
      reportReady(null);
      deps.setLoading(true);
      view.stick();
      deps.setItems([]);
    });
  };

  const holdSwitch = (session: LoadSession, delay: number, leave: boolean) => {
    switchClearTimer = setTimeout(() => {
      if (!session.isCurrent()) return;
      if (session.landing === "arrived") {
        session.landing = "extended";
        holdSwitch(session, deps.switchHoldMs, leave);
        return;
      }
      if (showFallback(session) || !leave) return;
      if (untrack(deps.items).length === 0) {
        showEmptyLoading(session.threadId);
        return;
      }
      if (wait) wait.left = true;
      deps.setLeaving(true);
      switchClearTimer = setTimeout(() => {
        if (session.isCurrent()) showEmptyLoading(session.threadId);
      }, deps.switchLeaveMs);
    }, delay);
  };

  const failLoad = (session: LoadSession, errText: string) => {
    cancelSwitchHold();
    deps.setHandoffPending(false);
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
    deps.setSwitching(true);
    deps.setLoading(false);
    whenStageOpens(session, () => {
      if (untrack(deps.renderedThreadId) === session.threadId) return;
      showCached(session, readCachedTimeline(session.threadId) ?? cached);
    });
  };

  const resumeShown = (threadId: string, cached: CachedTimeline): boolean => {
    const firstKey = untrack(deps.items)[0]?.key;
    const start = cached.items.findIndex((item) => item.key === firstKey);
    if (start < 0) return false;
    adoptCache(threadId, cached);
    state.bufferedOlder = cached.items.slice(0, start);
    wait = null;
    batch(() => {
      deps.setItems((prev) => reconcileTimelineItems(prev, cached.items.slice(start)));
      deps.setHasOlder(deps.hasAnyOlder());
      deps.setSwitching(false);
      deps.setLeaving(false);
      deps.setLoading(false);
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
    const hasPending = untrack(() => (deps.optimistic()?.messagesFor(threadId) ?? []).length > 0);
    const droppedAt = deps.getDroppedAt();
    const offline =
      untrack(deps.connState) !== "connected" &&
      droppedAt !== null &&
      performance.now() - droppedAt > deps.reconnectHoldMs;
    const usableCache =
      cached !== undefined &&
      cached.items.length > 0 &&
      (showing ||
        hasPending ||
        offline ||
        !(cached.stale || isTurnActive(untrack(deps.threadStatus))));
    const reloadingFallback = sameThread && showing && state.showingFallback;
    state.showingFallback = reloadingFallback;
    const bridgeInitial = usableCache && !reloadingFallback;
    if (usableCache && sameThread && showing) {
      adoptCache(threadId, cached);
      state.bufferedOlder = preservedBufferedOlder;
      state.expandedOlder = cached.expandedOlder || preservedExpandedOlder;
      deps.setHasOlder(deps.hasAnyOlder());
      deps.setLoading(false);
    } else if (usableCache && returning && resumeShown(threadId, cached)) {
      reportReady(threadId);
    } else if (
      returning &&
      untrack(deps.items).length === 0 &&
      (session.error !== null || cached?.items.length === 0)
    ) {
      wait = null;
      deps.setSwitching(false);
      deps.setLoading(false);
      reportReady(threadId);
    } else if (usableCache) {
      if (untrack(stage.holding)) holdForStage(session, cached);
      else showCached(session, cached);
    } else if (sameThread && untrack(deps.switching) && !untrack(deps.leaving)) {
      holdSwitch(
        session,
        Math.max(0, switchStartedAt + deps.switchHoldMs - performance.now()),
        true,
      );
    } else if (sameThread && wasReady && !untrack(deps.switching) && !retryingEmpty) {
      deps.setLoading(false);
    } else {
      const holdsShown =
        !sameThread &&
        !hasPending &&
        untrack(
          () =>
            !deps.leaving() &&
            ((deps.renderedThreadId() !== null && deps.items().length > 0) ||
              returning ||
              stage.holding()),
        );
      if (hasPending) wait = null;
      else beginWait();
      if (holdsShown) {
        switchStartedAt = performance.now();
        deps.setSwitching(true);
        deps.setLoading(false);
        holdSwitch(session, deps.switchHoldMs, true);
      } else {
        whenStageOpens(session, () => showEmptyLoading(threadId));
        holdSwitch(session, deps.switchHoldMs, false);
      }
    }
    return bridgeInitial;
  };

  const prepareForSentTurn = (threadId: string): boolean => {
    if (state.current?.threadId !== threadId) return false;
    wait = null;
    if (untrack(deps.switching) || untrack(deps.renderedThreadId) !== threadId) {
      cancelSwitchHold();
      if (showFallback(state.current)) return true;
      batch(() => {
        showThread(threadId);
        deps.setReady(false);
        deps.setLoading(true);
        deps.setItems([]);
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
