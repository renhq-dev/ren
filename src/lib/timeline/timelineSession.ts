import {
  createEffect,
  createMemo,
  createSignal,
  flush,
  getOwner,
  onCleanup,
  untrack,
} from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import type { RenAgent } from "@ren/client";
import { errorText } from "../errorText";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import { OPEN_STAGE_GATE, type StageGate } from "./stageSwitch";
import { arrivesWithMotion, type ThreadWait } from "./threadArrival";
import {
  toTimelineItem,
  type TimelineCursor,
  type TimelineRetirement,
  type TimelineItem,
  type TimelineOptimisticStore,
} from "./timeline";
import {
  cachedPage,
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
  pruneRetiredTimelineItems,
  reconcileTimelineItems,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import { findLocationItem, type SearchLocation } from "./timelineSearch";
import {
  applyLiveBatch,
  computeTimelineFloor,
  computeTimelineTail,
  peelBufferedOlder,
  createTimelinePhase,
  settledStreamingKey,
  type EarlyTail,
  type LoadSession,
  type OlderPageState,
  type PendingLiveEntry,
  type TimelineSessionView,
} from "./timelineState";
import type { TimelineTurnFloor } from "./turns";

export type { OlderPageState, TimelineSessionView } from "./timelineState";

interface TimelineSessionOptions {
  client: () => RoutedRenDaemonClient | null;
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
  preloadSenders?: (items: readonly TimelineItem[], threadId: string) => void;
  stage?: StageGate | undefined;
  view: TimelineSessionView;
}

export type TimelineSession = StoreAccessors<ReturnType<typeof createTimelineSession>>;

export const SWITCH_HOLD_MS = 750;
export const SWITCH_LEAVE_MS = 150;
export const RECONNECT_HOLD_MS = 3000;
const SEARCH_MAX_LOADS = 12;

export function createTimelineSession(options: TimelineSessionOptions) {
  const { view } = options;
  const stage = options.stage ?? OPEN_STAGE_GATE;
  const targetId = createMemo(options.threadId);
  const landing = createMemo(() => {
    const cached = stage.cached?.();
    return cached && cached.threadId === targetId()
      ? { ...cached, ...cachedPage(cached.page) }
      : null;
  });
  const [items, setItems] = createSignal<TimelineItem[]>(
    (prev = []) => landing()?.visible ?? prev,
    {
      equals: (a, b) => a === b || (!a.length && !b.length),
    },
  );
  const phase = createTimelinePhase(targetId, () => landing()?.threadId, stage.holding);
  const { renderedThreadId, loading, switching, leaving, ready, loadError } = phase;
  const request = createMemo(() => ({
    client: options.client(),
    epoch: options.clientEpoch(),
    threadId: targetId(),
    creating: options.creating(),
  }));
  const [olderPage, setOlderPage] = createSignal((prev?: OlderPageState): OlderPageState => {
    const prepared = landing();
    if (!prepared) return prev ?? { kind: "exhausted" };
    const { older, page } = prepared;
    return older.length || (page.hasOlder && page.olderCursor)
      ? { kind: "idle" }
      : { kind: "exhausted" };
  });
  const status = createMemo(options.threadStatus);
  const settledTurns = createMemo<number>((prev = 0) => {
    const value = status();
    return !options.creating() && value && !isTurnActive(value) ? prev + 1 : prev;
  });
  const [streamBusy, setStreamBusy] = createSignal(() => {
    request();
    settledTurns();
    return false;
  });
  const [handoffId, setHandoffId] = createSignal<string | null>((prev) => {
    const { client, threadId, creating } = request();
    return client && (creating || threadId === prev) ? threadId : null;
  });
  const handoffPending = createMemo(() => !options.creating() && handoffId() !== null);
  const [hydratingSnapshot, setHydratingSnapshot] = createSignal(false);
  const [streamingItemKey, setStreamingItemKey] = createSignal<string | null>(() => {
    targetId();
    settledTurns();
    return null;
  });
  const [liveTurnStartMs, setLiveTurnStartMs] = createSignal<number | null>(() => {
    targetId();
    return null;
  });
  const [turnFloor, setTurnFloor] = createSignal<TimelineTurnFloor | null>(() => {
    targetId();
    options.creating();
    return null;
  });
  const [turnCompletions, setTurnCompletions] = createSignal(0);
  const [historyVersion, setHistoryVersion] = createSignal("");
  const clockResets = createMemo<number>((prev = 0) => {
    targetId();
    return prev + 1;
  });
  const [behind, setBehind] = createSignal<boolean>(
    (prev = false) => landing()?.page.behind ?? prev,
  );

  const hasOlder = createMemo(() => olderPage().kind !== "exhausted");
  const loadingOlder = createMemo(() => olderPage().kind === "loading");
  const olderError = createMemo(() => {
    const currentPage = olderPage();
    return currentPage.kind === "error" ? currentPage.message : null;
  });

  let current: LoadSession | null = null;
  let consumedLanding: ReturnType<typeof landing> = null;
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
  let pendingRetirements: TimelineRetirement[] = [];
  let confirmedEpoch = "";
  let confirmedMaxSeq = -1;
  let activeRefetch: ((missedEvents?: boolean) => Promise<void>) | null = null;
  let unsub: (() => void) | null = null;

  let liveFrame = 0;
  const initialConnection = untrack(options.connState);
  let droppedAt = initialConnection === "connected" ? null : performance.now();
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

  const syncOlderAvailability = (cursorChanged = false) => {
    const available = hasAnyOlder();
    setOlderPage((prev) => {
      if (!available) return { kind: "exhausted" };
      if (prev.kind === "exhausted" || (cursorChanged && prev.kind === "error")) {
        return { kind: "idle" };
      }
      return prev;
    });
  };

  const clearOlderState = (kind: "loading" | "error") => {
    const available = hasAnyOlder();
    setOlderPage((prev) =>
      prev.kind !== kind ? prev : available ? { kind: "idle" } : { kind: "exhausted" },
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
    phase.show(threadId, current?.error ?? null);
    if (threadId !== consumedLanding?.threadId) consumedLanding = null;
    if (threadId) stage.commit(threadId);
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
    olderCursor = cached.olderCursor;
    hasNetworkOlder = Boolean(cached.hasOlder && cached.olderCursor);
    expandedOlder = cached.expandedOlder;
    confirmedEpoch = cached.confirmedEpoch;
    confirmedMaxSeq = cached.confirmedMaxSeq;
  };

  const measure = (items: readonly TimelineItem[], threadId: string) => {
    options.preloadSenders?.(items, threadId);
    return view.measure(items, threadId);
  };

  const showCached = (session: LoadSession, cached: CachedTimeline) => {
    const { threadId } = session;
    adoptCache(threadId, cached);
    const prepared = untrack(landing);
    consumedLanding = prepared;
    const landingNow = prepared?.page === cached;
    const { older, visible } = landingNow ? prepared : cachedPage(cached);
    bufferedOlder = older;
    slicedOnReopen = older.length > 0 || (cached.expandedOlder && cached.hasOlder);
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
    if (current?.error != null) {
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
    bufferedOlder = cached.items.slice(0, start);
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

  const beginSession = (
    threadId: string,
    state: "creating" | "subscribing" | "ready",
  ): LoadSession => {
    const next: LoadSession = {
      threadId,
      isCurrent: () => current === next,
      state,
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
      phase.setError(error);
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

  const savePage = (session: LoadSession, visible: TimelineItem[]) =>
    cacheTimeline(
      session.threadId,
      {
        items: fullCachedItems(visible),
        olderCursor,
        hasOlder: hasNetworkOlder,
        expandedOlder,
        confirmedEpoch,
        confirmedMaxSeq,
      },
      session.live,
    );

  const commitItems = (session: LoadSession, updater: (prev: TimelineItem[]) => TimelineItem[]) => {
    if (!session.isCurrent()) return undefined;
    const { threadId } = session;

    const sameRendered = untrack(renderedThreadId) === threadId;
    showThread(threadId);
    let committed: TimelineItem[] = [];
    setItems((prev) => {
      const next = updater(sameRendered ? prev : []);
      committed = next;
      savePage(session, next);
      return next;
    });
    confirmOptimistic(threadId, committed);
    return committed;
  };

  const landLive = (threadId: string, entries: readonly PendingLiveEntry[], snapshot?: boolean) => {
    if (!untrack(ready) || untrack(switching) || untrack(renderedThreadId) !== threadId)
      return undefined;
    return view.landLive?.(
      threadId,
      entries.map(({ item }) => item),
      snapshot,
    );
  };

  const preserveReadingPosition = (update: () => void) => {
    if (!view.isStuck() && view.holdReadingAnchor) view.holdReadingAnchor(update);
    else update();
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
    const landed = landLive(session.threadId, batchEntries);

    preserveReadingPosition(() => {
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
    (landed ?? view.write)();
  };

  const enqueueLiveEntry = (session: LoadSession, entry: PendingLiveEntry) => {
    pendingLive.push(entry);
    if (session.state === "ready" && !liveFrame) {
      liveFrame = view.requestFrame(() => flushPendingLive(session));
    }
  };

  const commitPendingLive = () => {
    if (current?.state === "ready" && pendingLive.length > 0) flushPendingLive(current);
  };

  const cleanupSub = (keepPage = false, keepView = keepPage) => {
    cancelSwitchHold();
    cancelLiveFlush();
    pendingLive = [];
    newTurnBoundary = false;
    activeRefetch = null;
    detachSession?.();
    detachSession = null;
    dropSubscription();
    if (!keepView) view.reset();
    if (keepPage) return;
    bufferedOlder = [];
    olderCursor = null;
    hasNetworkOlder = false;
    expandedOlder = false;
    slicedOnReopen = false;
    pagedOlder = false;
    pendingRetirements = [];
    confirmedEpoch = "";
    confirmedMaxSeq = -1;
  };

  const fetchOlder = async (untilSeq?: number, isWanted: () => boolean = () => true) => {
    const session = current;
    if (!session || olderPage().kind === "loading") return;
    if (bufferedOlder.length === 0 && (!options.client() || !olderCursor)) return;
    const { threadId } = session;
    if (olderPage().kind === "error")
      preserveReadingPosition(() => setOlderPage({ kind: "loading" }));
    else setOlderPage({ kind: "loading" });
    pagedOlder = true;
    const wanted = () => isWanted() && session.isCurrent();
    const prepend = async (
      chunk: TimelineItem[],
      isCurrent: () => boolean,
      updateSource: (next: TimelineItem[]) => void,
    ) => {
      try {
        await measure(chunk, threadId);
      } catch (err) {
        if (isCurrent())
          preserveReadingPosition(() => setOlderPage({ kind: "error", message: errorText(err) }));
        return false;
      }
      if (!isCurrent()) return false;
      view.holdOffset(() =>
        commitItems(session, (prev) => {
          const safeChunk = stripReplacedTimelineKeys(
            pruneRetiredTimelineItems(chunk, pendingRetirements),
            prev,
          );
          const next = reconcileTimelineItems(prev, [...safeChunk, ...prev]);
          expandedOlder = true;
          updateSource(next);
          syncOlderAvailability();
          return next;
        }),
      );
      return true;
    };

    try {
      if (bufferedOlder.length > 0) {
        const beforeBuffer = bufferedOlder;
        const { remaining, chunk, reachedUntil } = peelBufferedOlder(beforeBuffer, untilSeq);
        const inserted = await prepend(
          chunk,
          () => wanted() && bufferedOlder === beforeBuffer,
          () => {
            bufferedOlder = remaining;
          },
        );
        if (!inserted || reachedUntil) return;
      }

      const client = options.client();
      const cursor = olderCursor;
      if (!client || !cursor || !wanted()) return;
      const handle = client.agents.ref(threadId);
      const isCurrent = () => wanted() && sameTimelineCursor(olderCursor, cursor);
      try {
        const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
          direction: "before",
          cursor,
          untilSeq,
          shouldContinue: isCurrent,
        });
        if (!page || !isCurrent()) return;
        const advanceCursor = () => {
          olderCursor = page.startCursor;
          hasNetworkOlder = Boolean(page.hasOlder && olderCursor);
        };
        if (page.items.length > 0) {
          const { chunk, remaining } = peelBufferedOlder(page.items, untilSeq);
          await prepend(chunk, isCurrent, (next) => {
            advanceCursor();
            bufferedOlder = stripReplacedTimelineKeys(
              pruneRetiredTimelineItems(remaining, pendingRetirements),
              next,
            );
          });
        } else if (page.reset) {
          void activeRefetch?.();
        } else {
          preserveReadingPosition(() => {
            advanceCursor();
            syncOlderAvailability();
            savePage(session, untrack(items));
          });
        }
      } catch (err) {
        if (isCurrent())
          preserveReadingPosition(() => setOlderPage({ kind: "error", message: errorText(err) }));
      }
    } finally {
      if (session.isCurrent()) {
        clearOlderState("loading");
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
      droppedAt !== null &&
      performance.now() - droppedAt > RECONNECT_HOLD_MS;
    if (offline) return true;
    if (cached.stale || isTurnActive(untrack(options.threadStatus))) return false;
    return !view.isWarm || view.isWarm(cachedPage(cached).visible, threadId);
  };

  const previousView = (threadId: string) => {
    const shownId = untrack(renderedThreadId);
    const prepared = untrack(landing);
    const newLanding = prepared !== null && prepared !== consumedLanding;
    const sameThread = !newLanding && (current?.threadId ?? shownId) === threadId;
    const rendered = !newLanding && shownId === threadId;
    const skippedPrevious =
      !sameThread && (current?.state === "creating" || current?.state === "subscribing");
    return { shownId, sameThread, rendered, skippedPrevious };
  };

  const openThread = (threadId: string) => {
    const { shownId, sameThread, rendered, skippedPrevious } = previousView(threadId);
    const previousBuffer = bufferedOlder;
    const previousExpansion = expandedOlder;
    const cached = readCachedTimeline(threadId);
    const wasBehind = sameThread && current ? current.behind : (cached?.behind ?? false);
    const wasReady = untrack(ready);
    const stillShown = !sameThread && rendered;
    const returning = stillShown && wasReady;
    const previousError = untrack(loadError);
    const hasRows = untrack(items).length > 0;
    const showing = rendered && hasRows;
    const keepRows = sameThread && showing;
    const resuming = !current && rendered;
    const session = beginSession(threadId, "subscribing");
    retainThreadSession(threadId, session);
    cleanupSub(resuming || keepRows, showing);
    session.behind = wasBehind;
    if (stillShown) setBehind(wasBehind);
    setSessionError(session, stillShown ? previousError : null);
    if (sameThread && !wasReady) setStreamingItemKey(null);
    olderTask = null;
    if (rendered) clearOlderState("loading");
    clearOlderState("error");

    const hasPending = untrack(() => Boolean(options.optimistic()?.messagesFor(threadId).length));
    const usableCache = cached && canUseCache(threadId, cached, showing, hasPending);
    showingFallback &&= keepRows;
    const bridgeInitial = Boolean(usableCache && !showingFallback);
    if (usableCache && keepRows) {
      adoptCache(threadId, cached);
      bufferedOlder = previousBuffer;
      expandedOlder ||= previousExpansion;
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

    return { session, skippedPrevious, bridgeInitial };
  };

  const load = async (client: RoutedRenDaemonClient, threadId: string) => {
    const { session, skippedPrevious, bridgeInitial } = openThread(threadId);
    const handle = client.agents.ref(threadId);
    let latest: { turnEpoch: number } | null = null;
    let activeRefetches = 0;
    let turnEpoch = 0;
    let earlyTail: EarlyTail | null = null;
    let recentLive: PendingLiveEntry[] = [];
    pendingRetirements = [];
    detachSession = () => releaseThreadSession(threadId, session);

    const currentTimelineFloor = (visible = untrack(items)) =>
      computeTimelineFloor(confirmedEpoch, confirmedMaxSeq, visible, pendingLive);

    const confirmed = (): TimelineCursor | null =>
      confirmedEpoch && confirmedMaxSeq >= 0
        ? { epoch: confirmedEpoch, seq: confirmedMaxSeq }
        : null;

    const measureTail = async (rows: TimelineItem[], coldOverPage: boolean) => {
      const narrowed =
        session.state !== "ready" && coldOverPage && !pagedOlder
          ? sliceCachedTimelineTail(rows)
          : null;
      await measure(narrowed?.visible ?? rows, threadId);
      if (
        narrowed &&
        narrowed.older.length > 0 &&
        (pagedOlder || (!view.isStuck() && showsRows(threadId)))
      ) {
        await measure(narrowed.older, threadId);
      }
    };

    const fetchTail = async (
      isCurrent: () => boolean,
      startTurnEpoch: number,
      firstPage = handle.timeline.refetch(FIRST_TAIL_REQUEST),
    ) => {
      const startDrops = connDrops;
      void firstPage
        .then(() => {
          if (session.landing === "waiting") session.landing = "arrived";
        })
        .catch(() => {});
      const bridge = session.state === "ready" || bridgeInitial ? confirmed() : null;
      const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
        direction: "tail",
        firstPage,
        bridge,
        shouldContinue: isCurrent,
      });
      if (!page) return;
      const coldOverPage = !bridge && (page.hasOlder || page.items.length > TIMELINE_BATCH_LIMIT);
      await measureTail(page.items, coldOverPage);
      if (!untrack(stage.canCommit)) await new Promise<void>(stage.whenOpen);
      if (!isCurrent()) return;

      const pendingStatus = page.agent && turnEpoch === startTurnEpoch ? page.agent.status : null;
      const settled = pendingStatus !== null && !isTurnActive(pendingStatus);
      const epoch = page.epoch;
      const pageMinSeq = Number.isFinite(page.minEntrySeq) ? page.minEntrySeq : 0;
      const snapMaxSeq = Math.max(page.windowMaxSeq, page.maxEntrySeq);
      const allRetirements = pendingRetirements.splice(0).concat(page.retirements);
      const shown = confirmed();
      const continuesShown =
        shown?.epoch === epoch && pageMinSeq <= shown.seq + 1 && showsRows(threadId);
      const isReset = page.reset || (bridge?.epoch !== epoch && !continuesShown);

      const wasInitial = session.state !== "ready";
      const candidates = wasInitial ? pendingLive : [...new Set([...recentLive, ...pendingLive])];
      pendingLive = [];
      cancelSwitchHold();
      cancelLiveFlush();
      const uncovered = candidates.filter((e) => e.epoch === epoch && e.seq > snapMaxSeq);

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
      const landed =
        !wasInitial && candidates.length ? landLive(threadId, candidates, true) : undefined;
      confirmedEpoch = epoch;
      confirmedMaxSeq = snapMaxSeq;
      session.state = "ready";
      showingFallback = false;
      setHydratingSnapshot(true);
      const commitAndFlush = () => {
        session.live =
          Boolean(unsub) && startDrops === connDrops && untrack(options.connState) === "connected";

        if (pendingStatus !== null) {
          if (settled) {
            setStreamBusy(false);
            clearStartingIfSettled(threadId);
          }
          options.onTurnStatusChange(pendingStatus);
        }
        if (needsReveal) view.stick();
        if (swapsStage) phase.markReady(threadId);
        const visible = commitItems(session, (prev) => {
          const considerSlice = wasInitial && !pagedOlder && (slicedOnReopen || coldOverPage);
          const next = computeTimelineTail(
            {
              visible: prev,
              bufferedOlder,
              olderCursor,
              hasNetworkOlder,
              expandedOlder,
              streamingKey: untrack(streamingItemKey),
            },
            page,
            {
              pageMinSeq,
              reset: isReset,
              retirements: allRetirements,
              uncovered,
              slice: considerSlice && !page.reset && view.isStuck(),
            },
          );
          const cursorChanged = !sameTimelineCursor(olderCursor, next.olderCursor);
          if (considerSlice) slicedOnReopen = false;
          bufferedOlder = next.bufferedOlder;
          olderCursor = next.olderCursor;
          hasNetworkOlder = next.hasNetworkOlder;
          expandedOlder = next.expandedOlder;
          syncOlderAvailability(cursorChanged);
          setStreamingItemKey(next.streamingKey);
          return next.visible;
        });
        stampCachedTimeline(threadId, page.agent?.updatedAt);
        if (settled) {
          setTurnFloor(currentTimelineFloor(visible));
        }
        phase.stopLoading();
        setHandoffId(null);
        setSessionBehind(session, session.behind && !unsub);
        if (unsub) setSessionError(session, null);
        setHistoryVersion(`${threadId}:${epoch}:${snapMaxSeq}`);
        flush();
      };
      if (needsReveal) commitAndFlush();
      else preserveReadingPosition(commitAndFlush);
      setHydratingSnapshot(false);

      if (needsReveal) {
        view.grace(450);
        if (!changesThread && wasReadyNow) view.write();
        revealAtBottom(session, arrive);
      } else if (wasInitial) {
        if (view.isStuck()) {
          view.grace(450);
          view.sync();
        }
      } else {
        (landed ?? view.write)();
      }
    };

    const refetch = async (early: EarlyTail | null = null) => {
      const request = early ?? { turnEpoch };
      latest = request;
      const isCurrent = () => session.isCurrent() && latest === request;
      activeRefetches++;
      try {
        await fetchTail(isCurrent, request.turnEpoch, early?.page);
      } catch (err) {
        if (!isCurrent() || (session.state === "ready" && !session.behind)) return;
        const errText = !unsub && session.error !== null ? session.error : errorText(err);
        setSessionBehind(session, true);
        failLoad(session, errText);
      } finally {
        if (latest === request) latest = null;
        activeRefetches--;
        if (!activeRefetches) recentLive.length = 0;
      }
    };

    const requestEarlyTail = async () => {
      if (skippedPrevious) return;
      await Promise.resolve();
      if (!session.isCurrent() || session.state !== "subscribing" || earlyTail) return;
      const early: EarlyTail = {
        turnEpoch,
        page: handle.timeline.refetch(FIRST_TAIL_REQUEST),
      };
      earlyTail = early;
      early.page.catch(() => {
        if (session.state === "subscribing" && earlyTail === early) earlyTail = null;
      });
    };

    activeRefetch = (missedEvents) => {
      if (missedEvents) setSessionBehind(session, true);
      return session.state === "subscribing" ? requestEarlyTail() : refetch();
    };

    const refreshTail = (missedEvents: boolean) => {
      earlyTail = null;
      void activeRefetch?.(missedEvents);
    };

    const rewind = ({ seq, retireFromSeq }: TimelineRetirement) => {
      const retirement = { seq, retireFromSeq };
      const last = retireFromSeq - 1;
      const prune = (rows: TimelineItem[]) => pruneRetiredTimelineItems(rows, [retirement]);
      const kept = (entry: PendingLiveEntry) => entry.seq < retireFromSeq;
      pendingRetirements.push(retirement);
      bufferedOlder = prune(bufferedOlder);
      syncOlderAvailability();
      confirmedMaxSeq = Math.min(confirmedMaxSeq, last);
      setTurnFloor((prev) => {
        if (!prev || prev.seq <= last) return prev;
        return last < 0 ? null : { epoch: prev.epoch, seq: last };
      });
      const cached = readCachedTimeline(threadId);
      if (cached) {
        cacheTimeline(
          threadId,
          {
            ...cached,
            items: prune(cached.items),
            confirmedMaxSeq: Math.min(cached.confirmedMaxSeq, last),
          },
          session.live,
        );
      }
      pendingLive = pendingLive.filter(kept);
      recentLive = recentLive.filter(kept);
      if (untrack(renderedThreadId) === threadId) {
        preserveReadingPosition(() => {
          const visible = prune(untrack(items));
          setItems(visible);
          setStreamingItemKey((key) => settledStreamingKey(visible, key));
        });
      }
    };

    try {
      const sub = handle.timeline.subscribe((ev) => {
        if (!session.isCurrent()) return;
        const inner = ev.event;

        switch (inner.type) {
          case "error":
            session.live = false;
            dropSubscription();
            setSessionError(session, inner.error);
            setSessionBehind(session, true);
            return;
          case "turn_started":
            turnEpoch++;
            newTurnBoundary = true;
            setTurnFloor(currentTimelineFloor());
            setStreamingItemKey(null);
            setLiveTurnStartMs(Date.now());
            setStreamBusy(true);
            options.optimistic()?.clearStarting(threadId);
            options.onTurnStatusChange("running");
            break;
          case "turn_completed":
          case "turn_failed":
          case "turn_canceled": {
            turnEpoch++;
            const floor = currentTimelineFloor();
            commitPendingLive();
            const nextPending = inner.type !== "turn_failed" && Boolean(inner.nextTurnPending);
            preserveReadingPosition(() => {
              setTurnFloor(floor);
              setStreamingItemKey(null);
              setTurnCompletions((n) => n + 1);
              setLiveTurnStartMs(nextPending ? Date.now() : null);
              if (!nextPending) {
                setStreamBusy(false);
                clearStartingIfSettled(threadId);
                options.onTurnStatusChange(inner.type === "turn_failed" ? "error" : "idle");
              }
            });
            refreshTail(false);
            return;
          }
          case "replacement":
            confirmedEpoch = "";
            confirmedMaxSeq = -1;
            setTurnFloor(null);
            bufferedOlder = [];
            olderCursor = null;
            hasNetworkOlder = false;
            expandedOlder = false;
            syncOlderAvailability();
            pendingRetirements.length = 0;
            pendingLive = [];
            recentLive.length = 0;
            refreshTail(true);
            return;
          case "rewind":
            rewind(inner);
            refreshTail(true);
            return;
          case "subscription_restored":
            refreshTail(true);
            return;
          case "thread_started":
          case "permission_requested":
          case "permission_resolved":
          case "timeline":
            break;
        }

        if (session.state === "pending" && !latest && session.error !== null) {
          session.state = "retry";
          void refetch();
        }

        if (inner.type === "timeline" && "timestamp" in ev) {
          const { epoch, seq, timestamp } = ev;
          if (epoch === undefined || seq === undefined) return;
          const seqStart = ev.seqStart ?? seq;
          const nextItem = toTimelineItem(inner.item, `${epoch}:${seqStart}`, timestamp, {
            epoch,
            seqStart,
            seqEnd: seq,
            ...(inner.rejected ? { rejected: true } : {}),
          });
          if (nextItem.type === "tool_call" && nextItem.status === "running") {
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
          const entry: PendingLiveEntry = { item: nextItem, epoch, seq, allowAppend };

          if (activeRefetches) recentLive.push(entry);
          enqueueLiveEntry(session, entry);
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

      session.state = "pending";
      const early = earlyTail;
      earlyTail = null;
      await refetch(early);
    } catch (err) {
      if (!session.isCurrent()) return;
      setSessionBehind(session, true);
      failLoad(session, errorText(err));
    } finally {
      if (session.isCurrent() && activeRefetches === 0) {
        phase.stopLoading();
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
    cleanupSub(true);
  };
  if (getOwner()) onCleanup(dispose);

  createEffect(
    () => {
      if (switching()) return undefined;
      const id = renderedThreadId();
      if (!id) return undefined;
      const optimistic = options.optimistic();
      if (!optimistic) return undefined;
      const pending = optimistic.messagesFor(id);
      const masked = optimistic.sendingNowMaskFor?.(id);
      if (pending.length === 0 && (!masked || masked.size === 0)) return undefined;
      return { optimistic, id };
    },
    (pending) => {
      if (!pending || pending.id !== current?.threadId) return;
      const { optimistic, id } = pending;
      const serverItems = untrack(items);
      if (serverItems.length === 0) return;
      untrack(() => confirmTimelineOptimistic(optimistic, id, serverItems));
    },
  );

  createEffect(
    () => {
      const id = targetId();
      return id && !options.creating() && isTurnActive(status())
        ? { id, optimistic: options.optimistic() }
        : null;
    },
    (active) => {
      if (active) active.optimistic?.clearStarting(active.id);
    },
  );

  createEffect(request, ({ client, threadId, creating }) => {
    if (!client || !threadId || creating) wait = null;
    if (!client || !threadId) {
      const keepPage =
        threadId !== null && threadId === untrack(renderedThreadId) && !untrack(loading);
      current = null;
      cleanupSub(keepPage);
      if (keepPage) {
        clearOlderState("loading");
        phase.resume();
        return;
      }
      if (threadId && !creating) {
        const cached = readCachedTimeline(threadId);
        if (cached?.items.length) {
          showCached(beginSession(threadId, "ready"), cached);
          return;
        }
      }
      showThread(null);
      setItems([]);
      reportReady(null);
      return;
    }
    if (creating) {
      beginSession(threadId, "creating");
      cleanupSub();
      showThread(threadId);
      setItems([]);
      resetOlderPage();
      phase.markReady(threadId);
      view.stick();
      return;
    }
    untrack(() => void load(client, threadId));
  });

  createEffect(renderedThreadId, (id) => {
    if (!id) return undefined;
    const displayed = { live: false };
    retainThreadSession(id, displayed);
    return () => releaseThreadSession(id, displayed);
  });

  const presentedThread = createMemo(() => (ready() ? renderedThreadId() : null));
  createEffect(presentedThread, () => {
    if (!untrack(() => presentedThread() && items().length)) return;
    view.stick();
    if (view.beforeWrite) untrack(view.beforeWrite);
    view.write();
  });

  createEffect(
    options.connState,
    (stateValue, prev = initialConnection) => {
      if (stateValue === "connected") {
        droppedAt = null;
      } else {
        connDrops++;
        droppedAt ??= performance.now();
        if (current) current.live = false;
      }
      if (untrack(options.creating)) return;
      if (
        stateValue === "connected" &&
        (prev === "reconnecting" ||
          prev === "error" ||
          (prev === "connecting" && Boolean(current?.error)))
      ) {
        untrack(() => resync());
      }
    },
    { defer: true },
  );

  createEffect(
    options.refresh,
    (refresh) => {
      untrack(() => {
        if (!options.creating() && refresh?.threadId === options.threadId()) resync(true);
      });
    },
    { defer: true },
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
