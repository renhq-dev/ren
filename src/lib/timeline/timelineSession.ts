import { batch, createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { errorText } from "../errorText";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import { OPEN_STAGE_GATE, type StageGate } from "./stageSwitch";
import { arrivesWithMotion, threadArrivalStartOpacity, type ThreadWait } from "./threadArrival";
import {
  isToolRunning,
  shouldRefetchOnEvent,
  toTimelineItem,
  type TimelineCursor,
  type TimelineItem,
  type TimelineOptimisticStore,
} from "./timeline";
import {
  cacheTimeline,
  readCachedTimeline,
  releaseThreadSession,
  retainThreadSession,
  setCachedBehind,
  stampCachedTimeline,
  touchCachedTimeline,
  type CachedTimeline,
} from "./timelineCache";
import { confirmTimelineOptimistic } from "./timelineEffects";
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
  pruneRetiredTimelineItems,
  reconcileTimelineItems,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import { findLocationItem, type SearchLocation } from "./timelineSearch";
import {
  applyLiveBatch,
  computeTimelineFloor,
  dropRetired,
  peelBufferedOlder,
  phaseIsLeaving,
  phaseIsLoading,
  phaseIsReady,
  phaseIsSwitching,
  phaseLoadError,
  phaseRenderedThreadId,
  reduceTimelinePhase,
  settledStreamingKey,
  type EarlyTail,
  type LoadRunState,
  type LoadSession,
  type OlderPageState,
  type PendingLiveEntry,
  type TimelinePhase,
  type TimelinePhaseEvent,
  type TimelineSessionView,
} from "./timelineState";
import type { TimelineTurnFloor } from "./turns";

export type { OlderPageState, TimelinePhase, TimelineSessionView } from "./timelineState";

interface TimelineSessionOptions {
  client: () => RenDaemonClient | null;
  clientEpoch: () => number | undefined;
  threadId: () => string | null;
  creating: () => boolean;
  connState: () => DaemonConnState | undefined;
  threadStatus: () => RenAgent["status"] | null | undefined;
  refresh: () => { threadId: string } | null;
  optimistic: () => TimelineOptimisticStore | undefined;
  onTurnStatusChange: (status: RenAgent["status"]) => void;
  onReadyChange: (threadId: string | null) => void;
  onLiveMessages: () => void;
  stage?: StageGate | undefined;
  view: TimelineSessionView;
}

export type TimelineSession = ReturnType<typeof createTimelineSession>;

export const SWITCH_HOLD_MS = 750;
export const SWITCH_LEAVE_MS = 150;
export const RECONNECT_HOLD_MS = 3000;
const SEARCH_MAX_LOADS = 12;

export function createTimelineSession(options: TimelineSessionOptions) {
  const { view } = options;
  const stage = options.stage ?? OPEN_STAGE_GATE;
  const [items, setItems] = createSignal<TimelineItem[]>([]);
  const [phase, setPhase] = createSignal<TimelinePhase>({ kind: "idle" });
  const [olderPage, setOlderPage] = createSignal<OlderPageState>({ kind: "exhausted" });
  const [streamBusy, setStreamBusy] = createSignal(false);
  const [handoffPending, setHandoffPending] = createSignal(false);
  const [hydratingSnapshot, setHydratingSnapshot] = createSignal(false);
  const [streamingItemKey, setStreamingItemKey] = createSignal<string | null>(null);
  const [liveTurnStartMs, setLiveTurnStartMs] = createSignal<number | null>(null);
  const [turnFloor, setTurnFloor] = createSignal<TimelineTurnFloor | null>(null);
  const [turnCompletions, setTurnCompletions] = createSignal(0);
  const [historyVersion, setHistoryVersion] = createSignal("");
  const [clockResets, setClockResets] = createSignal(0);
  const [behind, setBehind] = createSignal(false);

  const dispatchPhase = (event: TimelinePhaseEvent) =>
    setPhase((prev) => reduceTimelinePhase(prev, event));

  const renderedThreadId = createMemo(() => phaseRenderedThreadId(phase()));
  const loading = createMemo(() => phaseIsLoading(phase()));
  const switching = createMemo(() => phaseIsSwitching(phase()));
  const leaving = createMemo(() => phaseIsLeaving(phase()));
  const ready = createMemo(() => phaseIsReady(phase()));
  const loadError = createMemo(() => phaseLoadError(phase()));
  const hasOlder = createMemo(() => olderPage().kind !== "exhausted");
  const loadingOlder = createMemo(() => olderPage().kind === "loading");
  const olderError = createMemo(() => {
    const currentPage = olderPage();
    return currentPage.kind === "error" ? currentPage.message : null;
  });

  let current: LoadSession | null = null;
  let pendingLive: PendingLiveEntry[] = [];
  let newTurnBoundary = false;
  let bufferedOlder: TimelineItem[] = [];
  let olderCursor: TimelineCursor | null = null;
  let hasNetworkOlder = false;
  let expandedOlder = false;
  let slicedOnReopen = false;
  let pagedOlder = false;
  let showingFallback = false;
  let connDrops = 0;
  let pendingRetirements: LoadRunState["pendingRetirements"] = [];
  let confirmedEpoch = "";
  let confirmedMaxSeq = -1;
  let activeRefetch: ((missedEvents?: boolean) => Promise<void>) | null = null;
  let unsub: (() => void) | null = null;

  let liveFrame = 0;
  let droppedAt = untrack(options.connState) === "connected" ? null : performance.now();
  let detachSession: (() => void) | null = null;
  let switchClearTimer: ReturnType<typeof setTimeout> | undefined;
  let switchStartedAt = 0;
  let wait: ThreadWait | null = null;
  let reportedReadyThreadId: string | null = null;
  let olderTask: Promise<void> | null = null;

  const hasAnyOlder = () => bufferedOlder.length > 0 || hasNetworkOlder;

  const fullCachedItems = (visible: TimelineItem[]) =>
    bufferedOlder.length > 0 ? [...bufferedOlder, ...visible] : visible;

  const resetOlderPage = () =>
    setOlderPage((prev) => (prev.kind === "exhausted" ? prev : { kind: "exhausted" }));

  const syncOlderAvailability = () => {
    const available = hasAnyOlder();
    setOlderPage((prev) =>
      !available ? { kind: "exhausted" } : prev.kind === "exhausted" ? { kind: "idle" } : prev,
    );
  };

  const finishOlderLoad = () => {
    const available = hasAnyOlder();
    setOlderPage((prev) =>
      prev.kind !== "loading" ? prev : available ? { kind: "idle" } : { kind: "exhausted" },
    );
  };

  const clearOlderError = () => {
    const available = hasAnyOlder();
    setOlderPage((prev) =>
      prev.kind !== "error" ? prev : available ? { kind: "idle" } : { kind: "exhausted" },
    );
  };

  const confirmOptimistic = (threadId: string, next: readonly TimelineItem[]) => {
    if (untrack(switching) || current?.threadId !== threadId) return;
    confirmTimelineOptimistic(options.optimistic(), threadId, next);
  };

  const showThread = (threadId: string | null) => {
    if (untrack(renderedThreadId) !== threadId) {
      resetOlderPage();
    }
    setBehind(current?.behind ?? false);
    dispatchPhase({
      type: "show-thread",
      threadId,
      error: current?.error ?? null,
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
    untrack(renderedThreadId) === threadId && untrack(items).length > 0;

  const reportReady = (id: string | null) => {
    if (reportedReadyThreadId === id) return;
    reportedReadyThreadId = id;
    options.onReadyChange(id);
  };

  const beginWait = () => {
    wait ??= { since: performance.now(), left: false };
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
        dispatchPhase({ type: "mark-ready", threadId: session.threadId });
        reportReady(session.threadId);
      },
      arrival.arrive,
      arrival.fromOpacity,
    );
  };

  const adoptCache = (threadId: string, cached: CachedTimeline) => {
    touchCachedTimeline(threadId, cached);
    olderCursor = cached.olderCursor;
    hasNetworkOlder = Boolean(cached.hasOlder && cached.olderCursor);
    expandedOlder = cached.expandedOlder;
    confirmedEpoch = cached.confirmedEpoch;
    confirmedMaxSeq = cached.confirmedMaxSeq;
  };

  const showCached = (session: LoadSession, cached: CachedTimeline) => {
    const { threadId } = session;
    adoptCache(threadId, cached);
    const keepSinglePage =
      !cached.hasOlder && !cached.expandedOlder && cached.items.length <= TIMELINE_BATCH_LIMIT;
    const { older, visible } = keepSinglePage
      ? { older: [], visible: cached.items }
      : sliceCachedTimelineTail(cached.items);
    bufferedOlder = older;
    slicedOnReopen = older.length > 0;
    const arrive = takeArrival(threadId);
    batch(() => {
      showThread(threadId);
      syncOlderAvailability();
      view.stick();
      setItems(visible);
      dispatchPhase({ type: "mark-ready", threadId });
      dispatchPhase({ type: "stop-loading" });
      confirmOptimistic(threadId, visible);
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
    showingFallback = true;
    return true;
  };

  const showLoadError = (threadId: string) => {
    wait = null;
    batch(() => {
      if (untrack(renderedThreadId) !== threadId) setItems([]);
      showThread(threadId);
      const err = current?.error;
      if (err != null) {
        dispatchPhase({ type: "show-error", threadId, error: err });
      } else {
        dispatchPhase({ type: "mark-ready", threadId });
      }
      reportReady(options.connState() === "connected" || showsRows(threadId) ? threadId : null);
    });
  };

  const showEmptyLoading = (threadId: string) => {
    if (current?.error != null) {
      showLoadError(threadId);
      return;
    }
    batch(() => {
      showThread(threadId);
      dispatchPhase({ type: "start-loading", threadId });
      reportReady(null);
      view.stick();
      setItems([]);
    });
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
      dispatchPhase({ type: "start-leaving" });
      switchClearTimer = setTimeout(() => {
        if (session.isCurrent()) showEmptyLoading(session.threadId);
      }, SWITCH_LEAVE_MS);
    }, delay);
  };

  const failLoad = (session: LoadSession, errText: string) => {
    cancelSwitchHold();
    setHandoffPending(false);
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
    dispatchPhase({ type: "start-switching" });
    whenStageOpens(session, () => {
      if (untrack(renderedThreadId) === session.threadId) return;
      showCached(session, readCachedTimeline(session.threadId) ?? cached);
    });
  };

  const resumeShown = (threadId: string, cached: CachedTimeline): boolean => {
    const firstKey = untrack(items)[0]?.key;
    const start = cached.items.findIndex((item) => item.key === firstKey);
    if (start < 0) return false;
    adoptCache(threadId, cached);
    bufferedOlder = cached.items.slice(0, start);
    wait = null;
    batch(() => {
      let committed: TimelineItem[] = [];
      setItems((prev) => {
        committed = reconcileTimelineItems(prev, cached.items.slice(start));
        return committed;
      });
      syncOlderAvailability();
      dispatchPhase({ type: "cancel-switching" });
      dispatchPhase({ type: "stop-loading" });
      confirmOptimistic(threadId, committed);
    });
    return true;
  };

  const beginSession = (threadId: string, creating = false): LoadSession => {
    const next: LoadSession = {
      threadId,
      isCurrent: () => current === next,
      creating,
      subscribed: false,
      landing: "waiting",
      live: false,
      error: null,
      behind: false,
    };
    current = next;
    return next;
  };

  const setSessionError = (session: LoadSession, error: string | null) => {
    session.error = error;
    if (untrack(renderedThreadId) === session.threadId) {
      dispatchPhase({ type: "set-error", error });
    }
  };

  const setSessionBehind = (session: LoadSession, isBehind: boolean) => {
    session.behind = isBehind;
    setCachedBehind(session.threadId, isBehind);
    if (untrack(renderedThreadId) === session.threadId) setBehind(isBehind);
  };

  const cancelLiveFlush = () => {
    view.cancelFrame(liveFrame);
    liveFrame = 0;
  };

  const dropSubscription = () => {
    unsub?.();
    unsub = null;
  };

  const clearStartingIfSettled = (threadId: string) => {
    const optimistic = options.optimistic();
    if (!optimistic?.messagesFor(threadId).some((m) => m.state === "sending")) {
      optimistic?.clearStarting(threadId);
    }
  };

  const commitItems = (session: LoadSession, updater: (prev: TimelineItem[]) => TimelineItem[]) => {
    if (!session.isCurrent()) return;
    const { threadId } = session;
    batch(() => {
      const sameRendered = untrack(renderedThreadId) === threadId;
      showThread(threadId);
      let committed: TimelineItem[] = [];
      setItems((prev) => {
        const next = updater(sameRendered ? prev : []);
        committed = next;
        cacheTimeline(
          threadId,
          fullCachedItems(next),
          olderCursor,
          hasNetworkOlder,
          expandedOlder,
          confirmedEpoch,
          confirmedMaxSeq,
          session.live,
        );
        return next;
      });
      confirmOptimistic(threadId, committed);
    });
  };

  const flushPendingLive = (session: LoadSession) => {
    cancelSwitchHold();
    cancelLiveFlush();
    if (pendingLive.length === 0 || !session.isCurrent()) {
      pendingLive = [];
      return;
    }
    const batchEntries = pendingLive;
    pendingLive = [];
    let nextStreamingKey: string | null | undefined;
    const landed =
      untrack(ready) && !untrack(switching) && untrack(renderedThreadId) === session.threadId
        ? view.landLive?.(
            session.threadId,
            batchEntries.map(({ item }) => item),
          )
        : undefined;
    batch(() => {
      commitItems(session, (prev) => {
        const applied = applyLiveBatch(prev, batchEntries);
        nextStreamingKey = applied.streamingKey;
        const next = applied.items;
        const deduped = stripReplacedTimelineKeys(bufferedOlder, next);
        if (deduped !== bufferedOlder) {
          bufferedOlder = deduped;
          syncOlderAvailability();
        }
        return next;
      });
      if (nextStreamingKey !== undefined) setStreamingItemKey(nextStreamingKey);
    });
    if (batchEntries.some(({ item }) => item.type.endsWith("_message"))) options.onLiveMessages();
    (landed ?? view.follow)();
  };

  const enqueueLiveEntry = (session: LoadSession, entry: PendingLiveEntry) => {
    pendingLive.push(entry);
    if (!liveFrame) {
      liveFrame = view.requestFrame(() => flushPendingLive(session));
    }
  };

  const commitPendingLive = () => {
    if (current && pendingLive.length > 0) flushPendingLive(current);
  };

  const cleanupSub = () => {
    view.reset();
    cancelSwitchHold();
    cancelLiveFlush();
    pendingLive = [];
    newTurnBoundary = false;
    bufferedOlder = [];
    olderCursor = null;
    hasNetworkOlder = false;
    expandedOlder = false;
    slicedOnReopen = false;
    pagedOlder = false;
    pendingRetirements = [];
    confirmedEpoch = "";
    confirmedMaxSeq = -1;
    activeRefetch = null;
    detachSession?.();
    detachSession = null;
    dropSubscription();
  };

  const fetchOlder = async (untilSeq?: number, isWanted: () => boolean = () => true) => {
    const session = current;
    if (!session || olderPage().kind === "loading") return;
    if (bufferedOlder.length === 0 && (!options.client() || !olderCursor)) return;
    const { threadId } = session;
    setOlderPage({ kind: "loading" });
    pagedOlder = true;
    try {
      if (bufferedOlder.length > 0) {
        const beforeBuffer = bufferedOlder;
        const { remaining, chunk, reachedUntil } = peelBufferedOlder(beforeBuffer, untilSeq);
        try {
          await view.measure(chunk, threadId);
        } catch (err) {
          if (isWanted() && session.isCurrent() && bufferedOlder === beforeBuffer) {
            setOlderPage({ kind: "error", message: errorText(err) });
          }
          return;
        }
        if (!isWanted() || !session.isCurrent() || bufferedOlder !== beforeBuffer) {
          return;
        }
        view.holdOffset(() =>
          batch(() => {
            bufferedOlder = remaining;
            expandedOlder = true;
            syncOlderAvailability();
            commitItems(session, (prev) => {
              const safeChunk = stripReplacedTimelineKeys(chunk, prev);
              return reconcileTimelineItems(prev, [...safeChunk, ...prev]);
            });
          }),
        );
        if (reachedUntil) return;
      }

      const client = options.client();
      const cursor = olderCursor;
      if (!client || !cursor || !isWanted() || !session.isCurrent()) return;
      const handle = client.agents.ref(threadId);
      try {
        const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
          direction: "before",
          cursor,
          untilSeq,
          shouldContinue: () =>
            isWanted() && session.isCurrent() && sameTimelineCursor(olderCursor, cursor),
        });
        if (
          page.aborted ||
          !isWanted() ||
          !session.isCurrent() ||
          !sameTimelineCursor(olderCursor, cursor)
        ) {
          return;
        }
        const peeled = page.items.length > 0 ? peelBufferedOlder(page.items, untilSeq) : null;
        if (peeled) {
          await view.measure(peeled.chunk, threadId);
          if (!isWanted() || !session.isCurrent() || !sameTimelineCursor(olderCursor, cursor)) {
            return;
          }
        }
        if ((page.staleCursor || page.reset) && page.items.length === 0) {
          void activeRefetch?.();
          return;
        }
        olderCursor = page.startCursor;
        hasNetworkOlder = Boolean(page.hasOlder && olderCursor);
        if (peeled) {
          view.holdOffset(() =>
            batch(() => {
              expandedOlder = true;
              commitItems(session, (prev) => {
                const safeChunk = stripReplacedTimelineKeys(
                  pruneRetiredTimelineItems(peeled.chunk, pendingRetirements),
                  prev,
                );
                const next = reconcileTimelineItems(prev, [...safeChunk, ...prev]);
                bufferedOlder = stripReplacedTimelineKeys(
                  pruneRetiredTimelineItems(peeled.remaining, pendingRetirements),
                  next,
                );
                syncOlderAvailability();
                return next;
              });
            }),
          );
        } else {
          syncOlderAvailability();
          cacheTimeline(
            threadId,
            fullCachedItems(untrack(items)),
            olderCursor,
            hasNetworkOlder,
            expandedOlder,
            confirmedEpoch,
            confirmedMaxSeq,
            session.live,
          );
        }
      } catch (err) {
        if (isWanted() && session.isCurrent() && sameTimelineCursor(olderCursor, cursor)) {
          setOlderPage({ kind: "error", message: errorText(err) });
        }
      }
    } finally {
      if (session.isCurrent()) {
        finishOlderLoad();
      }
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
    commitPendingLive();
    const isLoaded = () => findLocationItem(items(), epoch, location) !== undefined;
    if (isLoaded()) return true;
    return (async () => {
      for (let i = 0; i < SEARCH_MAX_LOADS; i++) {
        await olderTask;
        if (!isCurrent()) return false;
        if (isLoaded()) return true;
        const prevBuffered = bufferedOlder;
        const cursor = olderCursor;
        const inBuffered = findLocationItem(prevBuffered, epoch, location) !== undefined;
        const canNetworkReach = cursor?.epoch === epoch && cursor.seq >= location.seq;
        if (!inBuffered && !canNetworkReach) return false;
        await loadOlder(location.seq, isCurrent);
        if (!isCurrent()) return false;
        if (isLoaded()) return true;
        if (
          untrack(olderPage).kind === "error" ||
          (bufferedOlder === prevBuffered && sameTimelineCursor(olderCursor, cursor))
        ) {
          return false;
        }
      }
      return isLoaded();
    })();
  };

  const prepareForSentTurn = (threadId: string): boolean => {
    if (current?.threadId !== threadId) return false;
    wait = null;
    if (untrack(switching) || untrack(renderedThreadId) !== threadId) {
      cancelSwitchHold();
      if (showFallback(current)) return true;
      batch(() => {
        showThread(threadId);
        dispatchPhase({ type: "start-loading", threadId });
        setItems([]);
        view.stick();
      });
    }
    return true;
  };

  const load = async (client: RenDaemonClient, threadId: string) => {
    const sameThread = current?.threadId === threadId;
    const skippedPrevious = !sameThread && current?.subscribed === false;
    const preservedBufferedOlder =
      sameThread && untrack(renderedThreadId) === threadId ? bufferedOlder : [];
    const preservedExpandedOlder =
      sameThread && untrack(renderedThreadId) === threadId ? expandedOlder : false;
    const wasBehind =
      sameThread && current ? current.behind : (readCachedTimeline(threadId)?.behind ?? false);
    const wasReady = untrack(ready);
    const stillShown = !sameThread && untrack(renderedThreadId) === threadId;
    const returning = stillShown && wasReady;
    const retryingEmpty =
      sameThread &&
      current?.error != null &&
      untrack(renderedThreadId) === threadId &&
      untrack(items).length === 0;
    const session = beginSession(threadId);
    retainThreadSession(threadId, session);
    cleanupSub();
    session.behind = wasBehind;
    if (stillShown) setBehind(wasBehind);
    setSessionError(session, stillShown ? untrack(loadError) : null);
    if (!sameThread || !wasReady) setStreamingItemKey(null);
    olderTask = null;
    if (threadId === untrack(renderedThreadId)) {
      finishOlderLoad();
    }
    clearOlderError();

    const cached = readCachedTimeline(threadId);
    const showing = showsRows(threadId);
    const hasPending = untrack(
      () => (options.optimistic()?.messagesFor(threadId) ?? []).length > 0,
    );
    const offline =
      untrack(options.connState) !== "connected" &&
      droppedAt !== null &&
      performance.now() - droppedAt > RECONNECT_HOLD_MS;
    const usableCache =
      cached !== undefined &&
      cached.items.length > 0 &&
      (showing ||
        hasPending ||
        offline ||
        !(cached.stale || isTurnActive(untrack(options.threadStatus))));
    const reloadingFallback = sameThread && showing && showingFallback;
    showingFallback = reloadingFallback;
    const bridgeInitial = usableCache && !reloadingFallback;
    if (usableCache && sameThread && showing) {
      adoptCache(threadId, cached);
      bufferedOlder = preservedBufferedOlder;
      expandedOlder = cached.expandedOlder || preservedExpandedOlder;
      syncOlderAvailability();
      dispatchPhase({ type: "stop-loading" });
    } else if (usableCache && returning && resumeShown(threadId, cached)) {
      reportReady(threadId);
    } else if (
      returning &&
      untrack(items).length === 0 &&
      (session.error !== null || cached?.items.length === 0)
    ) {
      wait = null;
      dispatchPhase({ type: "cancel-switching" });
      dispatchPhase({ type: "stop-loading" });
      reportReady(threadId);
    } else if (usableCache) {
      if (untrack(stage.holding)) holdForStage(session, cached);
      else showCached(session, cached);
    } else if (sameThread && untrack(switching) && !untrack(leaving)) {
      holdSwitch(session, Math.max(0, switchStartedAt + SWITCH_HOLD_MS - performance.now()), true);
    } else if (sameThread && wasReady && !untrack(switching) && !retryingEmpty) {
      dispatchPhase({ type: "stop-loading" });
    } else {
      const holdsShown =
        !sameThread &&
        !hasPending &&
        untrack(
          () =>
            !leaving() &&
            ((renderedThreadId() !== null && items().length > 0) || returning || stage.holding()),
        );
      if (hasPending) wait = null;
      else beginWait();
      if (holdsShown) {
        switchStartedAt = performance.now();
        dispatchPhase({ type: "start-switching" });
        holdSwitch(session, SWITCH_HOLD_MS, true);
      } else {
        whenStageOpens(session, () => showEmptyLoading(threadId));
        holdSwitch(session, SWITCH_HOLD_MS, false);
      }
    }

    const handle = client.agents.ref(threadId);
    const run: LoadRunState = {
      refetchSeq: 0,
      pendingRefetch: 0,
      activeRefetches: 0,
      turnEpoch: 0,
      initialDone: false,
      retriedInitial: false,
      earlyTail: null,
      pendingRetirements: [],
      earlyEvents: [],
      recentLive: [],
    };

    pendingRetirements = run.pendingRetirements;
    detachSession = () => releaseThreadSession(threadId, session);

    const currentTimelineFloor = () =>
      computeTimelineFloor(
        confirmedEpoch,
        confirmedMaxSeq,
        untrack(items),
        pendingLive,
        run.earlyEvents,
      );

    const fetchTail = async (
      myRefetch: number,
      startTurnEpoch: number,
      firstPage = handle.timeline.refetch(FIRST_TAIL_REQUEST),
    ) => {
      const startDrops = connDrops;
      void firstPage
        .then(() => {
          if (session.landing === "waiting") session.landing = "arrived";
        })
        .catch(() => {});
      const canBridge =
        (run.initialDone || bridgeInitial) && Boolean(confirmedEpoch) && confirmedMaxSeq >= 0;
      const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
        direction: "tail",
        firstPage,
        bridgeEpoch: canBridge ? confirmedEpoch : undefined,
        bridgeToSeq: canBridge ? confirmedMaxSeq : undefined,
        shouldContinue: () => session.isCurrent() && myRefetch === run.refetchSeq,
      });
      const coldOverPage =
        !canBridge && (page.hasOlder || page.items.length > TIMELINE_BATCH_LIMIT);
      const narrowed =
        !run.initialDone && coldOverPage && !pagedOlder
          ? sliceCachedTimelineTail(page.items)
          : null;
      await view.measure(narrowed ? narrowed.visible : page.items, session.threadId);
      if (
        narrowed &&
        narrowed.older.length > 0 &&
        (pagedOlder || (!view.isStuck() && showsRows(threadId)))
      ) {
        await view.measure(narrowed.older, session.threadId);
      }
      const stageOpening = stageOpened();
      if (stageOpening) await stageOpening;
      if (page.aborted || !session.isCurrent() || myRefetch !== run.refetchSeq) return;

      const pendingStatus =
        page.agent && run.turnEpoch === startTurnEpoch ? page.agent.status : null;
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
        confirmedEpoch !== "" &&
        confirmedEpoch === epoch &&
        confirmedMaxSeq >= 0 &&
        pageMinSeq <= confirmedMaxSeq + 1 &&
        untrack(renderedThreadId) === threadId &&
        untrack(items).length > 0;
      const isReset =
        !(canBridge || continuesShown) || page.reset || page.gapReset || !page.hasOlder;

      const buffered = !run.initialDone ? run.earlyEvents.splice(0, run.earlyEvents.length) : [];
      const queued = pendingLive.splice(0, pendingLive.length);
      cancelSwitchHold();
      cancelLiveFlush();
      const candidates = Array.from(new Set([...buffered, ...run.recentLive, ...queued]));
      const uncovered = candidates.filter((e) => e.epoch === epoch && e.seq > snapMaxSeq);

      const arrive = takeArrival(threadId);
      const wasSwappedFromOther = untrack(renderedThreadId) !== threadId;
      const wasInitial = !run.initialDone;
      const wasReadyNow = untrack(ready);
      const swapsStage = untrack(stage.holding);
      const needsReveal =
        wasSwappedFromOther ||
        (wasInitial &&
          (!wasReadyNow ||
            reportedReadyThreadId !== threadId ||
            (untrack(items).length === 0 && session.error !== null)));
      const liveDuring = Array.from(new Set([...run.recentLive, ...queued]), ({ item }) => item);
      const landed =
        liveDuring.length > 0 && wasReadyNow && !wasInitial && !needsReveal && !untrack(switching)
          ? view.landLive?.(threadId, liveDuring, true)
          : undefined;
      confirmedEpoch = epoch;
      confirmedMaxSeq = snapMaxSeq;
      run.initialDone = true;
      showingFallback = false;
      setHydratingSnapshot(true);
      let settledKey: string | null | undefined;
      const commitTail = () => {
        session.live =
          Boolean(unsub) && startDrops === connDrops && untrack(options.connState) === "connected";
        batch(() => {
          if (pendingStatus !== null) {
            if (!isTurnActive(pendingStatus)) {
              setStreamBusy(false);
              clearStartingIfSettled(threadId);
            }
            options.onTurnStatusChange(pendingStatus);
          }
          if (needsReveal) {
            view.stick();
          }
          if (swapsStage) dispatchPhase({ type: "mark-ready", threadId });
          commitItems(session, (prev) => {
            if (isReset) {
              bufferedOlder = [];
            } else {
              bufferedOlder = filterTimelineOlderPrefix(
                bufferedOlder,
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
            const live = uncovered.length > 0 ? applyLiveBatch(base, uncovered) : undefined;
            const applied = live ? live.items : base;
            if (isReset || (bufferedOlder.length === 0 && base.length === page.items.length)) {
              if (!sameTimelineCursor(olderCursor, page.startCursor)) {
                clearOlderError();
              }
              olderCursor = page.startCursor;
              hasNetworkOlder = Boolean(page.hasOlder && olderCursor);
            }
            if (isReset) {
              expandedOlder = applied.length > TIMELINE_BATCH_LIMIT;
            }
            if (uncovered.length > 0) {
              bufferedOlder = stripReplacedTimelineKeys(bufferedOlder, applied);
            }
            let visible = applied;
            if (wasInitial && !pagedOlder && (slicedOnReopen || coldOverPage)) {
              slicedOnReopen = false;
              if (!page.reset && !page.gapReset && view.isStuck()) {
                const sliced = sliceCachedTimelineTail(applied);
                if (sliced.older.length > 0) {
                  const priorOlder =
                    bufferedOlder.length > 0
                      ? stripReplacedTimelineKeys(bufferedOlder, [
                          ...sliced.older,
                          ...sliced.visible,
                        ])
                      : [];
                  bufferedOlder =
                    priorOlder.length > 0 ? [...priorOlder, ...sliced.older] : sliced.older;
                  visible = sliced.visible;
                }
              }
            }
            settledKey = settledStreamingKey(
              visible,
              live?.streamingKey !== undefined ? live.streamingKey : untrack(streamingItemKey),
            );
            syncOlderAvailability();
            return visible;
          });
          stampCachedTimeline(threadId, page.agent?.updatedAt);
          if (pendingStatus !== null && !isTurnActive(pendingStatus) && !untrack(streamBusy)) {
            setTurnFloor(currentTimelineFloor());
          }
          if (settledKey !== undefined) setStreamingItemKey(settledKey);
          dispatchPhase({ type: "stop-loading" });
          setHandoffPending(false);
          setSessionBehind(session, session.behind && !unsub);
          if (unsub) setSessionError(session, null);
          setHistoryVersion(`${threadId}:${epoch}:${snapMaxSeq}`);
        });
      };
      if (!needsReveal && !view.isStuck() && view.holdReadingAnchor) {
        view.holdReadingAnchor(commitTail);
      } else {
        commitTail();
      }
      setHydratingSnapshot(false);

      if (needsReveal) {
        view.grace(450);
        if (wasReadyNow || swapsStage) {
          view.beforeWrite?.();
          view.write();
        }
        revealAtBottom(session, arrive);
      } else if (wasInitial) {
        if (view.isStuck()) {
          view.grace(450);
          view.sync();
        }
      } else {
        (landed ?? view.follow)();
      }
    };

    const refetch = async (early: EarlyTail | null = null) => {
      const myRefetch = ++run.refetchSeq;
      run.pendingRefetch = myRefetch;
      const startTurnEpoch = early?.turnEpoch ?? run.turnEpoch;
      run.activeRefetches++;
      try {
        await fetchTail(myRefetch, startTurnEpoch, early?.page);
      } catch (err) {
        if (!session.isCurrent() || myRefetch !== run.refetchSeq) return;
        if (run.initialDone && !session.behind) return;
        const errText = unsub ? errorText(err) : (session.error ?? errorText(err));
        setSessionBehind(session, true);
        failLoad(session, errText);
      } finally {
        run.activeRefetches = Math.max(0, run.activeRefetches - 1);
        if (run.pendingRefetch === myRefetch) run.pendingRefetch = 0;
        if (run.activeRefetches === 0) {
          run.recentLive.length = 0;
        }
      }
    };

    const requestEarlyTail = async () => {
      if (skippedPrevious) return;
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

    activeRefetch = async (missedEvents) => {
      if (missedEvents) setSessionBehind(session, true);
      if (!session.subscribed) {
        await requestEarlyTail();
        return;
      }
      await refetch();
    };

    try {
      const sub = handle.timeline.subscribe((ev) => {
        if (!session.isCurrent()) return;
        const inner = ev.event;

        if (inner.type === "error") {
          session.live = false;
          dropSubscription();
          batch(() => {
            setSessionError(session, inner.error);
            setSessionBehind(session, true);
          });
          return;
        }

        if (inner.type === "turn_started") {
          run.turnEpoch++;
          newTurnBoundary = true;
          setTurnFloor(currentTimelineFloor());
          setStreamingItemKey(null);
          setLiveTurnStartMs(Date.now());
          setStreamBusy(true);
          options.optimistic()?.clearStarting(threadId);
          options.onTurnStatusChange("running");
        } else if (
          inner.type === "turn_completed" ||
          inner.type === "turn_failed" ||
          inner.type === "turn_canceled"
        ) {
          run.turnEpoch++;
          if (pendingLive.length > 0) flushPendingLive(session);
          const nextPending = inner.type !== "turn_failed" && Boolean(inner.nextTurnPending);
          const settleTurn = () => {
            batch(() => {
              setTurnFloor(currentTimelineFloor());
              setStreamingItemKey(null);
              setTurnCompletions((n) => n + 1);
              if (!nextPending) {
                setLiveTurnStartMs(null);
                setStreamBusy(false);
              } else {
                setLiveTurnStartMs(Date.now());
              }
            });
            if (!nextPending) {
              clearStartingIfSettled(threadId);
              options.onTurnStatusChange(inner.type === "turn_failed" ? "error" : "idle");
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
            confirmedEpoch = "";
            confirmedMaxSeq = -1;
            setTurnFloor(null);
            bufferedOlder = [];
            expandedOlder = false;
            syncOlderAvailability();
            run.pendingRetirements.length = 0;
            pendingLive = [];
            run.earlyEvents.length = 0;
            run.recentLive.length = 0;
          } else if (inner.type === "rewind") {
            const { seq, retireFromSeq: retireFrom } = inner;
            const retirement = { seq, retireFromSeq: retireFrom };
            run.pendingRetirements.push(retirement);
            bufferedOlder = pruneRetiredTimelineItems(bufferedOlder, [retirement]);
            syncOlderAvailability();
            if (confirmedMaxSeq >= retireFrom) {
              confirmedMaxSeq = retireFrom > 0 ? retireFrom - 1 : -1;
            }
            setTurnFloor((prev) =>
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
            pendingLive = pendingLive.filter((p) => p.seq < retireFrom);
            dropRetired(run.earlyEvents, retireFrom);
            dropRetired(run.recentLive, retireFrom);
            if (untrack(renderedThreadId) === threadId) {
              batch(() => {
                const kept = pruneRetiredTimelineItems(untrack(items), [retirement]);
                setItems(kept);
                setStreamingItemKey((key) => settledStreamingKey(kept, key));
              });
            }
          }
          void activeRefetch?.(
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
          void refetch();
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
            setStreamBusy(true);
          }

          const allowAppend = !newTurnBoundary;
          if (
            nextItem.type === "assistant_message" ||
            nextItem.type === "reasoning" ||
            nextItem.type === "user_message"
          ) {
            newTurnBoundary = false;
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
            enqueueLiveEntry(session, entry);
          }
        }
      });

      unsub = sub;
      await requestEarlyTail();
      if (!session.isCurrent()) return;
      try {
        await sub.ready;
      } catch (err) {
        if (!session.isCurrent()) return;
        dropSubscription();
        throw err;
      }
      if (!session.isCurrent()) return;

      session.subscribed = true;
      await refetch(run.earlyTail);
    } catch (err) {
      if (!session.isCurrent()) return;
      setSessionBehind(session, true);
      failLoad(session, errorText(err));
    } finally {
      if (session.isCurrent() && run.activeRefetches === 0) {
        dispatchPhase({ type: "stop-loading" });
      }
    }
  };

  const reload = () => {
    const client = options.client();
    const threadId = options.threadId();
    if (client && threadId) void load(client, threadId);
  };

  const resync = (showFailure = false) => {
    if (current?.error || !unsub) reload();
    else void activeRefetch?.(showFailure);
  };

  const reloadIfUnsubscribed = (threadId: string) => {
    if (!unsub && threadId === options.threadId()) reload();
  };

  const dispose = () => {
    current = null;
    setHandoffPending(false);
    cleanupSub();
  };

  createEffect(() => {
    if (switching()) return;
    const id = renderedThreadId();
    if (!id || id !== current?.threadId) return;
    const optimistic = options.optimistic();
    if (!optimistic) return;
    const pending = optimistic.messagesFor(id);
    const masked = optimistic.sendingNowMaskFor?.(id);
    if (pending.length === 0 && (!masked || masked.size === 0)) return;
    const serverItems = untrack(items);
    if (serverItems.length === 0) return;
    confirmTimelineOptimistic(optimistic, id, serverItems);
  });

  createEffect(() => {
    const s = options.threadStatus();
    const id = options.threadId();
    if (options.creating()) return;
    if (isTurnActive(s)) {
      if (id) options.optimistic()?.clearStarting(id);
    } else if (s) {
      const settle = () => {
        batch(() => {
          setStreamBusy(false);
          setStreamingItemKey(null);
        });
      };
      if (!view.isStuck() && view.holdReadingAnchor) view.holdReadingAnchor(settle);
      else settle();
    }
  });

  createEffect(() => {
    const client = options.client();
    void options.clientEpoch();
    const threadId = options.threadId();
    const creating = options.creating();
    const sameActive = threadId !== null && threadId === current?.threadId;
    const wasCreating = sameActive && Boolean(current?.creating);
    if (!sameActive) {
      setLiveTurnStartMs(null);
      setTurnFloor(null);
      setClockResets((n) => n + 1);
    }
    setStreamBusy(false);
    if (!client || !threadId || creating) wait = null;
    if (!client || !threadId) {
      current = null;
      setHandoffPending(false);
      cleanupSub();
      showThread(null);
      setItems([]);
      dispatchPhase({ type: "reset" });
      reportReady(null);
      return;
    }
    if (creating) {
      setHandoffPending(false);
      setTurnFloor(null);
      beginSession(threadId, true);
      cleanupSub();
      showThread(threadId);
      setItems([]);
      resetOlderPage();
      dispatchPhase({ type: "mark-ready", threadId });
      view.stick();
      return;
    }
    setHandoffPending(wasCreating);
    untrack(() => void load(client, threadId));
  });

  createEffect(
    on(
      options.connState,
      (stateValue, prev) => {
        if (stateValue === "connected") {
          droppedAt = null;
        } else {
          connDrops++;
          droppedAt ??= performance.now();
          if (current) current.live = false;
        }
        if (options.creating()) return;
        if (
          stateValue === "connected" &&
          (prev === "reconnecting" ||
            prev === "error" ||
            (prev === "connecting" && Boolean(current?.error)))
        ) {
          resync();
        }
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      options.refresh,
      (refresh) => {
        if (!options.creating() && refresh?.threadId === options.threadId()) resync(true);
      },
      { defer: true },
    ),
  );

  return {
    items,
    renderedThreadId,
    clockResets,
    loading,
    switching,
    leaving,
    loadingOlder,
    olderError,
    hasOlder,
    loadError,
    behind,
    ready,
    streamBusy,
    handoffPending,
    hydratingSnapshot,
    streamingItemKey,
    liveTurnStartMs,
    turnFloor,
    turnCompletions,
    historyVersion,
    promptSource: (displayed: TimelineItem[]) => ({
      items: pruneRetiredTimelineItems(fullCachedItems(displayed), pendingRetirements),
      epoch: confirmedEpoch,
      version: `${confirmedMaxSeq}:${pendingRetirements.length}`,
      beforeSeq: hasNetworkOlder && olderCursor?.epoch === confirmedEpoch ? olderCursor.seq : null,
      client: options.connState() === "connected" ? options.client() : null,
      connection: `${options.clientEpoch() ?? 0}:${connDrops}`,
    }),
    loadOlder,
    ensureLoaded,
    prepareForSentTurn,
    reload,
    resync,
    reloadIfUnsubscribed,
    dispose,
  };
}
