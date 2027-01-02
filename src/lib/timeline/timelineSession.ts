import { createEffect, createMemo, getOwner, onCleanup, untrack } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import { isTurnActive } from "../daemon/threads";
import type { TimelineItem } from "./timeline";
import { createTimelineBuffer, type TimelineSessionOptions } from "./timelineBuffer";
import { readCachedTimeline, releaseThreadSession, retainThreadSession } from "./timelineCache";
import { confirmTimelineOptimistic } from "./timelineEffects";
import { createTimelineHydrator } from "./timelineHydrator";
import { createTimelineLiveStream } from "./timelineLiveStream";
import { createTimelinePagination } from "./timelinePagination";
import { pruneRetiredTimelineItems } from "./timelineReconcile";
import { createTimelineSwitchController } from "./timelineSwitchController";

export type { TimelineSessionView } from "./timelineState";

export type TimelineSession = StoreAccessors<ReturnType<typeof createTimelineSession>>;

export function createTimelineSession(options: TimelineSessionOptions) {
  const { view } = options;
  const buffer = createTimelineBuffer(options);
  const {
    items,
    setItems,
    targetId,
    phase,
    request,
    history,
    beginSession,
    showThread,
    resetOlderPage,
    fullCachedItems,
    behind,
  } = buffer;
  const { renderedThreadId, loading, switching, leaving, ready, loadError } = phase;

  const pagination = createTimelinePagination(
    buffer,
    () => live.commitPendingLive(),
    () => hydrator.refreshTail(),
  );
  const live = createTimelineLiveStream(buffer, pagination, () => switches.cancelSwitchHold());
  const switches = createTimelineSwitchController(buffer, pagination, cleanupSub, () =>
    live.setStreamingItemKey(null),
  );
  const hydrator = createTimelineHydrator(buffer, switches, live, pagination);

  function cleanupSub(keepPage = false, keepView = keepPage) {
    switches.cancelSwitchHold();
    live.reset();
    hydrator.reset();
    live.dropSubscription();
    if (!keepView) view.reset();
    if (!keepPage) buffer.clearHistory();
  }

  const dispose = () => {
    buffer.current = null;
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
      if (!pending || pending.id !== buffer.current?.threadId) return;
      const { optimistic, id } = pending;
      const serverItems = untrack(items);
      if (serverItems.length === 0) return;
      untrack(() => confirmTimelineOptimistic(optimistic, id, serverItems));
    },
  );

  createEffect(
    () => {
      const id = targetId();
      return id && !options.creating() && isTurnActive(live.status())
        ? { id, optimistic: options.optimistic() }
        : null;
    },
    (active) => {
      if (active) active.optimistic?.clearStarting(active.id);
    },
  );

  createEffect(request, ({ client, threadId, creating }) => {
    if (!client || !threadId || creating) switches.clearWait();
    if (!client || !threadId) {
      const keepPage =
        threadId !== null && threadId === untrack(renderedThreadId) && !untrack(loading);
      buffer.current = null;
      cleanupSub(keepPage);
      if (keepPage) {
        pagination.clearOlderState("loading");
        phase.resume();
        return;
      }
      if (threadId && !creating) {
        const cached = readCachedTimeline(threadId);
        if (cached?.items.length) {
          switches.showCached(beginSession(threadId, "ready"), cached);
          return;
        }
      }
      showThread(null);
      setItems([]);
      switches.reportReady(null);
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
    untrack(() => void hydrator.load(client, threadId));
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
    view.stick(false);
    if (view.beforeWrite) untrack(view.beforeWrite);
    view.write();
  });

  hydrator.bindConnection();

  return {
    items,
    renderedThreadId,
    clockResets: live.clockResets,
    loading,
    switching,
    leaving,
    loadingOlder: pagination.loadingOlder,
    olderError: pagination.olderError,
    hasOlder: pagination.hasOlder,
    loadError,
    behind,
    ready,
    streamBusy: live.streamBusy,
    handoffPending: switches.handoffPending,
    hydratingSnapshot: hydrator.hydratingSnapshot,
    streamingItemKey: live.streamingItemKey,
    liveTurnStartMs: live.liveTurnStartMs,
    turnFloor: live.turnFloor,
    turnCompletions: live.turnCompletions,
    historyVersion: hydrator.historyVersion,
    promptSource: (displayed: TimelineItem[]) => ({
      items: pruneRetiredTimelineItems(fullCachedItems(displayed), history.pendingRetirements),
      epoch: history.confirmedEpoch,
      version: `${history.confirmedMaxSeq}:${history.pendingRetirements.length}`,
      beforeSeq:
        history.hasNetworkOlder && history.olderCursor?.epoch === history.confirmedEpoch
          ? history.olderCursor.seq
          : null,
      client: options.connState() === "connected" ? options.client() : null,
      connection: `${options.clientEpoch() ?? 0}:${buffer.connDrops}`,
    }),
    loadOlder: pagination.loadOlder,
    ensureLoaded: pagination.ensureLoaded,
    prepareForSentTurn: switches.prepareForSentTurn,
    reload: hydrator.reload,
    resync: hydrator.resync,
    reloadIfUnsubscribed: hydrator.reloadIfUnsubscribed,
    dispose,
  };
}
