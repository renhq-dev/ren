import { createMemo, createSignal } from "solid-js";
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

type TimelinePhase =
  | { kind: "idle"; threadId: null; error: null }
  | { kind: "loading"; threadId: string; error: null }
  | { kind: "pending" | "ready"; threadId: string; error: string | null }
  | {
      kind: "switching";
      threadId: string | null;
      error: string | null;
      ready: boolean;
      leaving: boolean;
    };

const IDLE: TimelinePhase = { kind: "idle", threadId: null, error: null };

const isReady = (phase: TimelinePhase) =>
  phase.kind === "switching" ? phase.ready : phase.kind === "ready";

function shown(prev: TimelinePhase, threadId: string | null, error: string | null): TimelinePhase {
  if (threadId === null) return IDLE;
  if (prev.kind !== "switching" && prev.threadId === threadId && prev.error === error) return prev;
  if (prev.kind === "loading" && error === null) return { kind: "loading", threadId, error };
  return { kind: isReady(prev) ? "ready" : "pending", threadId, error };
}

export function createTimelinePhase(
  target?: () => string | null,
  cached?: () => string | undefined,
  holding?: () => boolean,
) {
  const [phase, setPhase] = createSignal((prev: TimelinePhase = IDLE): TimelinePhase => {
    const id = target?.();
    if (!id) return IDLE;
    if (cached?.() === id) return { kind: "ready", threadId: id, error: null };
    if (prev.threadId === id) return prev.kind === "switching" ? shown(prev, id, prev.error) : prev;
    if (prev.threadId === null && !holding?.())
      return { kind: "loading", threadId: id, error: null };
    return prev.kind === "switching"
      ? prev
      : { ...prev, kind: "switching", ready: isReady(prev), leaving: false };
  });
  const stopLoading = (prev: TimelinePhase): TimelinePhase =>
    prev.kind === "loading" ? { ...prev, kind: "pending" } : prev;
  const renderedThreadId = createMemo(() => phase().threadId);
  const loadError = createMemo(() => phase().error);
  const ready = createMemo(() => isReady(phase()));
  const loading = createMemo(() => phase().kind === "loading");
  const switching = createMemo(() => phase().kind === "switching");
  const leaving = createMemo(() => {
    const current = phase();
    return current.kind === "switching" && current.leaving;
  });
  return {
    renderedThreadId,
    loadError,
    ready,
    loading,
    switching,
    leaving,
    show: (threadId: string | null, error: string | null) =>
      setPhase((prev) => shown(prev, threadId, error)),
    startLoading: (threadId: string) =>
      setPhase((prev) =>
        prev.kind === "loading" && prev.threadId === threadId
          ? prev
          : { kind: "loading", threadId, error: null },
      ),
    stopLoading: () => setPhase(stopLoading),
    markReady: (threadId: string) =>
      setPhase((prev) => {
        if (prev.kind === "ready" && prev.threadId === threadId) return prev;
        const error = prev.threadId === threadId ? prev.error : null;
        if (prev.kind === "switching" && error === null) return { ...prev, ready: true };
        return { kind: "ready", threadId, error };
      }),
    startSwitching: () =>
      setPhase((prev) =>
        prev.kind === "switching"
          ? prev
          : {
              ...prev,
              kind: "switching",
              ready: isReady(prev),
              leaving: false,
            },
      ),
    startLeaving: () =>
      setPhase((prev) => (prev.kind === "switching" ? { ...prev, leaving: true } : prev)),
    resume: () =>
      setPhase((prev) =>
        prev.kind === "switching" ? shown(prev, prev.threadId, prev.error) : stopLoading(prev),
      ),
    setError: (error: string | null) =>
      setPhase((prev) =>
        prev.kind === "switching" ? { ...prev, error } : shown(prev, prev.threadId, error),
      ),
  };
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
  state: "creating" | "subscribing" | "pending" | "retry" | "ready";
  landing: "waiting" | "arrived" | "extended";
  live: boolean;
  error: string | null;
  behind: boolean;
}

export interface EarlyTail {
  turnEpoch: number;
  page: ReturnType<RenThreadHandle["timeline"]["refetch"]>;
}

export interface TimelineSessionView extends Pick<
  BottomAnchor,
  "grace" | "stick" | "write" | "sync" | "isStuck" | "holdOffset"
> {
  isWarm?: (items: readonly TimelineItem[], threadId: string) => boolean;
  measure: (items: readonly TimelineItem[], threadId: string) => Promise<void>;
  requestFrame: (run: () => void) => number;
  cancelFrame: (id: number) => void;
  reveal: (isCurrent: () => boolean, shown: () => void, arrive: boolean) => void;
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
  const replacePrefix = reset || !page.hasOlder;
  const prefix = filterTimelineOlderPrefix(
    current.bufferedOlder,
    page.items,
    page.epoch,
    pageMinSeq,
    replacePrefix,
    retirements,
  );
  const base = mergeTimelineTailPage(
    current.visible,
    page.items,
    page.epoch,
    pageMinSeq,
    replacePrefix,
    retirements,
  );
  const usePageCursor = replacePrefix || (prefix.length === 0 && base.length === page.items.length);
  const { items, streamingKey } = applyLiveBatch(base, uncovered);
  const head = current.visible[0];
  const cut =
    !reset && head?.epoch === page.epoch ? items.findIndex((item) => item.key === head.key) : -1;
  const { older, visible } =
    slice || (!reset && cut < 0 && retirements?.length)
      ? sliceCachedTimelineTail(items)
      : cut > 0
        ? { older: items.slice(0, cut), visible: items.slice(cut) }
        : { older: [], visible: items };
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
  return floorEpoch && floorSeq >= 0 ? { epoch: floorEpoch, seq: floorSeq } : null;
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
