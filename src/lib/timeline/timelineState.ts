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
import { isStepItem, type TimelineTurnFloor } from "./turns";

export type TimelinePhase =
  | { kind: "idle" }
  | {
      kind: "switching";
      leaving: boolean;
      renderedThreadId: string | null;
      wasReady: boolean;
      error: string | null;
    }
  | {
      kind: "loading";
      renderedThreadId: string | null;
      fetching: boolean;
    }
  | {
      kind: "ready";
      renderedThreadId: string;
    }
  | {
      kind: "error";
      renderedThreadId: string;
      error: string;
      wasReady: boolean;
    };

export type TimelinePhaseEvent =
  | { type: "reset" }
  | { type: "show-thread"; threadId: string | null; error: string | null }
  | { type: "start-loading"; threadId: string }
  | { type: "stop-loading" }
  | { type: "mark-ready"; threadId: string }
  | { type: "start-switching" }
  | { type: "start-leaving" }
  | { type: "cancel-switching" }
  | { type: "show-error"; threadId: string; error: string }
  | { type: "set-error"; error: string | null };

export function phaseRenderedThreadId(phase: TimelinePhase): string | null {
  return phase.kind === "idle" ? null : phase.renderedThreadId;
}

export function phaseIsReady(phase: TimelinePhase): boolean {
  if (phase.kind === "ready") return true;
  if (phase.kind === "error" || phase.kind === "switching") return phase.wasReady;
  return false;
}

export function phaseIsLoading(phase: TimelinePhase): boolean {
  return phase.kind === "loading" && phase.fetching;
}

export function phaseIsSwitching(phase: TimelinePhase): boolean {
  return phase.kind === "switching";
}

export function phaseIsLeaving(phase: TimelinePhase): boolean {
  return phase.kind === "switching" && phase.leaving;
}

export function phaseLoadError(phase: TimelinePhase): string | null {
  if (phase.kind === "error" || phase.kind === "switching") return phase.error;
  return null;
}

