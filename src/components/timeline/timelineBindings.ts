import type { TimelineHandle } from "../../lib/shell/stageControls";
import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import type { JSX } from "@solidjs/web";
import { createMemo, onSettled, untrack, useContext } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import {
  API_KEY_SPANS_LABEL,
  apiKeySwitchItems,
  insertApiKeyDividers,
  parseApiKeySpans,
} from "../../lib/usage/apiKeyFallback";
import type { SentMessage } from "../../lib/composer/draftStore";
import { senderLookup } from "../../lib/threads/senderLookup";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { addFlightPart } from "../../lib/platform/keyboardFlight";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import type { SkillCache } from "../../lib/composer/skills";
import { findLatestReply, type LatestReply } from "../../lib/settings/promptPredictions";
import { createPromptHistory } from "../../lib/composer/promptRecall";
import { promptStatusLabel } from "../../lib/composer/prompts";
import {
  availableRewindModes,
  forkBlockedReason,
  rewindBlockedReason,
  rewoundMessage,
  type ForkBoundary,
  type RewindMode,
} from "../../lib/threads/threadActions";
import {
  insertForkOriginDividers,
  type TimelineItem,
  type UserItem,
} from "../../lib/timeline/timeline";
import { readCachedTimeline } from "../../lib/timeline/timelineCache";
import { mergeOptimisticItems } from "../../lib/timeline/timelineReconcile";
import {
  bindTimelineSwitchFocusGuard,
  createReplyClearance,
} from "../../lib/timeline/timelineEffects";
import {
  createTimelineController,
  type TimelineControllerProps,
} from "../../lib/timeline/timelineController";
import type { TimelineBlock } from "../../lib/timeline/turns";
import type { RewindTarget } from "./RewindDialog";
import type { WaitingActions } from "./StatusRow";
import type { ReviewTurn } from "./TurnDiffStrip";
import { createTimelineSearchView } from "./timelineSearchView";
import { createTimelineViewport } from "./timelineViewport";

export interface TimelineProps extends TimelineControllerProps {
  client: RoutedRenDaemonClient | null;
  skillCache?: SkillCache;
  waitingActions?: WaitingActions;
  onOpenHosts?: (opener: HTMLElement) => void;
  onRetryCreate?: () => void;
  onDismissCreate?: () => void;
  optimistic?: OptimisticStore | undefined;
  onBeforeCachedWrite?: () => void;
  searchMotion?: "none" | undefined;
  onCloseSearch: () => void;
  handleRef?: ((handle: TimelineHandle | null) => void) | undefined;
  scrollRef?: (scrollEl: HTMLDivElement, contentEl: HTMLDivElement) => void;
  isMobile: boolean;
  onRewind: (threadId: string, messageId: string, mode: RewindMode) => Promise<void>;
  onRewound?: (threadId: string, message: SentMessage) => void;
  onReview?: ReviewTurn | undefined;
  onFork: (threadId: string, boundary: ForkBoundary) => Promise<void>;
  onOpenHarnesses?: (harnessId: string | null, opener: HTMLElement) => void;
  onSignInHarness?: (harnessId: string, opener: HTMLElement) => void;
  canSignInHarness?: (harnessId: string) => boolean;
  embedded?: boolean | undefined;
  offstage?: boolean;
  tail?: (threadId: string, items: () => readonly TimelineItem[]) => JSX.Element;
}

