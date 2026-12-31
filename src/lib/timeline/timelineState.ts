import type { RenThreadHandle } from "../daemon/client";
import type { BottomAnchor } from "../motion/scrollAnchor";
import type { TimelineCursor, TimelineItem, TimelineRetirement } from "./timeline";
import { sliceCachedTimelineTail, TIMELINE_BATCH_LIMIT } from "./timelinePaging";
import {
  filterTimelineOlderPrefix,
  mergeTimelineItem,
  mergeTimelineTailPage,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import { timelineStep, type TimelineTurnFloor } from "./turns";

export type TimelinePhase =
  | { kind: "idle" }
  | { kind: "loading" | "pending" | "ready"; renderedThreadId: string }
  | { kind: "error"; renderedThreadId: string; error: string; wasReady: boolean }
  | {
      kind: "switching";
      renderedThreadId: string | null;
      error: string | null;
      wasReady: boolean;
      leaving: boolean;
    };

export type TimelinePhaseEvent =
  | { type: "show-thread"; threadId: string | null; error: string | null }
  | { type: "start-loading"; threadId: string }
  | { type: "stop-loading" }
  | { type: "mark-ready"; threadId: string }
  | { type: "start-switching" }
  | { type: "start-leaving" }
  | { type: "cancel-switching" }
  | { type: "set-error"; error: string | null };

export function phaseRenderedThreadId(phase: TimelinePhase): string | null {
  return phase.kind === "idle" ? null : phase.renderedThreadId;
}

export function phaseIsReady(phase: TimelinePhase): boolean {
  return "wasReady" in phase ? phase.wasReady : phase.kind === "ready";
}

export function phaseLoadError(phase: TimelinePhase): string | null {
  return "error" in phase ? phase.error : null;
}

function showThread(
  prev: TimelinePhase,
  renderedThreadId: string | null,
  error: string | null,
): TimelinePhase {
  if (
    prev.kind !== "switching" &&
    phaseRenderedThreadId(prev) === renderedThreadId &&
    phaseLoadError(prev) === error
  )
    return prev;
  if (renderedThreadId === null) return prev.kind === "idle" ? prev : { kind: "idle" };
  const wasReady = phaseIsReady(prev);
  if (error !== null) return { kind: "error", renderedThreadId, error, wasReady };
  return {
    kind: wasReady ? "ready" : prev.kind === "loading" ? "loading" : "pending",
    renderedThreadId,
  };
}

export function reduceTimelinePhase(prev: TimelinePhase, event: TimelinePhaseEvent): TimelinePhase {
  switch (event.type) {
    case "show-thread":
      return showThread(prev, event.threadId, event.error);
    case "start-loading":
      return { kind: "loading", renderedThreadId: event.threadId };
    case "stop-loading":
      return prev.kind === "loading" ? { ...prev, kind: "pending" } : prev;
    case "mark-ready": {
      const renderedThreadId = event.threadId;
      const error = phaseLoadError(prev);
      if (error !== null && phaseRenderedThreadId(prev) === renderedThreadId)
        return { kind: "error", renderedThreadId, error, wasReady: true };
      if (prev.kind === "switching") return { ...prev, wasReady: true };
      return prev.kind === "ready" && prev.renderedThreadId === renderedThreadId
        ? prev
        : { kind: "ready", renderedThreadId };
    }
    case "start-switching":
      return {
        kind: "switching",
        leaving: false,
        renderedThreadId: phaseRenderedThreadId(prev),
        wasReady: phaseIsReady(prev),
        error: phaseLoadError(prev),
      };
    case "start-leaving":
      return prev.kind === "switching" ? { ...prev, leaving: true } : prev;
    case "cancel-switching":
      return prev.kind === "switching" ? showThread(prev, prev.renderedThreadId, prev.error) : prev;
    case "set-error":
      return prev.kind === "switching"
        ? { ...prev, error: event.error }
        : showThread(prev, phaseRenderedThreadId(prev), event.error);
    default:
      return event satisfies never;
  }
}

export type OlderPageState =
  | { kind: "exhausted" }
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string };

export interface PendingLiveEntry extends TimelineCursor {
  item: TimelineItem;
  allowAppend: boolean;
}

export interface LoadSession {
  threadId: string;
  isCurrent: () => boolean;
  creating: boolean;
  subscribed: boolean;
  landing: "waiting" | "arrived" | "extended";
  live: boolean;
  error: string | null;
  behind: boolean;
}

export interface EarlyTail {
  turnEpoch: number;
  page: ReturnType<RenThreadHandle["timeline"]["refetch"]>;
}

export interface LoadRunState {
  refetchSeq: number;
  pendingRefetch: number;
  activeRefetches: number;
  turnEpoch: number;
  initialDone: boolean;
  retriedInitial: boolean;
  earlyTail: EarlyTail | null;
  pendingRetirements: TimelineRetirement[];
  earlyEvents: PendingLiveEntry[];
  recentLive: PendingLiveEntry[];
}

export interface TimelineSessionView extends Pick<
  BottomAnchor,
  "grace" | "stick" | "write" | "sync" | "follow" | "isStuck" | "holdOffset"
