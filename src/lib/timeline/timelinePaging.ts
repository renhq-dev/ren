import {
  isThreadMessageItem,
  toTimelineItem,
  type RawTimelinePageEntry,
  type RawTimelinePageResult,
  type TimelineCursor,
  type TimelineItem,
  type TimelinePageFetchOptions,
  type TimelineRetirement,
} from "./timeline";

interface FetchTimelineMessagePageOptions {
  direction: "tail" | "before";
  cursor?: TimelineCursor | undefined;
  minMessages?: number | undefined;
  limit?: number | undefined;
  bridgeEpoch?: string | undefined;
  bridgeToSeq?: number | undefined;
  untilSeq?: number | undefined;
  shouldContinue?: (() => boolean) | undefined;
}

interface FetchTimelineMessagePageInput<TThread> extends FetchTimelineMessagePageOptions {
  firstPage?: Promise<RawTimelinePageResult<TThread>> | undefined;
}

interface TimelineMessagePage<TThread = unknown> {
  items: TimelineItem[];
  agent?: TThread | undefined;
  epoch: string;
  reset: boolean;
  staleCursor: boolean;
  gapReset: boolean;
  minEntrySeq: number;
  maxEntrySeq: number;
  windowMaxSeq: number;
  startCursor: TimelineCursor | null;
  hasOlder: boolean;
  retirements: TimelineRetirement[];
  aborted: boolean;
}

export const TIMELINE_BATCH_LIMIT = 150;
export const FIRST_TAIL_REQUEST: TimelinePageFetchOptions = {
  direction: "tail",
  limit: TIMELINE_BATCH_LIMIT,
  wholeTurns: true,
};
export const TIMELINE_TARGET_MESSAGES = 20;
const TIMELINE_MAX_PAGES = 12;

export function sameTimelineCursor(
  a: TimelineCursor | null | undefined,
  b: TimelineCursor | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.epoch === b.epoch && a.seq === b.seq;
}

export function isVisibleMessageItem(item: TimelineItem): boolean {
  if (item.type === "user_message" || item.type === "error") return true;
  if (isThreadMessageItem(item)) return true;
  if (item.type === "assistant_message") {
    return Boolean(item.text?.trim());
  }
  return false;
}

function isTurnTriggerItem(item: TimelineItem): boolean {
  return item.type === "user_message" || isThreadMessageItem(item);
}

function splitsSteeredReply(items: readonly TimelineItem[], cut: number): boolean {
  if (cut <= 0 || cut >= items.length) return false;
  let right = cut;
  while (right < items.length && items[right]?.type === "user_message") right++;
  const rightItem = items.at(right);
  if (rightItem?.type !== "assistant_message" || !rightItem.messageId) return false;
  let left = cut - 1;
  while (left >= 0 && items[left]?.type === "user_message") left--;
  const leftItem = left >= 0 ? items[left] : undefined;
  if (leftItem?.type !== "assistant_message" || leftItem.messageId !== rightItem.messageId) {
    return false;
  }
  let coveredThrough = leftItem.seqEnd ?? -1;
  for (let i = left + 1; i < right; i++) {
    coveredThrough = Math.max(coveredThrough, items[i]?.seqEnd ?? -1);
  }
  return rightItem.seqStart === undefined || coveredThrough + 1 === rightItem.seqStart;
}

export function sliceCachedTimelineTail(
  items: TimelineItem[],
  targetMessages = TIMELINE_TARGET_MESSAGES,
): { older: TimelineItem[]; visible: TimelineItem[] } {
  if (targetMessages <= 0 || items.length === 0) {
    return { older: [], visible: items };
  }

  let visibleCount = 0;
  let minCut = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || !isVisibleMessageItem(item)) continue;
    visibleCount++;
    if (visibleCount === targetMessages) {
      minCut = i;
    }
  }

  if (visibleCount <= targetMessages) {
    return { older: [], visible: items };
  }

  let cut = minCut;
  while (cut > 0) {
    const cutItem = items[cut];
    if (cutItem && isTurnTriggerItem(cutItem) && !splitsSteeredReply(items, cut)) break;
    cut--;
  }

  return {
    older: items.slice(0, cut),
    visible: items.slice(cut),
  };
}

export function mapRawPageEntries(
  entries: readonly RawTimelinePageEntry[],
  epoch: string,
): { items: TimelineItem[]; minSeq: number; maxSeq: number } {
  let minSeq = Number.POSITIVE_INFINITY;
  let maxSeq = -1;
  const items = entries.map(({ item, timestamp, seqStart, seqEnd, rejected }) => {
    minSeq = Math.min(minSeq, seqStart);
    maxSeq = Math.max(maxSeq, seqEnd);
    return toTimelineItem(item, `${epoch}:${seqStart}`, timestamp, {
      epoch,
      seqStart,
      seqEnd,
      ...(rejected ? { rejected: true } : {}),
    });
  });
  return { items, minSeq, maxSeq };
}

