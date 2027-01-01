import { createMemo, createSignal, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { OPEN_STAGE_GATE, type StageGate } from "./stageSwitch";
import type {
  TimelineCursor,
  TimelineRetirement,
  TimelineItem,
  TimelineOptimisticStore,
} from "./timeline";
import { cachedPage, cacheTimeline, setCachedBehind } from "./timelineCache";
import { confirmTimelineOptimistic } from "./timelineEffects";
import {
  createTimelinePhase,
  type LoadSession,
  type OlderPageState,
  type PendingLiveEntry,
  type TimelineSessionView,
} from "./timelineState";

export interface TimelineSessionOptions {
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

interface TimelineHistory {
  bufferedOlder: TimelineItem[];
  olderCursor: TimelineCursor | null;
  hasNetworkOlder: boolean;
  expandedOlder: boolean;
  slicedOnReopen: boolean;
  pagedOlder: boolean;
  pendingRetirements: TimelineRetirement[];
  confirmedEpoch: string;
  confirmedMaxSeq: number;
}

function emptyHistory(): TimelineHistory {
  return {
    bufferedOlder: [],
    olderCursor: null,
    hasNetworkOlder: false,
    expandedOlder: false,
    slicedOnReopen: false,
    pagedOlder: false,
    pendingRetirements: [],
    confirmedEpoch: "",
    confirmedMaxSeq: -1,
  };
}

export type TimelineBuffer = ReturnType<typeof createTimelineBuffer>;

export function createTimelineBuffer(options: TimelineSessionOptions) {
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
  const { renderedThreadId, switching } = phase;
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
  const [behind, setBehind] = createSignal<boolean>(
    (prev = false) => landing()?.page.behind ?? prev,
  );

  const initialConnection = untrack(options.connState);

  const history = emptyHistory();

  const fullCachedItems = (visible: TimelineItem[]) =>
    history.bufferedOlder.length > 0 ? [...history.bufferedOlder, ...visible] : visible;

  const resetOlderPage = () =>
    setOlderPage((prev) => (prev.kind === "exhausted" ? prev : { kind: "exhausted" }));

  const confirmOptimistic = (threadId: string, next: readonly TimelineItem[]) => {
    if (untrack(switching) || buffer.current?.threadId !== threadId) return;
    confirmTimelineOptimistic(options.optimistic(), threadId, next);
  };

  const showThread = (threadId: string | null) => {
    if (untrack(renderedThreadId) !== threadId) {
      resetOlderPage();
    }
    setBehind(buffer.current?.behind ?? false);
    phase.show(threadId, buffer.current?.error ?? null);
    if (threadId !== buffer.consumedLanding?.threadId) buffer.consumedLanding = null;
    if (threadId) stage.commit(threadId);
  };

  const measure = (items: readonly TimelineItem[], threadId: string) => {
    options.preloadSenders?.(items, threadId);
    return view.measure(items, threadId);
  };

  const beginSession = (
    threadId: string,
    state: "creating" | "subscribing" | "ready",
  ): LoadSession => {
    const next: LoadSession = {
      threadId,
      isCurrent: () => buffer.current === next,
      state,
      turnEpoch: 0,
      landing: "waiting",
      live: false,
      error: null,
      behind: false,
    };
    buffer.current = next;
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

  const savePage = (session: LoadSession, visible: TimelineItem[]) =>
    cacheTimeline(
      session.threadId,
      {
        items: fullCachedItems(visible),
        olderCursor: history.olderCursor,
        hasOlder: history.hasNetworkOlder,
        expandedOlder: history.expandedOlder,
        confirmedEpoch: history.confirmedEpoch,
        confirmedMaxSeq: history.confirmedMaxSeq,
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

  const preserveReadingPosition = (update: () => void) => {
    if (!view.isStuck() && view.holdReadingAnchor) view.holdReadingAnchor(update);
    else update();
  };

  const buffer = {
    current: null as LoadSession | null,
    consumedLanding: null as ReturnType<typeof landing>,
    pendingLive: [] as PendingLiveEntry[],
    connDrops: 0,
    droppedAt: initialConnection === "connected" ? null : performance.now(),
    initialConnection,
    options,
    stage,
    targetId,
    landing,
    items,
    setItems,
    phase,
    request,
    olderPage,
    setOlderPage,
    behind,
    setBehind,
    history,
    clearHistory: () => Object.assign(history, emptyHistory()),
    fullCachedItems,
    resetOlderPage,
    confirmOptimistic,
    showThread,
    measure,
    beginSession,
    setSessionError,
    setSessionBehind,
    savePage,
    commitItems,
    preserveReadingPosition,
  };
  return buffer;
}
