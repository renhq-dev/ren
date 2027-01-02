import { createEffect, createSignal, flush, untrack } from "solid-js";
import { errorText } from "../errorText";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { isTurnActive } from "../daemon/threads";
import type { TimelineCursor, TimelineItem, TimelineRetirement } from "./timeline";
import type { TimelineBuffer } from "./timelineBuffer";
import {
  cacheTimeline,
  readCachedTimeline,
  releaseThreadSession,
  stampCachedTimeline,
} from "./timelineCache";
import type { TimelineLiveStream } from "./timelineLiveStream";
import type { TimelinePagination } from "./timelinePagination";
import {
  fetchTimelineMessagePage,
  sameTimelineCursor,
  sliceCachedTimelineTail,
  TIMELINE_BATCH_LIMIT,
} from "./timelinePaging";
import { pruneRetiredTimelineItems } from "./timelineReconcile";
import {
  computeTimelineTail,
  settledStreamingKey,
  type LoadSession,
  type PendingLiveEntry,
} from "./timelineState";
import type { TimelineSwitchController } from "./timelineSwitchController";

export function createTimelineHydrator(
  buffer: TimelineBuffer,
  switches: TimelineSwitchController,
  live: TimelineLiveStream,
  pagination: TimelinePagination,
) {
  const { options, stage, phase, history, items, setItems, preserveReadingPosition } = buffer;
  const { view } = options;
  const [hydratingSnapshot, setHydratingSnapshot] = createSignal(false);
  const [historyVersion, setHistoryVersion] = createSignal("");
  let active: { session: LoadSession; refreshTail: (missedEvents?: boolean) => void } | null = null;

  const load = async (client: RoutedRenDaemonClient, threadId: string) => {
    const { session, bridgeInitial } = switches.openThread(threadId);
    const handle = client.threads.ref(threadId);
    let latest: { turnEpoch: number } | null = null;
    let activeRefetches = 0;
    let recentLive: PendingLiveEntry[] = [];
    history.pendingRetirements = [];
    const confirmed = (): TimelineCursor | null =>
      history.confirmedEpoch && history.confirmedMaxSeq >= 0
        ? { epoch: history.confirmedEpoch, seq: history.confirmedMaxSeq }
        : null;

    const measureTail = async (rows: TimelineItem[], coldOverPage: boolean) => {
      const narrowed =
        session.state !== "ready" && coldOverPage && !history.pagedOlder
          ? sliceCachedTimelineTail(rows)
          : null;
      await buffer.measure(narrowed?.visible ?? rows, threadId);
      if (
        narrowed &&
        narrowed.older.length > 0 &&
        (history.pagedOlder || (!view.isStuck() && switches.showsRows(threadId)))
      ) {
        await buffer.measure(narrowed.older, threadId);
      }
    };

    const fetchTail = async (isCurrent: () => boolean, startTurnEpoch: number) => {
      const startDrops = buffer.connDrops;
      const bridge = session.state === "ready" || bridgeInitial ? confirmed() : null;
      const page = await fetchTimelineMessagePage(
        async (opts) => {
          const result = await handle.timeline.refetch(opts);
          if (opts.direction === "tail" && session.landing === "waiting")
            session.landing = "arrived";
          return result;
        },
        { direction: "tail", bridge, shouldContinue: isCurrent },
      );
      if (!page) return;
      const coldOverPage = !bridge && (page.hasOlder || page.items.length > TIMELINE_BATCH_LIMIT);
      await measureTail(page.items, coldOverPage);
      if (!untrack(stage.canCommit)) await new Promise<void>(stage.whenOpen);
      if (!isCurrent()) return;

      const pendingStatus =
        page.agent && session.turnEpoch === startTurnEpoch ? page.agent.status : null;
      const settled = pendingStatus !== null && !isTurnActive(pendingStatus);
      const epoch = page.epoch;
      const pageMinSeq = Number.isFinite(page.minEntrySeq) ? page.minEntrySeq : 0;
      const snapMaxSeq = Math.max(page.windowMaxSeq, page.maxEntrySeq);
      const allRetirements = history.pendingRetirements.splice(0).concat(page.retirements);
      const shown = confirmed();
      const continuesShown =
        shown?.epoch === epoch && pageMinSeq <= shown.seq + 1 && switches.showsRows(threadId);
      const isReset = page.reset || (bridge?.epoch !== epoch && !continuesShown);

      const wasInitial = session.state !== "ready";
      const candidates = wasInitial
        ? buffer.pendingLive
        : [...new Set([...recentLive, ...buffer.pendingLive])];
      buffer.pendingLive = [];
      switches.cancelSwitchHold();
      live.cancelLiveFlush();
      const uncovered = candidates.filter((e) => e.epoch === epoch && e.seq > snapMaxSeq);

      const { arrive, wasReadyNow, swapsStage, changesThread, needsReveal } =
        switches.prepareSnapshot(session, wasInitial);
      const landed =
        !wasInitial && candidates.length ? live.landLive(threadId, candidates, true) : undefined;
      history.confirmedEpoch = epoch;
      history.confirmedMaxSeq = snapMaxSeq;
      session.state = "ready";
      setHydratingSnapshot(true);
      const commitAndFlush = () => {
        session.live =
          live.subscribed() &&
          startDrops === buffer.connDrops &&
          untrack(options.connState) === "connected";

        if (pendingStatus !== null) {
          if (settled) {
            live.setStreamBusy(false);
            live.clearStartingIfSettled(threadId);
          }
          options.onTurnStatusChange(pendingStatus);
        }
        if (needsReveal) view.stick(false);
        if (swapsStage) phase.markReady(threadId);
        const visible = buffer.commitItems(session, (prev) => {
          const considerSlice =
            wasInitial && !history.pagedOlder && (history.slicedOnReopen || coldOverPage);
          const next = computeTimelineTail(
            { ...history, visible: prev, streamingKey: untrack(live.streamingItemKey) },
            page,
            {
              pageMinSeq,
              reset: isReset,
              retirements: allRetirements,
              uncovered,
              slice: considerSlice && !page.reset && view.isStuck(),
            },
          );
          const cursorChanged = !sameTimelineCursor(history.olderCursor, next.olderCursor);
          if (considerSlice) history.slicedOnReopen = false;
          history.bufferedOlder = next.bufferedOlder;
          history.olderCursor = next.olderCursor;
          history.hasNetworkOlder = next.hasNetworkOlder;
          history.expandedOlder = next.expandedOlder;
          pagination.syncOlderAvailability(cursorChanged);
          live.setStreamingItemKey(next.streamingKey);
          return next.visible;
        });
        stampCachedTimeline(threadId, page.agent?.updatedAt);
        if (settled) {
          live.setTurnFloor(live.currentTimelineFloor(visible));
        }
        if (needsReveal && (!visible || visible.length === 0)) view.stick();
        phase.stopLoading();
        switches.finishHandoff();
        buffer.setSessionBehind(session, session.behind && !live.subscribed());
        if (live.subscribed()) buffer.setSessionError(session, null);
        setHistoryVersion(`${threadId}:${epoch}:${snapMaxSeq}`);
        flush();
      };
      if (needsReveal) commitAndFlush();
      else preserveReadingPosition(commitAndFlush);
      setHydratingSnapshot(false);

      if (needsReveal) {
        view.grace(450);
        if (!changesThread && wasReadyNow) view.write();
        switches.revealAtBottom(session, arrive);
      } else if (wasInitial) {
        if (view.isStuck()) {
          view.grace(450);
          view.sync();
        }
      } else {
        (landed ?? view.write)();
      }
    };

    const refetch = async () => {
      const request = { turnEpoch: session.turnEpoch };
      latest = request;
      const isCurrent = () => session.isCurrent() && latest === request;
      activeRefetches++;
      try {
        await fetchTail(isCurrent, request.turnEpoch);
      } catch (err) {
        if (!isCurrent() || (session.state === "ready" && !session.behind)) return;
        const errText =
          !live.subscribed() && session.error !== null ? session.error : errorText(err);
        buffer.setSessionBehind(session, true);
        switches.failLoad(session, errText);
      } finally {
        if (latest === request) latest = null;
        activeRefetches--;
        if (!activeRefetches) recentLive.length = 0;
      }
    };

    const refreshTail = (missedEvents = false) => {
      if (missedEvents) buffer.setSessionBehind(session, true);
      if (session.state !== "subscribing") void refetch();
    };
    active = { session, refreshTail };

    const rewind = ({ seq, retireFromSeq }: TimelineRetirement) => {
      const retirement = { seq, retireFromSeq };
      const last = retireFromSeq - 1;
      const prune = (rows: TimelineItem[]) => pruneRetiredTimelineItems(rows, [retirement]);
      const kept = (entry: PendingLiveEntry) => entry.seq < retireFromSeq;
      history.pendingRetirements.push(retirement);
      history.bufferedOlder = prune(history.bufferedOlder);
      pagination.syncOlderAvailability();
      history.confirmedMaxSeq = Math.min(history.confirmedMaxSeq, last);
      live.setTurnFloor((prev) => {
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
      buffer.pendingLive = buffer.pendingLive.filter(kept);
      recentLive = recentLive.filter(kept);
      if (untrack(phase.renderedThreadId) === threadId) {
        preserveReadingPosition(() => {
          const visible = prune(untrack(items));
          setItems(visible);
          live.setStreamingItemKey((key) => settledStreamingKey(visible, key));
        });
      }
    };

    const replace = () => {
      history.confirmedEpoch = "";
      history.confirmedMaxSeq = -1;
      live.setTurnFloor(null);
      history.bufferedOlder = [];
      history.olderCursor = null;
      history.hasNetworkOlder = false;
      history.expandedOlder = false;
      pagination.syncOlderAvailability();
      history.pendingRetirements.length = 0;
      buffer.pendingLive = [];
      recentLive.length = 0;
    };
    try {
      const sub = live.subscribe(session, handle, {
        refreshTail,
        rewind,
        replace,
        retryFailedLoad: () => {
          if (session.state === "pending" && !latest && session.error !== null) {
            session.state = "retry";
            void refetch();
          }
        },
        record: (entry) => {
          if (activeRefetches) recentLive.push(entry);
        },
      });
      try {
        await sub.ready;
      } catch (err) {
        if (!session.isCurrent()) return;
        live.dropSubscription();
        throw err;
      }
      if (!session.isCurrent()) return;

      session.state = "pending";
      await refetch();
    } catch (err) {
      if (!session.isCurrent()) return;
      buffer.setSessionBehind(session, true);
      switches.failLoad(session, errorText(err));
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
    if (buffer.current?.error || !live.subscribed()) reload();
    else active?.refreshTail(showFailure);
  };

  const reloadIfUnsubscribed = (threadId: string) => {
    if (!live.subscribed() && threadId === options.threadId()) reload();
  };

  const bindConnection = () => {
    createEffect(
      options.connState,
      (stateValue, prev = buffer.initialConnection) => {
        if (stateValue === "connected") {
          buffer.droppedAt = null;
        } else {
          buffer.connDrops++;
          buffer.droppedAt ??= performance.now();
          if (buffer.current) buffer.current.live = false;
        }
        if (untrack(options.creating)) return;
        if (
          stateValue === "connected" &&
          (prev === "reconnecting" ||
            prev === "error" ||
            (prev === "connecting" && Boolean(buffer.current?.error)))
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
  };
  return {
    hydratingSnapshot,
    historyVersion,
    reload,
    resync,
    reloadIfUnsubscribed,
    load,
    bindConnection,
    refreshTail: () => active?.refreshTail(),
    reset: () => {
      if (active) releaseThreadSession(active.session.threadId, active.session);
      active = null;
    },
  };
}
