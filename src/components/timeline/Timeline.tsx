import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import ArrowDown from "lucide-solid/icons/arrow-down";
import WifiOff from "lucide-solid/icons/wifi-off";
import { hasWaitingWork, type WaitingActivity } from "../../lib/threads/activeWork";
import {
  API_KEY_SPANS_LABEL,
  apiKeySwitchItems,
  insertApiKeyDividers,
  parseApiKeySpans,
} from "../../lib/usage/apiKeyFallback";
import type { SentMessage } from "../../lib/composer/composerDrafts";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { createEnterPhase } from "../../lib/interaction/dialog";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { addFlightPart } from "../../lib/platform/keyboardFlight";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import type { SkillCache } from "../../lib/composer/skills";
import {
  createDelayedPending,
  PANE_LOADING_DELAY_MS,
  RECONNECT_NOTICE_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
} from "../../lib/pending";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { findLatestReply, type LatestReply } from "../../lib/settings/promptPredictions";
import { collectSentPrompts } from "../../lib/composer/promptRecall";
import { promptStatusLabel } from "../../lib/composer/prompts";
import {
  availableRewindModes,
  forkBlockedReason,
  rewindBlockedReason,
  rewoundMessage,
  type ForkBoundary,
  type RewindMode,
} from "../../lib/threads/threadActions";
import type { StageGate } from "../../lib/threads/stageSwitch";
import { buildThreadNameMap, sameThreadNames } from "../../lib/threads/threads";
import {
  collectConfirmedMessageIds,
  findMatchedOptimisticIds,
  mergeOptimisticItems,
  type TimelineItem,
} from "../../lib/timeline/timeline";
import { createTimelineActivity } from "../../lib/timeline/timelineActivity";
import { createTimelineSession } from "../../lib/timeline/timelineSession";
import {
  groupTimelineBlocks,
  createEmptyStatusSlotHold,
  createTurnFooterHold,
  reconcileTimelineBlocks,
  resolveWorkingSlotState,
  sameTurnFooterState,
  type TimelineBlock,
} from "../../lib/timeline/turns";
import { Button } from "../ui/Button";
import { NoticeDismiss } from "../ui/Callout";
import {
  ErrorBanner,
  FloatingNotice,
  LoadingPane,
  MessagePane,
  NoticeAction,
  PaneAction,
} from "../ui/States";
import { RewindDialog, type RewindTarget } from "./RewindDialog";
import { LinkPreview } from "../ui/LinkPreview";
import type { WaitingActions } from "./StatusRow";
import { TimelineBlocks } from "./TimelineBlocks";
import { TimelineSearchBar } from "./TimelineSearchBar";
import { createTimelineSearchView, measureTopOverlaysBottom } from "./timelineSearchView";
import { createTimelineViewport } from "./timelineViewport";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "./Timeline.module.css";

export interface TimelineHandle {
  focusSearch: () => void;
  readSentPrompts: (threadId: string) => readonly string[];
  forwardWheel: (e: WheelEvent) => void;
}

interface PaneState {
  kind: "offline" | "loading" | "error" | "empty";
  text?: string;
}

