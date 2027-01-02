import { createMemo, untrack } from "solid-js";
import type { Thread } from "../daemon/domain";
import { hasWaitingWork, type WaitingActivity } from "./waitingActivity";
import { t } from "../i18n/runtime";
import { hostIdFromKey } from "../daemon/hostRef";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import {
  createDelayedPending,
  PANE_LOADING_DELAY_MS,
  RECONNECT_NOTICE_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
} from "../pending";
import { createEnterPhase, createPresenceValue, PRESENCE_EXIT_MS } from "../motion/presence";
import type { StageGate } from "./stageSwitch";
import type { TimelineItem, TimelineOptimisticStore, UserImageRef } from "./timeline";
import type { TimelineSearch } from "./timelineSearch";
import { mergeOptimisticItems } from "./timelineReconcile";
import { createTimelineActivity } from "./timelineActivity";
import { createTimelineStatusArrival, createTopOverlayStack } from "./timelineEffects";
import {
  createTimelineSession,
  type TimelineSession,
  type TimelineSessionView,
} from "./timelineSession";
import {
  groupTimelineBlocks,
  lastReplyKey,
  createEmptyStatusSlotHold,
  createTurnFooterHold,
  reconcileTimelineBlocks,
  resolveWorkingSlotState,
  sameTurnFooterState,
  type TimelineBlock,
} from "./turns";
import type { WorkingStatus } from "./turnStatus";

interface PaneState {
  kind: "offline" | "loading" | "error" | "empty";
  text?: string;
}

export interface TimelineControllerProps {
  clientEpoch?: number;
  threadId: string | null;
  thread?: Thread | null;
  threads?: readonly Thread[];
  waitingActivity?: WaitingActivity | null;
  connState?: DaemonConnState;
  hostOffline?: string | null;
  bottomInset: number;
  suppressFloatingError?: boolean;
  creating?: boolean;
  creatingStatus?: WorkingStatus | null;
  creatingError?: string | null;
  onTurnStatusChange?: (status: Thread["status"]) => void;
  onReadyChange?: ((threadId: string | null) => void) | undefined;
  searchOpen: boolean;
  topOverlays?: ReturnType<typeof createTopOverlayStack>;
  refresh: { threadId: string } | null;
  historyDiverged: boolean;
  onDismissHistoryDiverged: () => void;
  scrollLabel?: string;
  stage?: StageGate;
}

interface ControllerOptimisticStore extends TimelineOptimisticStore {
  messagesFor: (id: string | null) => ReturnType<TimelineOptimisticStore["messagesFor"]>;
  isStarting: (id: string) => boolean;
  imagePreviewsFor: (id: string) => readonly UserImageRef[] | undefined;
}

interface TimelineBindings {
  client: () => RoutedRenDaemonClient | null;
  view: TimelineSessionView;
  embedded: boolean;
  optimistic: () => ControllerOptimisticStore | undefined;
  promptStatus: () => string | null;
  preloadSenders: (items: readonly TimelineItem[], threadId: string) => void;
  createItems: (
    renderedThread: () => Thread | null,
    displayedItems: () => TimelineItem[],
  ) => () => readonly TimelineItem[];
  createViews: (
    session: TimelineSession,
    displayedItems: () => TimelineItem[],
    blocks: () => TimelineBlock[],
    replyKey: () => string | null,
  ) => {
    atBottom: () => boolean;
    searchView: {
      search: TimelineSearch;
      barRef: (el: HTMLElement) => void;
      isActiveRow: (key: string) => boolean;
    };
  };
  jumpTarget: () => "reply" | "latest" | null;
}