export function createTimelineBindings(props: TimelineProps) {
  const [rewindTarget, setRewindTarget] = createKeyedSignal<RewindTarget | null, string | null>(
    () => props.threadId,
    () => null,
  );
  const refs: {
    wrap?: HTMLDivElement;
    scroll?: HTMLDivElement;
    column?: HTMLDivElement;
    clearance?: HTMLDivElement;
    focusSearch?: () => void;
  } = {};
  const embedded = untrack(() => Boolean(props.embedded));
  const bindJump = (el: HTMLButtonElement) =>
    embedded
      ? () => {}
      : addFlightPart({
          el: () => el,
          y: () => (el.isConnected ? el.getBoundingClientRect().bottom : null),
        });

  const promptStatus = () => promptStatusLabel(props.thread?.pendingPermissions);

  const client = createMemo(() => props.client);
  const threadId = createMemo(() => props.threadId);
  const { swarms, workflows, prWatch } = useContext(PluginFeaturesContext);
  const viewport = createTimelineViewport({
    readFileFor: (id) => (id === threadId() ? (client()?.readFile ?? null) : null),
    plugins: {
      swarmPending: swarms ? (hostId) => swarms.pending(hostId) : undefined,
      workflowPending: (hostId) => Boolean(workflows.store()?.pending(hostId)),
      swarmKnown: swarms
        ? (key, runId) => swarms.runsFor(key).some((run) => run.id === runId)
        : undefined,
      workflowKnown: (key, runId) =>
        Boolean(
          workflows
            .store()
            ?.runsFor(key)
            .some((run) => run.id === runId),
        ),
      prWatchPending:
        prWatch !== defaultPluginFeatures.prWatch
          ? (hostId) => {
              if (!client()) return false;
              const store = prWatch();
              return !store || store.pending(hostId);
            }
          : undefined,
    },
    scrollEl: () => refs.scroll,
    columnEl: () => refs.column,
    beforeWrite: () => props.onBeforeCachedWrite?.(),
    embedded,
  });

  const primaryHostId = useContext(HostRuntimeContext).primaryHostId;
  const threads = createMemo(() => props.threads ?? []);
  const optimistic = createMemo(() => props.optimistic);
  const searchOpen = createMemo(() => props.searchOpen);
  const controller = createTimelineController(props, {
    client,
    view: viewport.sessionView,
    embedded,
    jumpTarget: viewport.jumpTarget,
    optimistic,
    promptStatus,
    preloadSenders: (items, threadId) => {
      const current = client();
      if (current) senderLookup.preload(current, items, threadId, primaryHostId(), threads());
    },
    createItems: (renderedThread, displayedItems) => {
      const apiKeyLabels = createMemo(() => renderedThread()?.labels, {
        equals: (a, b) => a?.[API_KEY_SPANS_LABEL] === b?.[API_KEY_SPANS_LABEL],
      });
      const apiKeyDividers = createMemo(() => apiKeySwitchItems(parseApiKeySpans(apiKeyLabels())));
      return createMemo(() =>
        insertForkOriginDividers(insertApiKeyDividers(displayedItems(), apiKeyDividers())),
      );
    },
    createViews: (session, displayedItems, blocks, replyKey) => {
      const atBottom = viewport.bind(session, {
        threadId,
        creating: () => Boolean(props.creating),
        optimistic,
        displayedItems,
        bottomInset: () => props.bottomInset,
        promptOpen: () => promptStatus() !== null,
        searchOpen,
        replyKey,
        ready: () => untrack(session.ready),
      });
      const searchView = createTimelineSearchView({
        scrollEl: () => refs.scroll,
        columnEl: () => refs.column,
        items: session.items,
        blocks,
        historyVersion: session.historyVersion,
        threadId,
        open: searchOpen,
        bottomInset: () => props.bottomInset,
        search: (threadId, query, cursor) => {
          const current = client();
          return current
            ? current.searchThreadTimeline({
                threadId,
                query,
                ...(cursor !== undefined ? { cursor } : {}),
              })
            : Promise.reject(new Error(t("timeline.state.disconnected")));
        },
        session,
        anchor: viewport,
      });
      return { atBottom, searchView };
    },
  });
  const {
    session,
    atBottom,
    renderedThread,
    displayedItems,
    isActiveView,
    connState,
    activity,
    handoff,
    floatingNoticeOpen,
    paneState,
    topOverlays,
    replyKey,
  } = controller;
  const { renderedThreadId, switching, ready, loadError } = session;
  const { working } = activity;
  const renderedSkills = createMemo(() => {
    const thread = renderedThread();
    return (thread && props.skillCache?.forThread(thread)) || null;
  });
  const rewindModes = createMemo(() => availableRewindModes(renderedThread()?.capabilities), {
    equals: (a, b) => a.length === b.length && a.every((mode, i) => mode === b[i]),
  });
  const rewindBlockedAt = (state: DaemonConnState) =>
    rewindBlockedReason(state, activity.working(), loadError() !== null);

  const openRewind = (item: UserItem, preview: string, byKeyboard = false) => {
    const threadId = renderedThreadId();
    const messageId = item.messageId;
    if (!threadId || !messageId || !isActiveView()) return;
    setRewindTarget({ threadId, messageId, item, preview, modes: rewindModes(), byKeyboard });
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

  const arrivalFor = (block: TimelineBlock) => {
    const motion = viewport.arrivalFor(block);
    return motion === "lift" &&
      block.kind === "item" &&
      block.item.type === "user_message" &&
      handoff()
      ? "handoff"
      : motion;
  };
  const latestReply = createMemo<LatestReply | null>(() => {
    if (embedded) return null;
    const id = renderedThreadId();
    if (!id || id !== props.threadId || switching() || !ready() || working()) return null;
    return findLatestReply(id, displayedItems());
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

  onSettled(() => {
    props.handleRef?.({
      focusSearch: () => refs.focusSearch?.(),
      readSentPrompts,
      forwardWheel: viewport.forwardWheel,
      atBottom,
      floatingNoticeOpen,
      offlinePaneOpen: () => paneState()?.kind === "offline",
      latestReply,
    });
    return () => props.handleRef?.(null);
  });

  onSettled(() =>
    refs.scroll && refs.column ? props.scrollRef?.(refs.scroll, refs.column) : undefined,
  );
  bindTimelineSwitchFocusGuard({
    switching,
    scrollEl: () => refs.scroll,
    columnEl: () => refs.column,
  });

  const observeSearch = topOverlays.createObserver(searchOpen);
  bindObserver(topOverlays.height, (height) => {
    const wrap = refs.wrap;
    const scroll = refs.scroll;
    if (!wrap || !scroll) return;
    const value = `${height}px`;
    wrap.style.setProperty("--timeline-notice-height", value);
    scroll.style.setProperty("--timeline-notice-height", value);
  });
  bindObserver(searchOpen, () => {
    const toggle = (open: boolean) => {
      const scroll = refs.scroll;
      if (!scroll || scroll.hasAttribute("data-search-open") === open) return;
      const apply = () => scroll.toggleAttribute("data-search-open", open);
      if (scroll.scrollTop <= 0) apply();
      else viewport.holdOffset(apply, { flush: false });
    };
    toggle(true);
    return () => toggle(false);
  });

  const reserveReply = createReplyClearance(
    replyKey,
    searchOpen,
    () => refs.scroll,
    () => refs.column,
    () => refs.clearance,
    () => {
      viewport.replyTop();
      return viewport.replyLayoutTop();
    },
  );
  bindObserver(reserveReply, () => viewport.sessionView.sync());
  bindObserver(
    () => [ready(), replyKey(), topOverlays.height(), searchOpen()] as const,
    () => viewport.refreshReplyTarget(),
  );

  return {
    controller,
    refs,
    bindJump,
    embedded,
    viewport,
    observeSearch,
    reserveReply,
    renderedSkills,
    rewindModes,
    rewindBlockedAt,
    openRewind,
    rewind,
    forkFrom,
    arrivalFor,
    rewindTarget,
    setRewindTarget,
  };
}