interface TimelineProps {
  client: RenDaemonClient | null;
  clientEpoch?: number;
  threadId: string | null;
  thread?: RenAgent | null;
  threads?: readonly RenAgent[];
  skillCache?: SkillCache;
  waitingActivity?: WaitingActivity | null;
  waitingActions?: WaitingActions;
  connState?: DaemonConnState;
  hostOffline?: string | null;
  bottomInset: number;
  suppressFloatingError?: boolean;
  onFloatingNoticeChange?: (shown: boolean) => void;
  creating?: boolean;
  creatingStatus?: string | null;
  creatingError?: string | null;
  onRetryCreate?: () => void;
  onDismissCreate?: () => void;
  optimistic?: OptimisticStore;
  onTurnStatusChange?: (status: RenAgent["status"]) => void;
  onReadyChange?: (threadId: string | null) => void;
  onBeforeCachedWrite?: () => void;
  onAtBottomChange?: (atBottom: boolean) => void;
  onLatestReplyChange?: (reply: LatestReply | null) => void;
  searchOpen: boolean;
  searchMotion?: "none";
  onCloseSearch: () => void;
  handleRef?: (handle: TimelineHandle | null) => void;
  scrollRef?: (scrollEl: HTMLDivElement, contentEl: HTMLDivElement) => void;
  isMobile: boolean;
  refresh: { threadId: string } | null;
  historyDiverged: boolean;
  onDismissHistoryDiverged: () => void;
  onRewind: (threadId: string, messageId: string, mode: RewindMode) => Promise<void>;
  onRewound?: (threadId: string, message: SentMessage) => void;
  onFork: (threadId: string, boundary: ForkBoundary) => Promise<void>;
  onOpenHarnesses?: (harnessId: string | null, opener: HTMLElement) => void;
  onSignInHarness?: (harnessId: string, opener: HTMLElement) => void;
  canSignInHarness?: (harnessId: string) => boolean;
  embedded?: boolean;
  scrollLabel?: string;
  stage?: StageGate;
  offstage?: boolean;
  tail?: (threadId: string, items: () => readonly TimelineItem[]) => JSX.Element;
}