export async function fetchTimelineMessagePage<TThread = unknown>(
  fetchPage: (opts: TimelinePageFetchOptions) => Promise<RawTimelinePageResult<TThread>>,
  options: FetchTimelineMessagePageInput<TThread>,
): Promise<TimelineMessagePage<TThread>> {
  const limit = options.limit ?? TIMELINE_BATCH_LIMIT;
  const minMessages = options.minMessages ?? TIMELINE_TARGET_MESSAGES;
  const untilSeq = options.untilSeq ?? Number.POSITIVE_INFINITY;
  const shouldContinue = options.shouldContinue ?? (() => true);

  const first = await (options.firstPage ??
    fetchPage({
      direction: options.direction,
      ...(options.direction === "before" && options.cursor !== undefined
        ? { cursor: options.cursor }
        : {}),
      limit,
      wholeTurns: true,
    }));

  const epoch = first.epoch;
  const firstMapped = mapRawPageEntries(first.entries, epoch);
  const windowMaxSeq = first.window.maxSeq;
  let startCursor: TimelineCursor | null = first.startCursor;
  let hasOlder = first.hasOlder && startCursor !== null;
  let minEntrySeq = firstMapped.minSeq;
  const maxEntrySeq = firstMapped.maxSeq;
  let visibleCount = firstMapped.items.filter(isVisibleMessageItem).length;
  const chunks: TimelineItem[][] = [firstMapped.items];
  const retirements: TimelineRetirement[] = first.retirements ? [...first.retirements] : [];

  const abortedResult = (): TimelineMessagePage<TThread> => ({
    items: [],
    agent: first.agent,
    epoch,
    reset: first.reset,
    staleCursor: false,
    gapReset: false,
    minEntrySeq,
    maxEntrySeq,
    windowMaxSeq,
    startCursor,
    hasOlder,
    retirements,
    aborted: true,
  });

  if (!shouldContinue()) {
    return abortedResult();
  }

  if (options.direction === "before" && (first.staleCursor || first.reset)) {
    return {
      items: [],
      agent: first.agent,
      epoch,
      reset: first.reset,
      staleCursor: first.staleCursor,
      gapReset: false,
      minEntrySeq: Number.POSITIVE_INFINITY,
      maxEntrySeq: -1,
      windowMaxSeq,
      startCursor: null,
      hasOlder: false,
      retirements,
      aborted: false,
    };
  }

  const bridgeToSeq =
    options.direction === "tail" &&
    !first.reset &&
    Boolean(options.bridgeEpoch && epoch === options.bridgeEpoch) &&
    typeof options.bridgeToSeq === "number" &&
    options.bridgeToSeq >= 0
      ? options.bridgeToSeq
      : null;

  let pages = 1;
  const needsMore = () => {
    if (!hasOlder || !startCursor) return false;
    if (bridgeToSeq !== null) {
      return Number.isFinite(minEntrySeq) && minEntrySeq > bridgeToSeq + 1;
    }
    return visibleCount < minMessages || minEntrySeq > untilSeq;
  };

  let staleMidLoop = false;
  while (pages < TIMELINE_MAX_PAGES && needsMore()) {
    const prevCursor = startCursor;
    if (!prevCursor) break;
    const next = await fetchPage({
      direction: "before",
      cursor: prevCursor,
      limit,
      wholeTurns: true,
    });
    pages++;

    if (!shouldContinue()) {
      return abortedResult();
    }

    if (next.reset || next.staleCursor || next.epoch !== epoch) {
      staleMidLoop = true;
      break;
    }

    if (next.retirements && next.retirements.length > 0) {
      retirements.push(...next.retirements);
    }

    if (next.entries.length === 0) {
      hasOlder = false;
      startCursor = null;
      break;
    }

    const nextMapped = mapRawPageEntries(next.entries, epoch);
    chunks.push(nextMapped.items);
    if (nextMapped.minSeq < minEntrySeq) minEntrySeq = nextMapped.minSeq;
    visibleCount += nextMapped.items.filter(isVisibleMessageItem).length;

    const nextCursor = next.startCursor;
    if (
      !next.hasOlder ||
      !nextCursor ||
      (nextCursor.epoch === prevCursor.epoch && nextCursor.seq >= prevCursor.seq)
    ) {
      hasOlder = false;
      startCursor = null;
      break;
    }
    startCursor = nextCursor;
  }

  const items = chunks.length === 1 ? (chunks[0] ?? []) : chunks.reverse().flat();
  const gapReset =
    bridgeToSeq !== null &&
    Number.isFinite(minEntrySeq) &&
    minEntrySeq > bridgeToSeq + 1 &&
    hasOlder;

  return {
    items,
    agent: first.agent,
    epoch,
    reset: first.reset,
    staleCursor: staleMidLoop,
    gapReset,
    minEntrySeq,
    maxEntrySeq,
    windowMaxSeq,
    startCursor,
    hasOlder,
    retirements,
    aborted: false,
  };
}
