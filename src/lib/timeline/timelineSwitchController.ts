import { createMemo, createSignal, untrack } from "solid-js";
import { isTurnActive } from "../daemon/threads";
import { arrivesWithMotion, type ThreadWait } from "./threadArrival";
import type { TimelineItem } from "./timeline";
import type { TimelineBuffer } from "./timelineBuffer";
import {
  cachedPage,
  readCachedTimeline,
  retainThreadSession,
  touchCachedTimeline,
  type CachedTimeline,
} from "./timelineCache";
import type { TimelinePagination } from "./timelinePagination";
import { reconcileTimelineItems } from "./timelineReconcile";
import type { LoadSession } from "./timelineState";

export const SWITCH_HOLD_MS = 750;
export const SWITCH_LEAVE_MS = 150;
export const RECONNECT_HOLD_MS = 3000;

export type TimelineSwitchController = ReturnType<typeof createTimelineSwitchController>;

export function createTimelineSwitchController(
  buffer: TimelineBuffer,
  pagination: TimelinePagination,
  cleanupSub: (keepPage?: boolean, keepView?: boolean) => void,
  clearStreamingKey: () => void,
) {
  const {
    options,
    stage,
    landing,
    items,
    setItems,
    request,
    phase,
    history,
    setBehind,
    showThread,
    confirmOptimistic,
    beginSession,
    setSessionError,
    preserveReadingPosition,
  } = buffer;
  const { view } = options;
  const { syncOlderAvailability } = pagination;
  const { renderedThreadId, switching, ready, leaving, loadError } = phase;
  const [handoffId, setHandoffId] = createSignal<string | null>((prev) => {
    const { client, threadId, creating } = request();
    return client && (creating || threadId === prev) ? threadId : null;
  });
  const handoffPending = createMemo(() => !options.creating() && handoffId() !== null);
  let showingFallback = false;
  let switchClearTimer: ReturnType<typeof setTimeout> | undefined;
  let switchStartedAt = 0;
  let wait: ThreadWait | null = null;
  let reportedReadyThreadId: string | null = null;

  const whenStageOpens = (session: LoadSession, run: () => void) =>
    stage.whenOpen(() => {
      if (session.isCurrent()) run();
    });

  const showsRows = (threadId: string) =>
    untrack(renderedThreadId) === threadId && untrack(items).length > 0;

  const reportReady = (id: string | null) => {
    if (reportedReadyThreadId === id) return;
    reportedReadyThreadId = id;
    options.onReadyChange(id);
  };

  const beginWait = () => {
    if (!untrack(stage.hasBooted)) return;
    wait ??= { since: performance.now(), left: false };
  };

  const takeArrival = (threadId: string, landingNow = false) => {
    const showing = !landingNow && showsRows(threadId);
    const currentWait = wait;
    const arrive = !showing && arrivesWithMotion(currentWait, performance.now());
    wait = null;
    return arrive;
  };

  const cancelSwitchHold = () => {
    clearTimeout(switchClearTimer);
  };

  const revealAtBottom = (session: LoadSession, arrive: boolean) => {
    view.reveal(
      session.isCurrent,
      () => {
        phase.markReady(session.threadId);
        reportReady(session.threadId);
      },
      arrive,
    );
  };

  const adoptCache = (threadId: string, cached: CachedTimeline) => {
    touchCachedTimeline(threadId, cached);
    history.olderCursor = cached.olderCursor;
    history.hasNetworkOlder = Boolean(cached.hasOlder && cached.olderCursor);
    history.expandedOlder = cached.expandedOlder;
    history.confirmedEpoch = cached.confirmedEpoch;
    history.confirmedMaxSeq = cached.confirmedMaxSeq;
  };

  const showCached = (session: LoadSession, cached: CachedTimeline) => {
    const { threadId } = session;
    adoptCache(threadId, cached);
    const prepared = untrack(landing);
    buffer.consumedLanding = prepared;
    const landingNow = prepared?.page === cached;
    const { older, visible } = landingNow ? prepared : cachedPage(cached);
    history.bufferedOlder = older;
    history.slicedOnReopen = older.length > 0 || (cached.expandedOlder && cached.hasOlder);
    const arrive = takeArrival(threadId, landingNow);

    if (!landingNow) {
      showThread(threadId);
      syncOlderAvailability();
      setItems(visible);
      phase.markReady(threadId);
    }
    queueMicrotask(() => {
      if (!session.isCurrent()) return;
      options.preloadSenders?.(visible, threadId);
      confirmOptimistic(threadId, visible);
    });
    revealAtBottom(session, arrive);
  };

  const showFallback = (session: LoadSession): boolean => {
    const cached = readCachedTimeline(session.threadId);
    if (!cached || cached.items.length === 0) return false;
    showCached(session, cached);
    showingFallback = true;
    return true;
  };

  const showLoadError = (threadId: string, fallback = false) => {
    wait = null;

    if (!fallback) {
      if (untrack(renderedThreadId) !== threadId) setItems([]);
      showThread(threadId);
    }
    phase.markReady(threadId);
    reportReady(
      fallback || options.connState() === "connected" || showsRows(threadId) ? threadId : null,
    );
  };

  const showEmptyLoading = (threadId: string) => {
    if (buffer.current?.error != null) {
      showLoadError(threadId);
      return;
    }

    showThread(threadId);
    phase.startLoading(threadId);
    reportReady(null);
    view.stick();
    setItems([]);
  };

  const holdSwitch = (session: LoadSession, delay: number, leave: boolean) => {
    switchClearTimer = setTimeout(() => {
      if (!session.isCurrent()) return;
      if (session.landing === "arrived") {
        session.landing = "extended";
        holdSwitch(session, SWITCH_HOLD_MS, leave);
        return;
      }
      if (showFallback(session) || !leave) return;
      if (untrack(items).length === 0) {
        showEmptyLoading(session.threadId);
        return;
      }
      if (wait) wait.left = true;
      phase.startLeaving();
      switchClearTimer = setTimeout(() => {
        if (session.isCurrent()) showEmptyLoading(session.threadId);
      }, SWITCH_LEAVE_MS);
    }, delay);
  };

  const failLoad = (session: LoadSession, errText: string) => {
    cancelSwitchHold();
    setHandoffId(null);
    session.error = errText;
    whenStageOpens(session, () => {
      const fallback = !showsRows(session.threadId) && showFallback(session);
      showLoadError(session.threadId, fallback);
    });
  };

  const holdForStage = (session: LoadSession, cached: CachedTimeline, hasPending: boolean) => {
    adoptCache(session.threadId, cached);
    beginWait();
    phase.startSwitching();
    whenStageOpens(session, () => {
      if (untrack(renderedThreadId) === session.threadId) return;
      const page = readCachedTimeline(session.threadId) ?? cached;
      if (canUseCache(session.threadId, page, false, hasPending)) showCached(session, page);
      else waitForPage(session, untrack(leaving) ? "empty" : "hold");
    });
  };

  const resumeShown = (session: LoadSession, cached: CachedTimeline | undefined) => {
    const { threadId } = session;
    const visible = untrack(items);
    if (!visible.length) {
      if (session.error === null && cached?.items.length !== 0) return false;
      wait = null;
      phase.resume();
      return true;
    }
    if (!cached) return false;
    const firstKey = visible[0]?.key;
    const start = cached.items.findIndex((item) => item.key === firstKey);
    if (start < 0) return false;
    adoptCache(threadId, cached);
    history.bufferedOlder = cached.items.slice(0, start);
    wait = null;
    let committed: TimelineItem[] = [];
    preserveReadingPosition(() => {
      setItems((prev) => {
        committed = reconcileTimelineItems(prev, cached.items.slice(start));
        return committed;
      });
      syncOlderAvailability();
    });
    phase.resume();
    confirmOptimistic(threadId, committed);
    return true;
  };

  const prepareForSentTurn = (threadId: string): boolean => {
    if (buffer.current?.threadId !== threadId) return false;
    wait = null;
    if (untrack(switching) || untrack(renderedThreadId) !== threadId) {
      cancelSwitchHold();
      if (showFallback(buffer.current)) return true;

      showThread(threadId);
      phase.startLoading(threadId);
      setItems([]);
      view.stick();
    }
    return true;
  };

  const waitForPage = (session: LoadSession, mode: "hold" | "empty" | "optimistic") => {
    if (mode === "optimistic") wait = null;
    else beginWait();
    if (mode === "hold") {
      switchStartedAt = performance.now();
      phase.startSwitching();
    } else {
      whenStageOpens(session, () => showEmptyLoading(session.threadId));
    }
    holdSwitch(session, SWITCH_HOLD_MS, mode === "hold");
  };

  const canUseCache = (
    threadId: string,
    cached: CachedTimeline,
    showing: boolean,
    pending: boolean,
  ) => {
    if (!cached.items.length) return false;
    if (showing || pending) return true;
    const offline =
      untrack(options.connState) !== "connected" &&
      buffer.droppedAt !== null &&
      performance.now() - buffer.droppedAt > RECONNECT_HOLD_MS;
    if (offline) return true;
    if (cached.stale || isTurnActive(untrack(options.threadStatus))) return false;
    return !view.isWarm || view.isWarm(cachedPage(cached).visible, threadId);
  };

  const previousView = (threadId: string) => {
    const shownId = untrack(renderedThreadId);
    const prepared = untrack(landing);
    const newLanding = prepared !== null && prepared !== buffer.consumedLanding;
    const sameThread = !newLanding && (buffer.current?.threadId ?? shownId) === threadId;
    const rendered = !newLanding && shownId === threadId;
    return { shownId, sameThread, rendered };
  };

  const openThread = (threadId: string) => {
    const { shownId, sameThread, rendered } = previousView(threadId);
    const previousBuffer = history.bufferedOlder;
    const previousExpansion = history.expandedOlder;
    const cached = readCachedTimeline(threadId);
    const wasBehind =
      sameThread && buffer.current ? buffer.current.behind : (cached?.behind ?? false);
    const wasReady = untrack(ready);
    const stillShown = !sameThread && rendered;
    const returning = stillShown && wasReady;
    const previousError = untrack(loadError);
    const hasRows = untrack(items).length > 0;
    const showing = rendered && hasRows;
    const keepRows = sameThread && showing;
    const resuming = !buffer.current && rendered;
    const session = beginSession(threadId, "subscribing");
    retainThreadSession(threadId, session);
    cleanupSub(resuming || keepRows, showing);
    session.behind = wasBehind;
    if (stillShown) setBehind(wasBehind);
    setSessionError(session, stillShown ? previousError : null);
    if (sameThread && !wasReady) clearStreamingKey();
    pagination.openPage(rendered);

    const hasPending = untrack(() => Boolean(options.optimistic()?.messagesFor(threadId).length));
    const usableCache = cached && canUseCache(threadId, cached, showing, hasPending);
    showingFallback &&= keepRows;
    const bridgeInitial = Boolean(usableCache && !showingFallback);
    if (usableCache && keepRows) {
      adoptCache(threadId, cached);
      history.bufferedOlder = previousBuffer;
      history.expandedOlder ||= previousExpansion;
      syncOlderAvailability();
      phase.stopLoading();
    } else if (returning && resumeShown(session, cached)) {
      reportReady(threadId);
    } else if (usableCache) {
      if (untrack(stage.holding)) holdForStage(session, cached, hasPending);
      else showCached(session, cached);
    } else if (sameThread && untrack(switching) && !untrack(leaving)) {
      holdSwitch(session, Math.max(0, switchStartedAt + SWITCH_HOLD_MS - performance.now()), true);
    } else if (
      sameThread &&
      wasReady &&
      !untrack(switching) &&
      !(rendered && previousError !== null && !hasRows)
    ) {
      phase.stopLoading();
    } else {
      const holdsShown = untrack(
        () =>
          !sameThread &&
          !leaving() &&
          ((shownId !== null && hasRows) || returning || stage.holding()),
      );
      waitForPage(session, hasPending ? "optimistic" : holdsShown ? "hold" : "empty");
    }

    return { session, bridgeInitial };
  };

  const prepareSnapshot = (session: LoadSession, wasInitial: boolean) => {
    const { threadId } = session;
    const arrive = takeArrival(threadId);
    const wasReadyNow = untrack(ready);
    const swapsStage = untrack(stage.holding);
    const changesThread = untrack(renderedThreadId) !== threadId;
    const needsReveal =
      changesThread ||
      (wasInitial &&
        (!wasReadyNow ||
          reportedReadyThreadId !== threadId ||
          (untrack(items).length === 0 && session.error !== null)));
    showingFallback = false;
    return { arrive, wasReadyNow, swapsStage, changesThread, needsReveal };
  };
  return {
    openThread,
    prepareForSentTurn,
    prepareSnapshot,
    handoffPending,
    showCached,
    reportReady,
    showsRows,
    cancelSwitchHold,
    revealAtBottom,
    failLoad,
    clearWait: () => {
      wait = null;
    },
    finishHandoff: () => setHandoffId(null),
  };
}