export function Timeline(props: TimelineProps) {
  const [rewindTarget, setRewindTarget] = createSignal<RewindTarget | null>(null);
  let scrollEl!: HTMLDivElement;
  let columnEl!: HTMLDivElement;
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

  const viewport = createTimelineViewport({
    scrollEl: () => scrollEl,
    columnEl: () => columnEl,
    ready: () => session.ready(),
    beforeWrite: () => props.onBeforeCachedWrite?.(),
    embedded,
  });

  const session = createTimelineSession({
    client: () => props.client,
    clientEpoch: () => props.clientEpoch,
    threadId: () => props.threadId,
    creating: () => Boolean(props.creating),
    connState: () => props.connState,
    threadStatus: () => props.thread?.status,
    refresh: () => props.refresh,
    optimistic: () => props.optimistic,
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
  const shownThreadKey = createMemo<string | null>(
    (prev) => (holdsShown() ? prev : props.threadId),
    null,
  );

  createEffect(
    on(
      () => props.threadId,
      () => setRewindTarget(null),
      { defer: true },
    ),
  );

  const displayedItems = createMemo<TimelineItem[]>(() =>
    mergeOptimisticItems(
      items(),
      props.optimistic?.messagesFor(renderedThreadId()) ?? [],
      (msgId) => props.optimistic?.imagePreviewsFor(msgId),
    ),
  );

  createEffect(() => {
    if (switching()) return;
    const id = renderedThreadId();
    if (!id || id !== session.activeThreadId()) return;
    const serverItems = items();
    props.optimistic?.confirmPromotedItems(id, serverItems);
    const confirmed = collectConfirmedMessageIds(serverItems);
    if (confirmed.length > 0) {
      props.optimistic?.recordConfirmedIds(id, confirmed);
    }
    const pending = props.optimistic?.messagesFor(id) ?? [];
    if (pending.length === 0) return;
    const matched = findMatchedOptimisticIds(serverItems, pending);
    if (matched.length > 0) {
      props.optimistic?.confirmMessages(id, matched);
    }
  });

  viewport.bind(session, {
    threadId: () => props.threadId,
    creating: () => Boolean(props.creating),
    optimistic: () => props.optimistic,
    displayedItems,
    bottomInset: () => props.bottomInset,
    promptOpen: () => promptStatus() !== null,
    searchOpen: () => props.searchOpen,
    onAtBottomChange: (atBottom) => props.onAtBottomChange?.(atBottom),
  });

  const renderedThread = createMemo(
    () =>
      props.threads?.find((thread) => thread.id === renderedThreadId()) ??
      (props.thread?.id === renderedThreadId() ? props.thread : null),
  );
  const threadLabels = (t: { labels?: Record<string, string> } | null | undefined) => t?.labels;
  const apiKeySpansLabel = createMemo(
    () => threadLabels(renderedThread())?.[API_KEY_SPANS_LABEL] ?? null,
  );
  const apiKeyDividers = createMemo(() => {
    const raw = apiKeySpansLabel();
    return raw ? apiKeySwitchItems(parseApiKeySpans({ [API_KEY_SPANS_LABEL]: raw })) : [];
  });
  const timelineItems = createMemo(() => insertApiKeyDividers(displayedItems(), apiKeyDividers()));

  const isActiveView = () => renderedThreadId() === props.threadId && !switching();
  const blocks = createMemo<TimelineBlock[]>(
    (prev) => reconcileTimelineBlocks(prev, groupTimelineBlocks(timelineItems())),
    [],
  );

  const searchView = createTimelineSearchView({
    scrollEl: () => scrollEl,
    columnEl: () => columnEl,
    items,
    blocks,
    historyVersion: session.historyVersion,
    threadId: () => props.threadId,
    open: () => props.searchOpen,
    bottomInset: () => props.bottomInset,
    search: (threadId, query, cursor) =>
      props.client
        ? props.client.searchAgentTimeline({ agentId: threadId, query, cursor })
        : Promise.reject(new Error("Disconnected")),
    session,
    anchor: viewport,
  });

  const threadNames = createMemo(() => buildThreadNameMap(props.threads), undefined, {
    equals: sameThreadNames,
  });
  const renderedCwd = createMemo(() => renderedThread()?.cwd ?? null);
  const renderedSkills = createMemo(() => {
    const thread = renderedThread();
    return (thread && props.skillCache?.forThread(thread)) || null;
  });
  const rewindModes = createMemo(() => availableRewindModes(renderedThread()?.capabilities));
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

  const openRewind = (item: TimelineItem, preview: string) => {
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
    !switching() && (props.optimistic?.messagesFor(renderedThreadId()) ?? []).length > 0;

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
    isStarting: (threadId) => Boolean(props.optimistic?.isStarting(threadId)),
    displayedItems,
    columnVisible,
  });
  const { working, showWorking } = activity;

  let shownThreadId: string | null = null;
  createEffect(() => {
    const id = renderedThreadId();
    const visible = columnVisible();
    if (!visible || !id) {
      shownThreadId = null;
      return;
    }
    if (shownThreadId !== id) {
      queueMicrotask(() => {
        if (untrack(renderedThreadId) === id && untrack(columnVisible)) {
          shownThreadId = id;
        }
      });
    }
  });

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
    undefined,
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
  let handoffThreadId: string | null = null;
  createEffect(() => {
    const id = renderedThreadId();
    if (handoff() && id) {
      handoffThreadId = id;
    } else if (id !== handoffThreadId || !working()) {
      handoffThreadId = null;
    }
  });
  const statusArrival = () => {
    if (
      handoff() ||
      (handoffThreadId !== null && handoffThreadId === renderedThreadId()) ||
      switching() ||
      session.hydratingSnapshot() ||
      activity.replyHandoff() ||
      shownThreadId !== renderedThreadId()
    ) {
      return null;
    }
    return "materialize" as const;
  };
  const arrivalFor = (block: TimelineBlock) => {
    const motion = viewport.arrivalFor(block);
    return motion === "lift" && handoff() ? "handoff" : motion;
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
  const paneState = createMemo<PaneState | null>((prev) => {
    if (holdsShown()) return prev;
    const empty = displayedItems().length === 0;
    if (props.hostOffline) return empty ? { kind: "offline", text: props.hostOffline } : null;
    if (loading() && empty) return { kind: "loading" };
    const error = activeError();
    if (empty && error) return { kind: "error", text: error };
    return isThreadEmpty() ? { kind: "empty" } : null;
  }, null);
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
  const floatingError = createMemo<string | null>(
    (prev) => (holdsShown() ? prev : (canFloatNotice() && !leaving() && activeError()) || null),
    null,
  );
  const showsDiverged = createMemo<boolean>(
    (prev) =>
      holdsShown()
        ? prev
        : canFloatNotice() && props.historyDiverged && isActiveView() && !activeError(),
    false,
  );
  const errorPresence = createPresenceValue(floatingError, PRESENCE_EXIT_MS, shownThreadKey);
  const divergedPresence = createPresenceValue(
    () => showsDiverged() || null,
    PRESENCE_EXIT_MS,
    shownThreadKey,
  );
  createEffect(() =>
    props.onFloatingNoticeChange?.(
      errorPresence.value() !== null || divergedPresence.value() !== null,
    ),
  );
  onCleanup(() => props.onFloatingNoticeChange?.(false));
  const jumpBtnPresence = viewport.jumpPresence;
  const jumpEntered = createEnterPhase({
    mounted: jumpBtnPresence.mounted,
    visible: jumpBtnPresence.visible,
    immediate: () => false,
  });

  let focusSearch: (() => void) | undefined;
  untrack(() =>
    props.handleRef?.({
      focusSearch: () => focusSearch?.(),
      readSentPrompts: (threadId) =>
        untrack(() =>
          renderedThreadId() === threadId && !switching()
            ? collectSentPrompts(displayedItems())
            : [],
        ),
      forwardWheel: viewport.forwardWheel,
    }),
  );
  onCleanup(() => props.handleRef?.(null));

  let overlayLayerEl: HTMLDivElement | undefined;
  const [topOverlayInset, setTopOverlayInset] = createSignal(0);
  let syncTopOverlaysRef: (() => void) | undefined;

  createEffect(
    on(
      () => props.bottomInset,
      () => syncTopOverlaysRef?.(),
      { defer: true },
    ),
  );

  onMount(() => {
    props.scrollRef?.(scrollEl, columnEl);
    const scope = scrollEl.closest("main") ?? scrollEl.parentElement;
    if (!scope) return;
    const observed = new Set<HTMLElement>();
    const observedBranches = new WeakSet<Element>();
    const syncTopOverlays = () => {
      const covered = measureTopOverlaysBottom(scrollEl);
      const scrollRect = scrollEl.getBoundingClientRect();
      const raw = Math.max(0, Math.ceil(covered - scrollRect.top));
      const maxCap =
        scrollEl.clientHeight > 0
          ? Math.max(0, scrollEl.clientHeight - props.bottomInset - 48)
          : raw;
      setTopOverlayInset(Math.min(raw, maxCap));
    };
    syncTopOverlaysRef = syncTopOverlays;
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncTopOverlays) : null;
    resizeObserver?.observe(scrollEl);
    const observeBranch = (el: Element) => {
      if (!mo || observedBranches.has(el) || el === scrollEl || el.contains(scrollEl)) return;
      observedBranches.add(el);
      mo.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["inert", "data-worktree-setup", "data-floating-notice"],
      });
    };
    const observeAncestors = () => {
      for (
        let cur: HTMLElement | null = scrollEl.parentElement;
        cur;
        cur = cur === scope ? null : cur.parentElement
      ) {
        if (mo && !observedBranches.has(cur)) {
          observedBranches.add(cur);
          mo.observe(cur, { childList: true });
        }
        for (const child of cur.children) observeBranch(child);
      }
      if (overlayLayerEl) observeBranch(overlayLayerEl);
    };
    const rebind = () => {
      observeAncestors();
      const current = new Set(
        Array.from(
          scope.querySelectorAll<HTMLElement>(
            "[data-worktree-setup]:not([inert]), [data-floating-notice]:not([inert])",
          ),
        ).filter((el) => !el.closest("[data-worktree-setup-inline], [data-offstage], [inert]")),
      );
      for (const el of observed) {
        if (!current.has(el)) {
          resizeObserver?.unobserve(el);
          observed.delete(el);
        }
      }
      for (const el of current) {
        if (!observed.has(el)) {
          resizeObserver?.observe(el);
          observed.add(el);
        }
      }
      syncTopOverlays();
    };
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(rebind) : null;
    rebind();
    onCleanup(() => {
      syncTopOverlaysRef = undefined;
      resizeObserver?.disconnect();
      mo?.disconnect();
    });
  });

  const latestReply = createMemo<LatestReply | null>(() => {
    if (embedded) return null;
    const id = renderedThreadId();
    if (!id || id !== props.threadId || switching() || !ready() || working()) return null;
    return findLatestReply(id, displayedItems());
  });
  createEffect(() => {
    if (!embedded) props.onLatestReplyChange?.(latestReply());
  });
  onCleanup(() => {
    if (!embedded) props.onLatestReplyChange?.(null);
  });

  const hostId = createMemo(() => hostIdFromKey(renderedThreadId() ?? shownThreadKey()));
  const stateClass = embedded ? styles.embeddedState : undefined;
  const canvasTopInset = createMemo(() => {
    if (embedded) return undefined;
    return props.searchOpen ? "calc(var(--bar-inset, 0px) + 52px)" : "var(--bar-inset, 0px)";
  });
  const scrollLabel = createMemo(() => props.scrollLabel ?? "Thread messages");
  const scrollPaddingTop = createMemo(() => {
    const base = embedded
      ? "var(--space-4)"
      : props.searchOpen
        ? "calc(var(--space-4) + var(--bar-inset, 0px) + 52px)"
        : "calc(var(--space-4) + var(--bar-inset, 0px))";
    const extra = topOverlayInset();
    return extra > 0 ? `max(${base}, calc(${extra}px + var(--space-4)))` : base;
  });
  const timelineClearance = createMemo(() =>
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
  const scrollPaddingBottom = createMemo(() =>
    jumpBtnPresence.mounted() && !jumpBtnPresence.exiting()
      ? `max(${timelineClearance()}, calc(${jumpBtnBottom()} + 36px + var(--space-2)))`
      : timelineClearance(),
  );

  const focusTop = createMemo(() => {
    if (embedded) return undefined;
    const base = props.searchOpen
      ? "calc(var(--timeline-focus-top, var(--space-2)) + 52px)"
      : "var(--timeline-focus-top, var(--space-2))";
    const extra = topOverlayInset();
    return extra > 0 ? `max(${base}, calc(${extra}px + var(--space-2)))` : base;
  });
  const focusBottom = createMemo(() =>
    embedded
      ? undefined
      : `max(var(--space-2), calc(${props.bottomInset}px - var(--composer-drop, 0px) + var(--space-2)))`,
  );

  return (
    <div
      class={styles.wrap}
      style={
        !embedded
          ? {
              "--timeline-focus-top-resolved": focusTop(),
              "--timeline-focus-bottom": focusBottom(),
            }
          : undefined
      }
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
            detail="Messages will resume automatically when this host reconnects."
          />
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
          label="Loading thread"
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
            title="Couldn't load thread"
            detail={msg()}
          >
            <PaneAction onClick={retry}>Retry</PaneAction>
          </MessagePane>
        )}
      </Show>

      <Show when={paneState()?.kind === "empty"}>
        <MessagePane
          canvas={!embedded}
          class={stateClass}
          topInset={canvasTopInset()}
          bottomInset={props.bottomInset}
          title="No messages yet"
        />
      </Show>

      <div
        ref={(el) => {
          overlayLayerEl = el;
        }}
        class={styles.overlayLayer}
      >
        <Show when={errorPresence.value()}>
          {(msg) => (
            <div class={styles.noticeWrap}>
              <FloatingNotice
                danger
                state={errorPresence.visible() ? "open" : "closed"}
                animated={errorPresence.animated()}
                inert={errorPresence.exiting()}
                action={
                  <NoticeAction danger onClick={retry}>
                    Retry
                  </NoticeAction>
                }
              >
                {msg()}
              </FloatingNotice>
            </div>
          )}
        </Show>

        <Show when={divergedPresence.value()}>
          <div class={styles.noticeWrap}>
            <FloatingNotice
              state={divergedPresence.visible() ? "open" : "closed"}
              animated={divergedPresence.animated()}
              inert={divergedPresence.exiting()}
              onDismiss={dismissDiverged}
              action={
                <NoticeDismiss
                  aria-label="Dismiss notice"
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
              Reloaded, but the harness's history doesn't match the messages here.
            </FloatingNotice>
          </div>
        </Show>

        <TimelineSearchBar
          open={props.searchOpen}
          motion={props.searchMotion}
          search={searchView.search}
          onClose={props.onCloseSearch}
          barRef={searchView.barRef}
          focusRef={(focus) => (focusSearch = focus)}
          scrollEl={() => scrollEl}
          bottomInset={() => props.bottomInset}
        />
      </div>

      <div
        class={`${styles.scroll} ${!viewport.stickToBottom() ? styles.scrollAnchored : ""}`}
        style={{
          "--timeline-scroll-pad-top": scrollPaddingTop(),
          "--timeline-scroll-pad-bottom": scrollPaddingBottom(),
        }}
        tabIndex={0}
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
                    Load earlier messages
                  </Button>
                }
              >
                <ErrorBanner
                  class={styles.loadOlderError}
                  title="Couldn't load earlier messages"
                  message={session.olderError()}
                  action="Retry"
                  onAction={() => void session.loadOlder()}
                />
              </Show>
            </div>
          </Show>

          <TimelineBlocks
            blocks={blocks()}
            renderedId={renderedThreadId()}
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
            waitingActivity={activity.tailWaiting()}
            waitingActions={props.waitingActions}
            hydrating={session.hydratingSnapshot()}
            isSearchActive={searchView.isActiveRow}
            holdToggle={viewport.holdToggle}
            arrivalFor={arrivalFor}
            client={props.client}
            clientThreadId={props.threadId}
            threads={props.threads}
            threadNames={threadNames()}
            skills={renderedSkills()}
            connState={shownConnState()}
            connected={connState() === "connected"}
            rewindModes={rewindModes()}
            rewindBlocked={rewindBlockedAt(shownConnState())}
            onRewind={embedded ? undefined : openRewind}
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
            action="Retry"
            onAction={() => props.onRetryCreate?.()}
            onDismiss={() => props.onDismissCreate?.()}
          />

          <div class={styles.workingSlot} data-slot={workingSlotState()} aria-hidden="true" />
        </div>
        <div
          class={styles.clearance}
          style={{ "--timeline-clearance": timelineClearance() }}
          aria-hidden="true"
        />
      </div>

      <Show when={jumpBtnPresence.mounted()}>
        <Button
          variant="secondary"
          ref={(el) => {
            jumpEl = el;
            glassSheen(el);
          }}
          class={styles.jumpBtn}
          data-timeline-jump=""
          data-state={jumpEntered() ? "open" : "closed"}
          tabIndex={jumpBtnPresence.exiting() ? -1 : 0}
          style={{
            bottom: jumpBtnBottom(),
          }}
          onClick={(e) => {
            if (jumpBtnPresence.exiting()) return;
            const byKeyboard = isKeyboardActivation(e);
            viewport.glide(!prefersReducedMotion());
            if (byKeyboard) scrollEl.focus({ preventScroll: true });
          }}
          aria-label="Scroll to latest"
          data-tooltip="Scroll to latest"
        >
          <ArrowDown size={16} strokeWidth={1.85} />
        </Button>
      </Show>

      <LinkPreview root={() => scrollEl} />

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
