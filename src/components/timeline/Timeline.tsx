import type { JSX } from "@solidjs/web";
import {
  createMemo,
  onCleanup,
  onSettled,
  Show,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import ArrowDown from "@lucide/solid/icons/arrow-down";
import ArrowUpToLine from "@lucide/solid/icons/arrow-up-to-line";
import WifiOff from "@lucide/solid/icons/wifi-off";
import { hasWaitingWork, type WaitingActivity } from "../../lib/timeline/waitingActivity";
import { t } from "../../lib/i18n/runtime";
import {
  API_KEY_SPANS_LABEL,
  apiKeySwitchItems,
  insertApiKeyDividers,
  parseApiKeySpans,
} from "../../lib/usage/apiKeyFallback";
import type { SentMessage } from "../../lib/composer/composerDrafts";
import { senderLookup } from "../../lib/threads/senderLookup";
import { hostIdFromKey, PrimaryHostContext } from "../../lib/daemon/hostRef";
import { DEFAULT_PR_WATCH, PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { SwarmContext } from "../../lib/swarm/swarmStore";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { addFlightPart } from "../../lib/platform/keyboardFlight";
import { prefersReducedMotion } from "../../lib/platform/media";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import type { SkillCache } from "../../lib/composer/skills";
import {
  createDelayedPending,
  PANE_LOADING_DELAY_MS,
  RECONNECT_NOTICE_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
} from "../../lib/pending";
import { createEnterPhase, createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { distanceFromBottom } from "../../lib/motion/scrollAnchor";
import { findLatestReply, type LatestReply } from "../../lib/settings/promptPredictions";
import { createPromptHistory, type ReadSentPrompts } from "../../lib/composer/promptRecall";
import { promptStatusLabel } from "../../lib/composer/prompts";
import {
  availableRewindModes,
  forkBlockedReason,
  rewindBlockedReason,
  rewoundMessage,
  type ForkBoundary,
  type RewindMode,
} from "../../lib/threads/threadActions";
import type { StageGate } from "../../lib/timeline/stageSwitch";
import {
  insertForkOriginDividers,
  type TimelineItem,
  type UserItem,
} from "../../lib/timeline/timeline";
import { readCachedTimeline } from "../../lib/timeline/timelineCache";
import { mergeOptimisticItems } from "../../lib/timeline/timelineReconcile";
import { createTimelineActivity } from "../../lib/timeline/timelineActivity";
import {
  createReplyClearance,
  createTimelineStatusArrival,
  createTopOverlayStack,
} from "../../lib/timeline/timelineEffects";
import { createTimelineSession } from "../../lib/timeline/timelineSession";
import {
  groupTimelineBlocks,
  lastReplyKey,
  createEmptyStatusSlotHold,
  createTurnFooterHold,
  reconcileTimelineBlocks,
  resolveWorkingSlotState,
  sameTurnFooterState,
  type TimelineBlock,
} from "../../lib/timeline/turns";
import type { WorkingStatus } from "../../lib/timeline/turnStatus";
import { Button } from "../ui/Button";
import { NoticeDismiss } from "../ui/Callout";
import { ErrorBanner, FloatingNotice, NoticeAction } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import { RewindDialog, type RewindTarget } from "./RewindDialog";
import type { WaitingActions } from "./StatusRow";
import type { ReviewTurn } from "./TurnDiffStrip";
import { TimelineBlocks } from "./TimelineBlocks";
import { TimelineSearchBar } from "./TimelineSearchBar";
import { createTimelineSearchView } from "./timelineSearchView";
import { createTimelineViewport } from "./timelineViewport";
import { ownedRef } from "../../lib/ownedRef";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "./Timeline.module.css";

export interface TimelineHandle {
  focusSearch: () => void;
  readSentPrompts: ReadSentPrompts;
  forwardWheel: (e: WheelEvent) => void;
  atBottom: Accessor<boolean>;
  floatingNoticeOpen: Accessor<boolean>;
  offlinePaneOpen: Accessor<boolean>;
  latestReply: Accessor<LatestReply | null>;
}

interface PaneState {
  kind: "offline" | "loading" | "error" | "empty";
  text?: string;
}

interface TimelineProps {
  client: RoutedRenDaemonClient | null;
  clientEpoch?: number;
  threadId: string | null;
  thread?: RenAgent | null;
  threads?: readonly RenAgent[];
  skillCache?: SkillCache;
  waitingActivity?: WaitingActivity | null;
  waitingActions?: WaitingActions;
  connState?: DaemonConnState;
  hostOffline?: string | null;
  onOpenHosts?: (opener: HTMLElement) => void;
  bottomInset: number;
  suppressFloatingError?: boolean;
  creating?: boolean;
  creatingStatus?: WorkingStatus | null;
  creatingError?: string | null;
  onRetryCreate?: () => void;
  onDismissCreate?: () => void;
  optimistic?: OptimisticStore | undefined;
  onTurnStatusChange?: (status: RenAgent["status"]) => void;
  onReadyChange?: ((threadId: string | null) => void) | undefined;
  onBeforeCachedWrite?: () => void;
  searchOpen: boolean;
  topOverlays?: ReturnType<typeof createTopOverlayStack>;
  searchMotion?: "none" | undefined;
  onCloseSearch: () => void;
  handleRef?: ((handle: TimelineHandle | null) => void) | undefined;
  scrollRef?: (scrollEl: HTMLDivElement, contentEl: HTMLDivElement) => void;
  isMobile: boolean;
  refresh: { threadId: string } | null;
  historyDiverged: boolean;
  onDismissHistoryDiverged: () => void;
  onRewind: (threadId: string, messageId: string, mode: RewindMode) => Promise<void>;
  onRewound?: (threadId: string, message: SentMessage) => void;
  onReview?: ReviewTurn | undefined;
  onFork: (threadId: string, boundary: ForkBoundary) => Promise<void>;
  onOpenHarnesses?: (harnessId: string | null, opener: HTMLElement) => void;
  onSignInHarness?: (harnessId: string, opener: HTMLElement) => void;
  canSignInHarness?: (harnessId: string) => boolean;
  embedded?: boolean | undefined;
  scrollLabel?: string;
  stage?: StageGate;
  offstage?: boolean;
  tail?: (threadId: string, items: () => readonly TimelineItem[]) => JSX.Element;
}

export function Timeline(props: TimelineProps) {
  const [rewindTarget, setRewindTarget] = createKeyedSignal<RewindTarget | null, string | null>(
    () => props.threadId,
    () => null,
  );
  let wrapEl: HTMLDivElement | undefined;
  let scrollEl: HTMLDivElement | undefined;
  let columnEl: HTMLDivElement | undefined;
  let clearanceEl: HTMLDivElement | undefined;
  let jumpEl: HTMLButtonElement | undefined;
  const liveJumpEl = () => (jumpEl?.isConnected ? jumpEl : null);
  const embedded = untrack(() => Boolean(props.embedded));
  if (!embedded) {
    onCleanup(
      addFlightPart({
        el: liveJumpEl,
        y: () => liveJumpEl()?.getBoundingClientRect().bottom ?? null,
      }),
    );
  }

  const promptStatus = () => promptStatusLabel(props.thread?.pendingPermissions);

  const client = createMemo(() => props.client);
  const threadId = createMemo(() => props.threadId);
  const swarms = useContext(SwarmContext);
  const workflows = useContext(WorkflowContext);
  const prWatch = useContext(PrWatchContext);
  const viewport = createTimelineViewport({
    readFileFor: (id) => (id === threadId() ? (client()?.readFile ?? null) : null),
    plugins: {
      swarmPending: swarms ? (hostId) => swarms.pending(hostId) : undefined,
      workflowPending: (hostId) => Boolean(workflows.store()?.pending(hostId)),
      prWatchPending:
        prWatch !== DEFAULT_PR_WATCH
          ? (hostId) => {
              if (!client()) return false;
              const store = prWatch();
              return !store || store.pending(hostId);
            }
          : undefined,
    },
    scrollEl: () => scrollEl,
    columnEl: () => columnEl,
    replyKey: () => replyKey(),
    ready: () => untrack(session.ready),
    beforeWrite: () => props.onBeforeCachedWrite?.(),
    embedded,
  });

  const primaryHostId = useContext(PrimaryHostContext);
  const threads = createMemo(() => props.threads ?? []);
  const optimistic = createMemo(() => props.optimistic);
  const session = createTimelineSession({
    client,
    preloadSenders: (items, threadId) => {
      const current = client();
      if (current) senderLookup.preload(current, items, threadId, primaryHostId(), threads());
    },
    clientEpoch: () => props.clientEpoch,
    threadId,
    creating: () => Boolean(props.creating),
    connState: () => props.connState,
    threadStatus: () => props.thread?.status,
    refresh: () => props.refresh,
    optimistic,
    onTurnStatusChange: (status) => props.onTurnStatusChange?.(status),
    onReadyChange: (threadId) => props.onReadyChange?.(threadId),
    onLiveMessages: () => searchView.search.refreshLive(),
    stage: untrack(() => props.stage),
    view: viewport.sessionView,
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

  const searchOpen = createMemo(() => props.searchOpen);
  const atBottom = viewport.bind(session, {
    threadId,
    creating: () => Boolean(props.creating),
    optimistic,
    displayedItems,
    bottomInset: () => props.bottomInset,
    promptOpen: () => promptStatus() !== null,
    searchOpen,
  });

  const renderedThread = createMemo(
    () =>
      props.threads?.find((thread) => thread.id === renderedThreadId()) ??
      (props.thread?.id === renderedThreadId() ? props.thread : null),
  );
  const apiKeyLabels = createMemo(() => renderedThread()?.labels, {
    equals: (a, b) => a?.[API_KEY_SPANS_LABEL] === b?.[API_KEY_SPANS_LABEL],
  });
  const apiKeyDividers = createMemo(() => apiKeySwitchItems(parseApiKeySpans(apiKeyLabels())));
  const timelineItems = createMemo(() =>
    insertForkOriginDividers(insertApiKeyDividers(displayedItems(), apiKeyDividers())),
  );

  const isActiveView = () => renderedThreadId() === props.threadId && !switching();
  const blocks = createMemo<TimelineBlock[]>((prev = []) =>
    reconcileTimelineBlocks(prev, groupTimelineBlocks(timelineItems())),
  );

  const replyKey = createMemo(() => lastReplyKey(blocks()));

  const searchView = createTimelineSearchView({
    scrollEl: () => scrollEl,
    columnEl: () => columnEl,
    items,
    blocks,
    historyVersion: session.historyVersion,
    threadId,
    open: searchOpen,
    bottomInset: () => props.bottomInset,
    search: (threadId, query, cursor) =>
      props.client
        ? props.client.searchAgentTimeline({
            agentId: threadId,
            query,
            ...(cursor !== undefined ? { cursor } : {}),
          })
        : Promise.reject(new Error(t("timeline.state.disconnected"))),
    session,
    anchor: viewport,
  });

  const renderedCwd = createMemo(() => renderedThread()?.cwd ?? null);
  const renderedSkills = createMemo(() => {
    const thread = renderedThread();
    return (thread && props.skillCache?.forThread(thread)) || null;
  });
  const rewindModes = createMemo(() => availableRewindModes(renderedThread()?.capabilities), {
    equals: (a, b) => a.length === b.length && a.every((mode, i) => mode === b[i]),
  });
  const connState = () => props.connState ?? "connected";
  const showDropped = createDelayedPending(
    () => connState() === "reconnecting",
    RECONNECT_NOTICE_DELAY_MS,
  );
  const shownConnState = createMemo<DaemonConnState>(() =>
    connState() === "reconnecting" && !showDropped() ? "connected" : connState(),
  );
  const rewindBlockedAt = (state: DaemonConnState) =>
    rewindBlockedReason(state, activity.working(), loadError() !== null);

  const openRewind = (item: UserItem, preview: string) => {
    const threadId = renderedThreadId();
    const messageId = item.messageId;
    if (!threadId || !messageId || !isActiveView()) return;
    setRewindTarget({ threadId, messageId, item, preview, modes: rewindModes() });
  };

  const rewind = async (target: RewindTarget, mode: RewindMode) => {
    await props.onRewind(target.threadId, target.messageId, mode);
    session.reloadIfUnsubscribed(target.threadId);
    const message = rewoundMessage(target.item, mode);
    if (message) props.onRewound?.(target.threadId, message);
  };

  const forkFrom = async (boundary: ForkBoundary) => {
    const blocked = forkBlockedReason(connState(), false);
    if (blocked) throw new Error(blocked);
    const threadId = renderedThreadId();
    if (threadId && isActiveView()) await props.onFork(threadId, boundary);
  };

  const hasPendingForRendered = () =>
    !switching() && (optimistic()?.messagesFor(renderedThreadId()) ?? []).length > 0;

  const columnVisible = () => ready() || hasPendingForRendered();
  const columnClass = () => {
    if (!columnVisible()) return props.offstage ? styles.columnReady : styles.columnHidden;
    if (leaving()) return styles.columnLeaving;
    return switching() ? styles.columnSwitching : styles.columnReady;
  };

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
  const arrivalFor = (block: TimelineBlock) => {
    const motion = viewport.arrivalFor(block);
    return motion === "lift" &&
      block.kind === "item" &&
      block.item.type === "user_message" &&
      handoff()
      ? "handoff"
      : motion;
  };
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
  const latestReply = createMemo<LatestReply | null>(() => {
    if (embedded) return null;
    const id = renderedThreadId();
    if (!id || id !== props.threadId || switching() || !ready() || working()) return null;
    return findLatestReply(id, displayedItems());
  });
  const jumpTarget = createMemo(() => {
    if (!ready() || leaving() || paneState()) return null;
    const target = viewport.jumpTarget();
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

  const readSentPrompts = createPromptHistory((threadId) =>
    untrack(() => {
      if (props.threadId !== threadId || switching()) return null;
      if (!props.client) {
        const cached = readCachedTimeline(threadId)?.items ?? [];
        return session.promptSource(
          mergeOptimisticItems(cached, optimistic()?.messagesFor(threadId) ?? []),
        );
      }
      if (renderedThreadId() !== threadId) return null;
      return session.promptSource(displayedItems());
    }),
  );

  let focusSearch: (() => void) | undefined;
  onSettled(() => {
    props.handleRef?.({
      focusSearch: () => focusSearch?.(),
      readSentPrompts,
      forwardWheel: viewport.forwardWheel,
      atBottom,
      floatingNoticeOpen,
      offlinePaneOpen: () => paneState()?.kind === "offline",
      latestReply,
    });
    return () => props.handleRef?.(null);
  });

  onSettled(() => (scrollEl && columnEl ? props.scrollRef?.(scrollEl, columnEl) : undefined));
  const topOverlays = untrack(() => props.topOverlays) ?? createTopOverlayStack();
  const observeSearch = topOverlays.createObserver(searchOpen);
  bindObserver(topOverlays.height, (height) => {
    const wrap = wrapEl;
    const scroll = scrollEl;
    if (!wrap || !scroll) return;
    const apply = () => wrap.style.setProperty("--timeline-notice-height", `${height}px`);
    const view = viewport.sessionView;
    if (scroll.scrollTop <= 0) apply();
    else if (!view.isStuck() && view.holdReadingAnchor)
      view.holdReadingAnchor(apply, { flush: false });
    else {
      const before = scroll.scrollHeight;
      const atBottom = distanceFromBottom(scroll) <= 2;
      apply();
      if (scroll.scrollHeight === before) return;
      if (atBottom) view.write();
      else view.sync();
    }
  });

  const hostId = createMemo(() => hostIdFromKey(renderedThreadId() ?? shownThreadKey()));
  const stateClass = embedded ? styles.embeddedState : undefined;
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
  const reserveReply = createReplyClearance(
    replyKey,
    () => [topOverlays.height(), searchOpen()],
    () => scrollEl,
    () => columnEl,
    () => clearanceEl,
    viewport.replyTop,
  );
  const buttonClearance = createMemo(
    () => `max(${baseClearance()}, calc(${jumpBtnBottom()} + 36px + var(--space-2)))`,
  );
  const scrollPaddingBottom = createMemo(() =>
    jumpTarget() ? buttonClearance() : baseClearance(),
  );
  bindObserver(reserveReply, () => viewport.sessionView.sync());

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

  return (
    <div
      ref={(el) => {
        wrapEl = el;
      }}
      class={styles.wrap}
      style={{
        "--timeline-focus-top-resolved": focusTop(),
        "--timeline-focus-bottom": focusBottom(),
        "--timeline-notice-limit": `${props.bottomInset + 48}px`,
      }}
      data-embedded={embedded ? "" : undefined}
      data-offstage={props.offstage ? "" : undefined}
      data-context-scope=""
      data-host-id={hostId() ?? ""}
    >
      <div class={styles.srOnly} aria-live="polite" aria-atomic="true">
        {liveStatusAnnouncement()}
      </div>
      <Show when={paneText("offline")}>
        {(offline) => (
          <MessagePane
            canvas={!embedded}
            class={stateClass}
            topInset={canvasTopInset()}
            bottomInset={props.bottomInset}
            icon={<WifiOff size={18} strokeWidth={1.85} aria-hidden="true" />}
            title={offline()}
            detail={t("timeline.state.offlineDetail")}
          >
            <Show when={props.onOpenHosts}>
              {(open) => (
                <PaneAction onClick={(event) => open()(event.currentTarget)}>
                  {t("chrome.notice.openHosts")}
                </PaneAction>
              )}
            </Show>
          </MessagePane>
        )}
      </Show>

      <Show when={paneState()?.kind === "loading"}>
        <LoadingPane
          canvas={!embedded}
          class={stateClass}
          topInset={canvasTopInset()}
          bottomInset={props.bottomInset}
          shown={loadingSlow()}
          slow={loadingStalled()}
          label={t("threads.link.loading")}
        />
      </Show>

      <Show when={paneText("error")}>
        {(msg) => (
          <MessagePane
            canvas={!embedded}
            class={stateClass}
            topInset={canvasTopInset()}
            bottomInset={props.bottomInset}
            error
            title={t("timeline.state.loadErrorTitle")}
            detail={msg()}
          >
            <PaneAction onClick={retry}>{t("timeline.state.retry")}</PaneAction>
          </MessagePane>
        )}
      </Show>

      <Show when={paneState()?.kind === "empty"}>
        <MessagePane
          canvas={!embedded}
          class={stateClass}
          topInset={canvasTopInset()}
          bottomInset={props.bottomInset}
          title={t("timeline.state.emptyTitle")}
        />
      </Show>

      <div class={styles.overlayLayer}>
        <Show when={errorPresence.value()}>
          {(msg) => (
            <div ref={topOverlays.createObserver(errorPresence.visible)} class={styles.noticeWrap}>
              <FloatingNotice
                danger
                state={errorPresence.visible() ? "open" : "closed"}
                animated={errorPresence.animated()}
                inert={errorPresence.exiting()}
                action={
                  <NoticeAction danger onClick={retry}>
                    {t("timeline.state.retry")}
                  </NoticeAction>
                }
              >
                {msg()}
              </FloatingNotice>
            </div>
          )}
        </Show>

        <Show when={divergedPresence.value()}>
          <div ref={topOverlays.createObserver(divergedPresence.visible)} class={styles.noticeWrap}>
            <FloatingNotice
              state={divergedPresence.visible() ? "open" : "closed"}
              animated={divergedPresence.animated()}
              inert={divergedPresence.exiting()}
              onDismiss={dismissDiverged}
              action={
                <NoticeDismiss
                  aria-label={t("timeline.state.dismissNotice")}
                  onClick={(e) =>
                    dismissFloatingNotice(e, dismissDiverged, (scope) => {
                      focusFirstAvailable(
                        [findNextNoticeAction(scope), findComposerInput(scope), scrollEl],
                        { reveal: true },
                      );
                    })
                  }
                />
              }
            >
              {t("timeline.state.historyDiverged")}
            </FloatingNotice>
          </div>
        </Show>

        <TimelineSearchBar
          open={props.searchOpen}
          motion={props.searchMotion}
          search={searchView.search}
          onClose={props.onCloseSearch}
          barRef={(el) => {
            searchView.barRef(el);
            observeSearch(el);
          }}
          focusRef={(focus) => (focusSearch = focus)}
          scrollEl={() => scrollEl}
          bottomInset={() => props.bottomInset}
        />
      </div>

      <div
        class={`${styles.scroll} ${!viewport.stickToBottom() ? styles.scrollAnchored : ""}`}
        style={{
          "scroll-padding-top": scrollPaddingTop(),
          "scroll-padding-bottom": scrollPaddingBottom(),
        }}
        tabindex={0}
        role="region"
        aria-label={scrollLabel()}
        data-timeline-scroll=""
        ref={(el) => {
          scrollEl = el;
        }}
      >
        <div
          ref={(el) => {
            columnEl = el;
          }}
          class={`${styles.column} ${columnClass()}`}
          data-handoff={handoff() ? "" : undefined}
          inert={switching()}
        >
          <Show when={session.hasOlder() && ready()}>
            <div class={styles.loadOlderRow}>
              <Show
                when={!session.loadingOlder() && session.olderError()}
                fallback={
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={session.loadingOlder()}
                    pending={olderSlow()}
                    onClick={() => void session.loadOlder()}
                  >
                    {t("timeline.state.loadEarlier")}
                  </Button>
                }
              >
                <ErrorBanner
                  class={styles.loadOlderError}
                  title={t("timeline.state.loadEarlierError")}
                  message={session.olderError()}
                  action={t("timeline.state.retry")}
                  onAction={() => void session.loadOlder()}
                />
              </Show>
            </div>
          </Show>

          <TimelineBlocks
            blocks={blocks()}
            renderedId={renderedThreadId()}
            draftThreadId={embedded ? null : renderedThreadId()}
            cwd={renderedCwd()}
            working={working()}
            showWorking={showWorking()}
            streamingKey={activity.streamingKey()}
            footerHeldKey={turnFooter().held}
            footerReservedKey={turnFooter().reserved}
            statusLabel={activity.rowLabel()}
            promptStatus={activity.promptStatus()}
            turnStartMs={activity.turnStartMs()}
            statusArrival={statusArrival}
            todos={activity.todos()}
            waitingActivity={activity.tailWaiting()}
            waitingActions={props.waitingActions}
            hydrating={session.hydratingSnapshot()}
            isSearchActive={searchView.isActiveRow}
            holdToggle={viewport.holdToggle}
            arrivalFor={arrivalFor}
            client={props.client}
            clientThreadId={props.threadId}
            threads={props.threads}
            skills={renderedSkills()}
            connState={shownConnState()}
            connected={connState() === "connected"}
            rewindModes={rewindModes()}
            rewindBlocked={rewindBlockedAt(shownConnState())}
            onRewind={embedded ? undefined : openRewind}
            onReview={isActiveView() ? props.onReview : undefined}
            onFork={embedded ? undefined : forkFrom}
            onOpenHarnesses={embedded ? undefined : props.onOpenHarnesses}
            onSignInHarness={embedded ? undefined : props.onSignInHarness}
            canSignInHarness={embedded ? undefined : props.canSignInHarness}
          />

          <Show when={!embedded && props.tail && ready() && renderedThreadId()} keyed>
            {(id) => props.tail?.(id, timelineItems)}
          </Show>

          <ErrorBanner
            class={styles.createError}
            message={props.creatingError}
            action={t("timeline.state.retry")}
            onAction={() => props.onRetryCreate?.()}
            onDismiss={() => props.onDismissCreate?.()}
          />

          <div class={styles.workingSlot} data-slot={workingSlotState()} aria-hidden="true" />
        </div>
        <div
          ref={(el) => {
            clearanceEl = el;
          }}
          class={styles.clearance}
          style={{
            "--timeline-clearance": baseClearance(),
            "margin-bottom": reserveReply()
              ? `calc(${buttonClearance()} - var(--timeline-clearance))`
              : undefined,
          }}
          aria-hidden="true"
        />
      </div>

      <Show when={jumpMounted()}>
        <Button
          variant="secondary"
          ref={ownedRef((el) => {
            jumpEl = el;
            return glassSheen(el);
          })}
          class={styles.jumpBtn}
          data-timeline-jump=""
          data-state={jumpEntered() ? "open" : "closed"}
          tabindex={jumpBtnPresence.exiting() ? -1 : 0}
          style={{
            bottom: jumpBtnBottom(),
          }}
          onClick={(e) => {
            if (jumpBtnPresence.exiting()) return;
            const byKeyboard = isKeyboardActivation(e);
            if (jumpToReply()) viewport.revealTop(viewport.replyTop, !prefersReducedMotion());
            else viewport.glide(!prefersReducedMotion());
            if (byKeyboard) scrollEl?.focus({ preventScroll: true });
          }}
          aria-label={jumpLabel()}
          data-tooltip={jumpLabel()}
        >
          <Show when={jumpToReply()} fallback={<ArrowDown size={16} strokeWidth={1.85} />}>
            <ArrowUpToLine size={16} strokeWidth={1.85} />
          </Show>
        </Button>
      </Show>

      <Show when={!embedded}>
        <RewindDialog
          target={rewindTarget()}
          sheet={props.isMobile}
          blocked={rewindBlockedAt(connState())}
          onRewind={rewind}
          onClose={() => setRewindTarget(null)}
        />
      </Show>
    </div>
  );
}
