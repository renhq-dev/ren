import { batch, createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { errorText } from "../errorText";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import { OPEN_STAGE_GATE, type StageGate } from "./stageSwitch";
import type { TimelineItem, TimelineOptimisticStore } from "./timeline";
import { mergeTimelineItem, stripReplacedTimelineKeys } from "./timelineReconcile";
import {
  cacheTimeline,
  readCachedTimeline,
  releaseThreadSession,
  retainThreadSession,
  setCachedBehind,
} from "./timelineCache";
import type { TimelineTurnFloor } from "./turns";
import { createTimelineOlderLoader } from "./timelineOlderLoader";
import { createTimelinePresentation } from "./timelinePresentation";
import { fetchTimelineTail } from "./timelineTailCommit";
import { attachTimelineSubscription } from "./timelineLiveStream";
import {
  phaseIsLeaving,
  phaseIsLoading,
  phaseIsReady,
  phaseIsSwitching,
  phaseLoadError,
  phaseRenderedThreadId,
  reduceOlderPage,
  reduceTimelinePhase,
  type EarlyTail,
  type LoadRunState,
  type LoadSession,
  type OlderPageEvent,
  type OlderPageState,
  type PendingLiveEntry,
  type TimelineBufferState,
  type TimelinePhase,
  type TimelinePhaseEvent,
  type TimelineSessionCore,
  type TimelineSessionView,
} from "./timelineState";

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

function receivingKey(
  before: readonly TimelineItem[],
  after: readonly TimelineItem[],
): string | null {
  if (after.length > before.length) return after[after.length - 1]?.key ?? null;
  for (let i = after.length - 1; i >= 0; i--) {
    const item = after[i];
    if (item && item !== before[i]) return item.key;
  }
  return null;
}

export function applyLiveBatch(
  prev: readonly TimelineItem[],
  entries: readonly PendingLiveEntry[],
): { items: TimelineItem[]; streamingKey: string | null | undefined } {
  let acc: TimelineItem[] = prev as TimelineItem[];
  let streamingKey: string | null | undefined;
  for (const entry of entries) {
    const before = acc;
    acc = mergeTimelineItem(acc, entry.item, entry.allowAppend);
    if (entry.item.type === "assistant_message") {
      streamingKey = receivingKey(before, acc);
    } else if (entry.item.type === "user_message" || acc.length > before.length) {
      streamingKey = null;
    }
  }
  return { items: acc, streamingKey };
}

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
  const dispatchOlder = (event: OlderPageEvent) =>
    setOlderPage((prev) => reduceOlderPage(prev, event));

  const renderedThreadId = createMemo(() => phaseRenderedThreadId(phase()));
  const loading = createMemo(() => phaseIsLoading(phase()));
  const switching = createMemo(() => phaseIsSwitching(phase()));
  const leaving = createMemo(() => phaseIsLeaving(phase()));
  const ready = createMemo(() => phaseIsReady(phase()));
  const loadError = createMemo(() => phaseLoadError(phase()));
  const hasOlder = createMemo(() => olderPage().kind !== "exhausted");
  const loadingOlder = createMemo(() => olderPage().kind === "loading");
  const olderError = createMemo(() => {
    const current = olderPage();
    return current.kind === "error" ? current.message : null;
  });

  const state: TimelineBufferState = {
    current: null,
    pendingLive: [],
    newTurnBoundary: false,
    bufferedOlder: [],
    olderCursor: null,
    hasNetworkOlder: false,
    expandedOlder: false,
    slicedOnReopen: false,
    pagedOlder: false,
    showingFallback: false,
    connDrops: 0,
    confirmedEpoch: "",
    confirmedMaxSeq: -1,
    activeRefetch: null,
    unsub: null,
  };

  let liveFrame = 0;
  let droppedAt = untrack(options.connState) === "connected" ? null : performance.now();
  let detachSession: (() => void) | null = null;

  const hasAnyOlder = () => state.bufferedOlder.length > 0 || state.hasNetworkOlder;

  const fullCachedItems = (visible: TimelineItem[]) =>
    state.bufferedOlder.length > 0 ? [...state.bufferedOlder, ...visible] : visible;

  const core: TimelineSessionCore = {
    state,
    view,
    stage,
    connState: options.connState,
    threadStatus: options.threadStatus,
    optimistic: options.optimistic,
    items,
    setItems,
    phase,
    dispatchPhase,
    olderPage,
    dispatchOlder,
    renderedThreadId,
    ready,
    switching,
    leaving,
    streamBusy,
    setStreamBusy,
    streamingItemKey,
    setStreamingItemKey,
    setLiveTurnStartMs,
    setTurnFloor,
    setHydratingSnapshot,
    setHandoffPending,
    setBehind,
    setHistoryVersion,
    incrementTurnCompletions: () => setTurnCompletions((n) => n + 1),
    hasAnyOlder,
    fullCachedItems,
    getDroppedAt: () => droppedAt,
    onReadyChange: options.onReadyChange,
    onTurnStatusChange: options.onTurnStatusChange,
  };

  const presentation = createTimelinePresentation({
    core,
    switchHoldMs: SWITCH_HOLD_MS,
    switchLeaveMs: SWITCH_LEAVE_MS,
    reconnectHoldMs: RECONNECT_HOLD_MS,
  });

  const beginSession = (threadId: string, creating = false): LoadSession => {
    const next: LoadSession = {
      threadId,
      isCurrent: () => state.current === next,
      creating,
      subscribed: false,
      landing: "waiting",
      live: false,
      error: null,
      behind: false,
    };
    state.current = next;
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
    state.unsub?.();
    state.unsub = null;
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
      presentation.showThread(threadId);
      setItems((prev) => {
        const next = updater(sameRendered ? prev : []);
        cacheTimeline(
          threadId,
          fullCachedItems(next),
          state.olderCursor,
          state.hasNetworkOlder,
          state.expandedOlder,
          state.confirmedEpoch,
          state.confirmedMaxSeq,
          session.live,
        );
        return next;
      });
    });
  };

  const flushPendingLive = (session: LoadSession) => {
    presentation.cancelSwitchHold();
    cancelLiveFlush();
    if (state.pendingLive.length === 0 || !session.isCurrent()) {
      state.pendingLive = [];
      return;
    }
    const batchEntries = state.pendingLive;
    state.pendingLive = [];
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
        const deduped = stripReplacedTimelineKeys(state.bufferedOlder, next);
        if (deduped !== state.bufferedOlder) {
          state.bufferedOlder = deduped;
          dispatchOlder({ type: "sync-availability", hasOlder: hasAnyOlder() });
        }
        return next;
      });
      if (nextStreamingKey !== undefined) setStreamingItemKey(nextStreamingKey);
    });
    if (batchEntries.some(({ item }) => item.type.endsWith("_message"))) options.onLiveMessages();
    (landed ?? view.follow)();
  };

  const enqueueLiveEntry = (session: LoadSession, entry: PendingLiveEntry) => {
    state.pendingLive.push(entry);
    if (!liveFrame) {
      liveFrame = view.requestFrame(() => flushPendingLive(session));
    }
  };

  const commitPendingLive = () => {
    if (state.current && state.pendingLive.length > 0) flushPendingLive(state.current);
  };

  const cleanupSub = () => {
    view.reset();
    presentation.cancelSwitchHold();
    cancelLiveFlush();
    state.pendingLive = [];
    state.newTurnBoundary = false;
    state.bufferedOlder = [];
    state.olderCursor = null;
    state.hasNetworkOlder = false;
    state.expandedOlder = false;
    state.slicedOnReopen = false;
    state.pagedOlder = false;
    state.confirmedEpoch = "";
    state.confirmedMaxSeq = -1;
    state.activeRefetch = null;
    detachSession?.();
    detachSession = null;
    dropSubscription();
  };

  const olderLoader = createTimelineOlderLoader({
    core,
    client: options.client,
    commitItems,
    commitPendingLive,
  });

  const load = async (client: RenDaemonClient, threadId: string) => {
    const sameThread = state.current?.threadId === threadId;
    const skippedPrevious = !sameThread && state.current?.subscribed === false;
    const preservedBufferedOlder =
      sameThread && untrack(renderedThreadId) === threadId ? state.bufferedOlder : [];
    const preservedExpandedOlder =
      sameThread && untrack(renderedThreadId) === threadId ? state.expandedOlder : false;
    const wasBehind =
      sameThread && state.current
        ? state.current.behind
        : (readCachedTimeline(threadId)?.behind ?? false);
    const wasReady = untrack(ready);
    const stillShown = !sameThread && untrack(renderedThreadId) === threadId;
    const returning = stillShown && wasReady;
    const retryingEmpty =
      sameThread &&
      state.current?.error != null &&
      untrack(renderedThreadId) === threadId &&
      untrack(items).length === 0;
    const session = beginSession(threadId);
    retainThreadSession(threadId, session);
    cleanupSub();
    session.behind = wasBehind;
    if (stillShown) setBehind(wasBehind);
    setSessionError(session, stillShown ? untrack(loadError) : null);
    if (!sameThread || !wasReady) setStreamingItemKey(null);
    olderLoader.resetOlderTask();
    if (threadId === untrack(renderedThreadId)) {
      dispatchOlder({ type: "finish-load", hasOlder: hasAnyOlder() });
    }
    dispatchOlder({ type: "clear-error", hasOlder: hasAnyOlder() });

    const bridgeInitial = presentation.prepareLoadPresentation({
      threadId,
      session,
      sameThread,
      wasReady,
      returning,
      retryingEmpty,
      preservedBufferedOlder,
      preservedExpandedOlder,
    });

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

    detachSession = () => releaseThreadSession(threadId, session);

    const tailCtx = {
      core,
      presentation,
      handle,
      threadId,
      session,
      run,
      bridgeInitial,
      applyLiveBatch,
      cancelLiveFlush,
      clearStartingIfSettled,
      commitItems,
      setSessionBehind,
      setSessionError,
    };

    const refetch = async (early: EarlyTail | null = null) => {
      const myRefetch = ++run.refetchSeq;
      run.pendingRefetch = myRefetch;
      const startTurnEpoch = early?.turnEpoch ?? run.turnEpoch;
      run.activeRefetches++;
      try {
        await fetchTimelineTail(tailCtx, myRefetch, startTurnEpoch, early?.page);
      } catch (err) {
        if (!session.isCurrent() || myRefetch !== run.refetchSeq) return;
        if (run.initialDone && !session.behind) return;
        const errText = state.unsub ? errorText(err) : (session.error ?? errorText(err));
        setSessionBehind(session, true);
        presentation.failLoad(session, errText);
      } finally {
        run.activeRefetches = Math.max(0, run.activeRefetches - 1);
        if (run.pendingRefetch === myRefetch) run.pendingRefetch = 0;
        if (run.activeRefetches === 0) {
          run.recentLive.length = 0;
        }
      }
    };

    try {
      await attachTimelineSubscription({
        core,
        handle,
        threadId,
        session,
        run,
        skippedPrevious,
        dropSubscription,
        flushPendingLive,
        enqueueLiveEntry,
        clearStartingIfSettled,
        setSessionError,
        setSessionBehind,
        refetch,
      });
    } catch (err) {
      if (!session.isCurrent()) return;
      setSessionBehind(session, true);
      presentation.failLoad(session, errorText(err));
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
    if (state.current?.error || !state.unsub) reload();
    else void state.activeRefetch?.(showFailure);
  };

  const reloadIfUnsubscribed = (threadId: string) => {
    if (!state.unsub && threadId === options.threadId()) reload();
  };

  const dispose = () => {
    state.current = null;
    setHandoffPending(false);
    cleanupSub();
  };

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
    const sameActive = threadId !== null && threadId === state.current?.threadId;
    const wasCreating = sameActive && Boolean(state.current?.creating);
    if (!sameActive) {
      setLiveTurnStartMs(null);
      setTurnFloor(null);
      setClockResets((n) => n + 1);
    }
    setStreamBusy(false);
    if (!client || !threadId || creating) presentation.clearWait();
    if (!client || !threadId) {
      state.current = null;
      setHandoffPending(false);
      cleanupSub();
      presentation.showThread(null);
      setItems([]);
      dispatchPhase({ type: "reset" });
      presentation.reportReady(null);
      return;
    }
    if (creating) {
      setHandoffPending(false);
      setTurnFloor(null);
      beginSession(threadId, true);
      cleanupSub();
      presentation.showThread(threadId);
      setItems([]);
      dispatchOlder({ type: "reset" });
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
          state.connDrops++;
          droppedAt ??= performance.now();
          if (state.current) state.current.live = false;
        }
        if (options.creating()) return;
        if (
          stateValue === "connected" &&
          (prev === "reconnecting" ||
            prev === "error" ||
            (prev === "connecting" && Boolean(state.current?.error)))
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
    activeThreadId: () => state.current?.threadId ?? null,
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
    loadOlder: olderLoader.loadOlder,
    ensureLoaded: olderLoader.ensureLoaded,
    commitPendingLive,
    prepareForSentTurn: presentation.prepareForSentTurn,
    reload,
    resync,
    reloadIfUnsubscribed,
    dispose,
  };
}
