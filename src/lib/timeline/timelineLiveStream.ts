import { createMemo, createSignal, untrack } from "solid-js";
import type { RenThreadHandle } from "../daemon/client";
import { isTurnActive } from "../daemon/threads";
import { toTimelineItem, type TimelineRetirement } from "./timeline";
import type { TimelineBuffer } from "./timelineBuffer";
import type { TimelinePagination } from "./timelinePagination";
import { stripReplacedTimelineKeys } from "./timelineReconcile";
import {
  applyLiveBatch,
  computeTimelineFloor,
  type LoadSession,
  type PendingLiveEntry,
} from "./timelineState";
import type { TimelineTurnFloor } from "./turns";

interface StreamSync {
  refreshTail: (missedEvents?: boolean) => void;
  retryFailedLoad: () => void;
  rewind: (retirement: TimelineRetirement) => void;
  replace: () => void;
  record: (entry: PendingLiveEntry) => void;
}

export type TimelineLiveStream = ReturnType<typeof createTimelineLiveStream>;

export function createTimelineLiveStream(
  buffer: TimelineBuffer,
  pagination: TimelinePagination,
  cancelSwitchHold: () => void,
) {
  const {
    options,
    history,
    phase,
    request,
    targetId,
    items,
    commitItems,
    preserveReadingPosition,
    setSessionError,
    setSessionBehind,
  } = buffer;
  const { view } = options;
  const { renderedThreadId, ready, switching } = phase;
  const { syncOlderAvailability } = pagination;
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
  const clockResets = createMemo<number>((prev = 0) => {
    targetId();
    return prev + 1;
  });
  let newTurnBoundary = false;
  let unsub: (() => void) | null = null;

  let liveFrame = 0;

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

  const landLive = (threadId: string, entries: readonly PendingLiveEntry[], snapshot?: boolean) => {
    if (!untrack(ready) || untrack(switching) || untrack(renderedThreadId) !== threadId)
      return undefined;
    return view.landLive?.(
      threadId,
      entries.map(({ item }) => item),
      snapshot,
    );
  };

  const flushPendingLive = (session: LoadSession) => {
    cancelSwitchHold();
    cancelLiveFlush();
    if (buffer.pendingLive.length === 0 || !session.isCurrent()) {
      buffer.pendingLive = [];
      return;
    }
    const batchEntries = buffer.pendingLive;
    buffer.pendingLive = [];
    let nextStreamingKey: string | null | undefined;
    const landed = landLive(session.threadId, batchEntries);

    preserveReadingPosition(() => {
      commitItems(session, (prev) => {
        const applied = applyLiveBatch(prev, batchEntries);
        nextStreamingKey = applied.streamingKey;
        const next = applied.items;
        const deduped = stripReplacedTimelineKeys(history.bufferedOlder, next);
        if (deduped !== history.bufferedOlder) {
          history.bufferedOlder = deduped;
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
    buffer.pendingLive.push(entry);
    if (session.state === "ready" && !liveFrame) {
      liveFrame = view.requestFrame(() => flushPendingLive(session));
    }
  };

  const commitPendingLive = () => {
    if (buffer.current?.state === "ready" && buffer.pendingLive.length > 0)
      flushPendingLive(buffer.current);
  };

  const currentTimelineFloor = (visible = untrack(items)) =>
    computeTimelineFloor(
      history.confirmedEpoch,
      history.confirmedMaxSeq,
      visible,
      buffer.pendingLive,
    );

  const subscribe = (session: LoadSession, handle: RenThreadHandle, sync: StreamSync) => {
    const { threadId } = session;
    const { refreshTail, rewind } = sync;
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
          session.turnEpoch++;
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
          session.turnEpoch++;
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
          sync.replace();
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

      sync.retryFailedLoad();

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

        sync.record(entry);
        enqueueLiveEntry(session, entry);
      }
    });

    unsub = sub;
    return sub;
  };

  const reset = () => {
    cancelLiveFlush();
    buffer.pendingLive = [];
    newTurnBoundary = false;
  };
  return {
    status,
    streamBusy,
    setStreamBusy,
    streamingItemKey,
    setStreamingItemKey,
    liveTurnStartMs,
    turnFloor,
    setTurnFloor,
    turnCompletions,
    clockResets,
    commitPendingLive,
    landLive,
    cancelLiveFlush,
    currentTimelineFloor,
    clearStartingIfSettled,
    subscribe,
    dropSubscription,
    reset,
    subscribed: () => Boolean(unsub),
  };
}