> {
  measure: (items: readonly TimelineItem[], threadId: string) => Promise<void>;
  requestFrame: (run: () => void) => number;
  cancelFrame: (id: number) => void;
  reveal: (
    isCurrent: () => boolean,
    shown: () => void,
    arrive: boolean,
    fromOpacity?: number,
  ) => void;
  beforeWrite?: () => void;
  holdReadingAnchor?: BottomAnchor["holdReadingAnchor"];
  landLive?: (threadId: string, items: readonly TimelineItem[], snapshot?: boolean) => () => void;
  reset: () => void;
}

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
  prev: TimelineItem[],
  entries: readonly PendingLiveEntry[],
): { items: TimelineItem[]; streamingKey: string | null | undefined } {
  let acc = prev;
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

export function settledStreamingKey(
  items: readonly TimelineItem[],
  key: string | null,
): string | null {
  if (key === null) return null;
  const index = items.findIndex((item) => item.key === key);
  if (index < 0 || items[index]?.type !== "assistant_message") return null;
  for (let i = index + 1; i < items.length; i++) {
    const item = items[i];
    if (!item || !timelineStep(item)) return null;
  }
  return key;
}

interface TimelineTailState {
  visible: TimelineItem[];
  bufferedOlder: TimelineItem[];
  olderCursor: TimelineCursor | null;
  hasNetworkOlder: boolean;
  expandedOlder: boolean;
  streamingKey: string | null;
}

export function computeTimelineTail(
  current: TimelineTailState,
  page: {
    items: readonly TimelineItem[];
    epoch: string;
    startCursor: TimelineCursor | null;
    hasOlder: boolean;
  },
  options: {
    pageMinSeq: number;
    reset: boolean;
    retirements: readonly TimelineRetirement[] | undefined;
    uncovered: readonly PendingLiveEntry[];
    slice: boolean;
  },
): TimelineTailState {
  const { pageMinSeq, reset, retirements, uncovered, slice } = options;
  const prefix = filterTimelineOlderPrefix(
    current.bufferedOlder,
    page.items,
    page.epoch,
    pageMinSeq,
    reset,
    retirements,
  );
  const base = mergeTimelineTailPage(
    current.visible,
    page.items,
    page.epoch,
    pageMinSeq,
    reset,
    retirements,
  );
  const usePageCursor = reset || (prefix.length === 0 && base.length === page.items.length);
  const { items, streamingKey } = applyLiveBatch(base, uncovered);
  const { older, visible } = slice ? sliceCachedTimelineTail(items) : { older: [], visible: items };
  const kept = uncovered.length || older.length ? stripReplacedTimelineKeys(prefix, items) : prefix;
  return {
    visible,
    bufferedOlder: older.length ? [...kept, ...older] : kept,
    olderCursor: usePageCursor ? page.startCursor : current.olderCursor,
    hasNetworkOlder: usePageCursor
      ? Boolean(page.hasOlder && page.startCursor)
      : current.hasNetworkOlder,
    expandedOlder: reset ? items.length > TIMELINE_BATCH_LIMIT : current.expandedOlder,
    streamingKey: settledStreamingKey(
      visible,
      streamingKey === undefined ? current.streamingKey : streamingKey,
    ),
  };
}

export function computeTimelineFloor(
  confirmedEpoch: string,
  confirmedMaxSeq: number,
  items: readonly TimelineItem[],
  pendingLive: readonly PendingLiveEntry[],
  earlyEvents: readonly PendingLiveEntry[],
): TimelineTurnFloor | null {
  let floorEpoch = confirmedEpoch;
  let floorSeq = confirmedMaxSeq;
  const scanItem = (item: TimelineItem) => {
    const itemSeq = item.seqEnd ?? item.seqStart;
    if (!item.epoch || typeof itemSeq !== "number") return;
    if (!floorEpoch || item.epoch !== floorEpoch) {
      floorEpoch = item.epoch;
      floorSeq = itemSeq;
    } else if (itemSeq > floorSeq) {
      floorSeq = itemSeq;
    }
  };
  for (const item of items) scanItem(item);
  for (const entry of pendingLive) scanItem(entry.item);
  for (const entry of earlyEvents) scanItem(entry.item);
  return floorEpoch && floorSeq >= 0 ? { epoch: floorEpoch, seq: floorSeq } : null;
}

export function dropRetired(entries: PendingLiveEntry[], retireFrom: number): void {
  for (let k = entries.length - 1; k >= 0; k--) {
    if ((entries[k]?.seq ?? -1) >= retireFrom) entries.splice(k, 1);
  }
}

export function peelBufferedOlder(
  items: TimelineItem[],
  untilSeq?: number,
): { remaining: TimelineItem[]; chunk: TimelineItem[]; reachedUntil: boolean } {
  let remaining = items;
  const parts: TimelineItem[][] = [];
  let reachedUntil = untilSeq === undefined;
  while (remaining.length > 0) {
    const step = sliceCachedTimelineTail(remaining);
    parts.push(step.visible);
    remaining = step.older;
    reachedUntil =
      untilSeq === undefined ||
      step.visible.some((item) => (item.seqStart ?? item.seqEnd ?? Infinity) <= untilSeq);
    if (reachedUntil) break;
  }
  return {
    remaining,
    chunk: parts.length === 1 ? (parts[0] ?? []) : parts.reverse().flat(),
    reachedUntil,
  };
}