export function reduceTimelinePhase(prev: TimelinePhase, event: TimelinePhaseEvent): TimelinePhase {
  switch (event.type) {
    case "reset":
      return prev.kind === "idle" ? prev : { kind: "idle" };
    case "show-thread": {
      if (event.threadId === null) return prev.kind === "idle" ? prev : { kind: "idle" };
      const ready = phaseIsReady(prev);
      if (event.error !== null) {
        if (
          prev.kind === "error" &&
          prev.renderedThreadId === event.threadId &&
          prev.error === event.error &&
          prev.wasReady === ready
        ) {
          return prev;
        }
        return {
          kind: "error",
          renderedThreadId: event.threadId,
          error: event.error,
          wasReady: ready,
        };
      }
      if (ready) {
        if (prev.kind === "ready" && prev.renderedThreadId === event.threadId) return prev;
        return { kind: "ready", renderedThreadId: event.threadId };
      }
      const fetching = prev.kind === "loading" ? prev.fetching : false;
      if (
        prev.kind === "loading" &&
        prev.renderedThreadId === event.threadId &&
        prev.fetching === fetching
      ) {
        return prev;
      }
      return {
        kind: "loading",
        renderedThreadId: event.threadId,
        fetching,
      };
    }
    case "start-loading":
      if (prev.kind === "loading" && prev.renderedThreadId === event.threadId && prev.fetching) {
        return prev;
      }
      return { kind: "loading", renderedThreadId: event.threadId, fetching: true };
    case "stop-loading":
      return prev.kind === "loading" && prev.fetching ? { ...prev, fetching: false } : prev;
    case "mark-ready": {
      const error = phaseLoadError(prev);
      if (error !== null && phaseRenderedThreadId(prev) === event.threadId) {
        if (prev.kind === "error" && prev.wasReady) return prev;
        return { kind: "error", renderedThreadId: event.threadId, error, wasReady: true };
      }
      if (prev.kind === "switching") {
        return prev.wasReady ? prev : { ...prev, wasReady: true };
      }
      if (prev.kind === "ready" && prev.renderedThreadId === event.threadId) return prev;
      return { kind: "ready", renderedThreadId: event.threadId };
    }
    case "start-switching":
      if (prev.kind === "switching") {
        return prev.leaving ? { ...prev, leaving: false } : prev;
      }
      return {
        kind: "switching",
        leaving: false,
        renderedThreadId: phaseRenderedThreadId(prev),
        wasReady: phaseIsReady(prev),
        error: phaseLoadError(prev),
      };
    case "start-leaving":
      return prev.kind === "switching" && !prev.leaving ? { ...prev, leaving: true } : prev;
    case "cancel-switching": {
      if (prev.kind !== "switching") return prev;
      if (prev.renderedThreadId === null) return { kind: "idle" };
      if (prev.error !== null) {
        return {
          kind: "error",
          renderedThreadId: prev.renderedThreadId,
          error: prev.error,
          wasReady: prev.wasReady,
        };
      }
      return prev.wasReady
        ? { kind: "ready", renderedThreadId: prev.renderedThreadId }
        : { kind: "loading", renderedThreadId: prev.renderedThreadId, fetching: false };
    }
    case "show-error":
      if (
        prev.kind === "error" &&
        prev.renderedThreadId === event.threadId &&
        prev.error === event.error &&
        prev.wasReady
      ) {
        return prev;
      }
      return {
        kind: "error",
        renderedThreadId: event.threadId,
        error: event.error,
        wasReady: true,
      };
    case "set-error": {
      if (prev.kind === "idle") return prev;
      if (prev.kind === "switching") {
        return prev.error === event.error ? prev : { ...prev, error: event.error };
      }
      if (event.error !== null) {
        if (prev.renderedThreadId === null) return prev;
        return {
          kind: "error",
          renderedThreadId: prev.renderedThreadId,
          error: event.error,
          wasReady: phaseIsReady(prev),
        };
      }
      if (prev.kind !== "error") return prev;
      return prev.wasReady
        ? { kind: "ready", renderedThreadId: prev.renderedThreadId }
        : { kind: "loading", renderedThreadId: prev.renderedThreadId, fetching: false };
    }
    default:
      return prev;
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

export function settledStreamingKey(
  items: readonly TimelineItem[],
  key: string | null,
): string | null {
  if (key === null) return null;
  const index = items.findIndex((item) => item.key === key);
  if (index < 0 || items[index]?.type !== "assistant_message") return null;
  for (let i = index + 1; i < items.length; i++) {
    const item = items[i];
    if (!item || !isStepItem(item)) return null;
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

function earliestSeq(items: readonly TimelineItem[]): number | null {
  let min = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const seq = typeof item.seqStart === "number" ? item.seqStart : item.seqEnd;
    if (typeof seq === "number" && seq < min) min = seq;
  }
  return Number.isFinite(min) ? min : null;
}

export function peelBufferedOlder(
  items: TimelineItem[],
  untilSeq?: number,
): { remaining: TimelineItem[]; chunk: TimelineItem[]; reachedUntil: boolean } {
  let remaining = items;
  const parts: TimelineItem[][] = [];
  let minSeq = Number.POSITIVE_INFINITY;
  while (remaining.length > 0) {
    const step = sliceCachedTimelineTail(remaining);
    parts.push(step.visible);
    remaining = step.older;
    const stepMin = earliestSeq(step.visible);
    if (stepMin !== null && stepMin < minSeq) minSeq = stepMin;
    if (untilSeq === undefined || (Number.isFinite(minSeq) && minSeq <= untilSeq)) break;
  }
  const chunk = parts.length === 1 ? (parts[0] ?? []) : parts.reverse().flat();
  return {
    remaining,
    chunk,
    reachedUntil: untilSeq === undefined || (Number.isFinite(minSeq) && minSeq <= untilSeq),
  };
}