export function createTimelineController(
  props: TimelineControllerProps,
  bindings: TimelineBindings,
) {
  const { promptStatus, optimistic, preloadSenders, view } = bindings;
  const session = createTimelineSession({
    client: bindings.client,
    preloadSenders,
    clientEpoch: () => props.clientEpoch,
    threadId: () => props.threadId,
    creating: () => Boolean(props.creating),
    connState: () => props.connState,
    threadStatus: () => props.thread?.status,
    refresh: () => props.refresh,
    optimistic,
    onTurnStatusChange: (status) => props.onTurnStatusChange?.(status),
    onReadyChange: (threadId) => props.onReadyChange?.(threadId),
    onLiveMessages: () => searchView.search.refreshLive(),
    stage: untrack(() => props.stage),
    view,
  });
  const { items, renderedThreadId, switching, leaving, ready, loading, loadError } = session;
  const holdsShown = createMemo(
    () => !leaving() && (switching() || Boolean(props.stage?.holding())),
  );
  const shownThreadKey = createMemo<string | null>((prev = null) =>
    holdsShown() ? prev : props.threadId,
  );

  const displayedItems = createMemo<TimelineItem[]>(() =>
    mergeOptimisticItems(items(), optimistic()?.messagesFor(renderedThreadId()) ?? [], (msgId) =>
      optimistic()?.imagePreviewsFor(msgId),
    ),
  );

  const renderedThread = createMemo(
    () =>
      props.threads?.find((thread) => thread.id === renderedThreadId()) ??
      (props.thread?.id === renderedThreadId() ? props.thread : null),
  );
  const timelineItems = bindings.createItems(renderedThread, displayedItems);
  const isActiveView = () => renderedThreadId() === props.threadId && !switching();
  const blocks = createMemo<TimelineBlock[]>((prev = []) =>
    reconcileTimelineBlocks(prev, groupTimelineBlocks(timelineItems())),
  );

  const replyKey = createMemo(() => lastReplyKey(blocks()));

  const { atBottom, searchView } = bindings.createViews(session, displayedItems, blocks, replyKey);
  const renderedCwd = createMemo(() => renderedThread()?.cwd ?? null);
  const connState = () => props.connState ?? "connected";
  const showDropped = createDelayedPending(
    () => connState() === "reconnecting",
    RECONNECT_NOTICE_DELAY_MS,
  );
  const shownConnState = createMemo<DaemonConnState>(() =>
    connState() === "reconnecting" && !showDropped() ? "connected" : connState(),
  );
  const hasPendingForRendered = () =>
    !switching() && (optimistic()?.messagesFor(renderedThreadId()) ?? []).length > 0;

  const columnVisible = () => ready() || hasPendingForRendered();
  const activity = createTimelineActivity({
    isActiveView,
    renderedThreadId,
    clockResets: session.clockResets,
    creating: () => Boolean(props.creating),
    handoffPending: session.handoffPending,
    creatingError: () => props.creatingError,
    creatingStatus: () => props.creatingStatus,
    threadStatus: () => props.thread?.status,
    turnStartedAt: () => props.thread?.activeTurn?.startedAt,
    promptStatus,
    waitingActivity: () => props.waitingActivity,
    streamBusy: session.streamBusy,
    streamingItemKey: session.streamingItemKey,
    liveTurnStartMs: session.liveTurnStartMs,
    turnFloor: session.turnFloor,
    turnCompletions: session.turnCompletions,
    isStarting: (threadId) => Boolean(optimistic()?.isStarting(threadId)),
    displayedItems,
    columnVisible,
  });
  const { working, showWorking } = activity;

  const liveStatusAnnouncement = () => {
    if (!columnVisible() || !showWorking()) return "";
    return activity.rowLabel();
  };

  const footerHold = createTurnFooterHold();
  const turnFooter = createMemo(
    () =>
      footerHold(blocks(), {
        working: working(),
        streamingKey: activity.streamingKey(),
        scope: renderedThreadId(),
      }),
    { equals: sameTurnFooterState },
  );
  const hasRealWaiting = createMemo(() => hasWaitingWork(activity.waiting()));
  const emptyStatusHold = createEmptyStatusSlotHold();
  const holdEmptyStatus = createMemo(() =>
    emptyStatusHold({
      scope: renderedThreadId(),
      working: working(),
      showWorking: showWorking(),
      footerHeld: turnFooter().held,
      hasWaiting: hasRealWaiting(),
      tailKey: blocks().at(-1)?.key ?? null,
    }),
  );
  const workingSlotState = createMemo(() =>
    resolveWorkingSlotState({
      showWorking: showWorking(),
      footerHeld: turnFooter().held,
      footerReserved: turnFooter().reserved,
      hasWaiting: hasRealWaiting(),
      holdEmptyStatus: holdEmptyStatus(),
    }),
  );

  const handoff = createMemo(() => Boolean(props.creating && !props.creatingError));
  const statusArrival = createTimelineStatusArrival({
    renderedThreadId,
    columnVisible,
    handoff,
    working,
    switching,
    hydratingSnapshot: session.hydratingSnapshot,
    replyHandoff: activity.replyHandoff,
  });
  const loadingSlow = createDelayedPending(() => switching() || loading(), PANE_LOADING_DELAY_MS);
  const loadingStalled = createDelayedPending(
    () => switching() || loading(),
    SLOW_LOADING_DELAY_MS,
  );
  const olderSlow = createDelayedPending(() => session.loadingOlder());
  const isThreadEmpty = () =>
    ready() &&
    !loading() &&
    !switching() &&
    !loadError() &&
    !props.hostOffline &&
    Boolean(renderedThreadId()) &&
    !session.hasOlder() &&
    blocks().length === 0 &&
    !showWorking();
  const activeError = () => (props.creatingError || props.hostOffline ? null : loadError());
  const paneState = createMemo<PaneState | null>((prev = null) => {
    if (holdsShown()) return prev;
    const empty = displayedItems().length === 0;
    if (props.hostOffline) return empty ? { kind: "offline", text: props.hostOffline } : null;
    if (loading() && empty) return { kind: "loading" };
    const error = activeError();
    if (empty && error) return { kind: "error", text: error };
    return isThreadEmpty() ? { kind: "empty" } : null;
  });
  const retry = () => {
    if (!holdsShown()) session.reload();
  };
  const dismissDiverged = () => {
    if (!holdsShown()) props.onDismissHistoryDiverged();
  };
  const paneText = (kind: PaneState["kind"]) => {
    const pane = paneState();
    return pane?.kind === kind ? (pane.text ?? "") : null;
  };
  const canFloatNotice = createMemo(
    () => !props.suppressFloatingError && displayedItems().length > 0,
  );
  const floatingError = createMemo<string | null>((prev = null) =>
    holdsShown() ? prev : (canFloatNotice() && !leaving() && activeError()) || null,
  );
  const showsDiverged = createMemo<boolean>((prev = false) =>
    holdsShown()
      ? prev
      : canFloatNotice() && props.historyDiverged && isActiveView() && !activeError(),
  );
  const errorPresence = createPresenceValue(floatingError, PRESENCE_EXIT_MS, shownThreadKey);
  const divergedPresence = createPresenceValue(
    () => showsDiverged() || null,
    PRESENCE_EXIT_MS,
    shownThreadKey,
  );
  const floatingNoticeOpen = createMemo(
    () => errorPresence.value() !== null || divergedPresence.value() !== null,
  );
  const jumpTarget = createMemo(() => {
    if (!ready() || leaving() || paneState()) return null;
    const target = bindings.jumpTarget();
    return target === "reply" && !replyKey() ? null : target;
  });
  const jumpBtnPresence = createPresenceValue(jumpTarget, PRESENCE_EXIT_MS, shownThreadKey);
  const jumpMounted = createMemo(() => jumpBtnPresence.value() !== null);
  const jumpToReply = createMemo(() => jumpBtnPresence.value() === "reply");
  const jumpLabel = createMemo(() =>
    jumpToReply() ? t("timeline.state.topOfLastReply") : t("timeline.state.scrollToLatest"),
  );
  const jumpEntered = createEnterPhase({
    mounted: jumpMounted,
    visible: jumpBtnPresence.visible,
    immediate: () => false,
  });

  const hostId = createMemo(() => hostIdFromKey(renderedThreadId() ?? shownThreadKey()));
  const topOverlays = untrack(() => props.topOverlays) ?? createTopOverlayStack();
  const { embedded } = bindings;
  const canvasTopInset = createMemo(() => {
    if (embedded) return undefined;
    return props.searchOpen ? "calc(var(--bar-inset, 0px) + 52px)" : "var(--bar-inset, 0px)";
  });
  const scrollLabel = createMemo(() => props.scrollLabel ?? t("timeline.scroll.defaultLabel"));
  const scrollPaddingTop = createMemo(() => {
    const base = embedded
      ? "var(--space-4)"
      : props.searchOpen
        ? "calc(var(--space-4) + var(--bar-inset, 0px) + 52px)"
        : "calc(var(--space-4) + var(--bar-inset, 0px))";
    return topOverlays.height()
      ? `max(${base}, calc(var(--timeline-notice-inset) + var(--space-4)))`
      : base;
  });
  const baseClearance = createMemo(() =>
    embedded
      ? props.bottomInset > 0
        ? `calc(${props.bottomInset}px + var(--timeline-tail-gap) + var(--peek-safe-bottom, 0px))`
        : "calc(var(--timeline-tail-gap) + var(--peek-safe-bottom, 0px))"
      : `max(84px, calc(${props.bottomInset}px + var(--timeline-tail-gap) - var(--composer-lift, 0px)))`,
  );
  const jumpBtnBottom = createMemo(() =>
    embedded
      ? props.bottomInset > 0
        ? `calc(${props.bottomInset}px + var(--space-4) + var(--peek-safe-bottom, 0px))`
        : "calc(var(--space-4) + var(--peek-safe-bottom, 0px))"
      : `max(96px, calc(${props.bottomInset}px + var(--space-4) - var(--composer-drop, 0px)))`,
  );
  const buttonClearance = createMemo(
    () => `max(${baseClearance()}, calc(${jumpBtnBottom()} + 36px + var(--space-2)))`,
  );
  const scrollPaddingBottom = createMemo(() =>
    jumpTarget() ? buttonClearance() : baseClearance(),
  );
  const focusTop = createMemo(() => {
    if (embedded) return undefined;
    const base = props.searchOpen
      ? "calc(var(--timeline-focus-top, var(--space-2)) + 52px)"
      : "var(--timeline-focus-top, var(--space-2))";
    return topOverlays.height()
      ? `max(${base}, calc(var(--timeline-notice-inset) + var(--space-2)))`
      : base;
  });
  const focusBottom = createMemo(() =>
    embedded
      ? undefined
      : `max(var(--space-2), calc(${props.bottomInset}px - var(--composer-drop, 0px) + var(--space-2)))`,
  );

  return {
    session,
    atBottom,
    searchView,
    renderedThread,
    renderedCwd,
    displayedItems,
    timelineItems,
    blocks,
    replyKey,
    isActiveView,
    columnVisible,
    connState,
    shownConnState,
    activity,
    liveStatusAnnouncement,
    turnFooter,
    workingSlotState,
    handoff,
    statusArrival,
    loadingSlow,
    loadingStalled,
    olderSlow,
    paneState,
    paneText,
    retry,
    dismissDiverged,
    errorPresence,
    divergedPresence,
    floatingNoticeOpen,
    jumpBtnPresence,
    jumpMounted,
    jumpToReply,
    jumpLabel,
    jumpEntered,
    hostId,
    topOverlays,
    canvasTopInset,
    scrollLabel,
    scrollPaddingTop,
    baseClearance,
    jumpBtnBottom,
    buttonClearance,
    scrollPaddingBottom,
    focusTop,
    focusBottom,
  };
}
