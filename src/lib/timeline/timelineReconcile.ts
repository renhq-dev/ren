import { sameValue } from "../sameValue";
import type {
  OptimisticTimelineEntry,
  TimelineItem,
  ToolItem,
  UserItem,
  TimelineRetirement,
  UserImageRef,
} from "./timeline";

function sameTimelineEpoch(a: string | undefined, b: string | undefined): boolean {
  return !a || !b || a === b;
}

function toolCallSeqOverlap(a: ToolItem, b: ToolItem): boolean {
  return (
    (a.seqStart ?? a.seqEnd ?? -Infinity) <= (b.seqEnd ?? b.seqStart ?? Infinity) &&
    (b.seqStart ?? b.seqEnd ?? -Infinity) <= (a.seqEnd ?? a.seqStart ?? Infinity)
  );
}

function uniqueTimelineKey(baseKey: string, index: number, usedKeys: ReadonlySet<string>): string {
  if (!usedKeys.has(baseKey)) return baseKey;
  let suffix = 1;
  let uniqueKey = `${baseKey}#${index}`;
  while (usedKeys.has(uniqueKey)) uniqueKey = `${baseKey}#${index}:${++suffix}`;
  return uniqueKey;
}

function continuesCall(prev: ToolItem, next: ToolItem): boolean {
  return (
    prev.status === "running" ||
    (next.status !== "running" &&
      !!prev.startTimestamp &&
      prev.name === next.name &&
      toolCallSeqOverlap(prev, next))
  );
}

function callStart(prev: ToolItem, next: ToolItem) {
  return (
    prev.startTimestamp ??
    (next.status !== "running" || next.timestamp !== prev.timestamp ? prev.timestamp : undefined)
  );
}

function mergeCall(prev: ToolItem, next: ToolItem): ToolItem {
  const merged = { ...next, key: prev.key };
  if (next.detail.type === "unknown" && prev.detail.type !== "unknown") merged.detail = prev.detail;
  if (!continuesCall(prev, next)) return merged;
  const start = callStart(prev, next);
  if (start) merged.startTimestamp = start;
  if (prev.seqStart !== undefined)
    merged.seqStart = Math.min(prev.seqStart, next.seqStart ?? Infinity);
  const end = Math.max(
    prev.seqEnd ?? prev.seqStart ?? -Infinity,
    next.seqEnd ?? next.seqStart ?? -Infinity,
  );
  if (Number.isFinite(end)) merged.seqEnd = end;
  return merged;
}

export function mergeTimelineItem(
  prev: readonly TimelineItem[],
  incoming: TimelineItem,
  allowStreamAppend = true,
): TimelineItem[] {
  if (incoming.type === "tool_call" && incoming.callId) {
    for (let i = prev.length - 1; i >= 0; i--) {
      const item = prev[i];
      if (item?.type === "provider_switch") break;
      if (
        item?.type === "tool_call" &&
        item.callId === incoming.callId &&
        sameTimelineEpoch(item.epoch, incoming.epoch)
      ) {
        return prev.with(i, mergeCall(item, incoming));
      }
    }
  } else if (incoming.type === "user_message" && incoming.key.startsWith("user:")) {
    const idx = prev.findIndex((p) => p.key === incoming.key);
    if (idx !== -1) return prev.with(idx, incoming);
  } else if (incoming.type === "assistant_message" || incoming.type === "reasoning") {
    const last = prev.at(-1);
    const sameStream =
      allowStreamAppend &&
      last?.type === incoming.type &&
      (incoming.type === "reasoning" ||
        last.type === "reasoning" ||
        !incoming.messageId ||
        !last.messageId ||
        last.messageId === incoming.messageId);
    const anchored = prev.findLastIndex((p) => p.key === incoming.key && p.type === incoming.type);
    const target = anchored === -1 && sameStream ? prev.length - 1 : anchored;
    const item = prev[target];
    if (item?.type === "assistant_message" || item?.type === "reasoning") {
      const merged = { ...item, text: item.text + incoming.text };
      const end = Math.max(
        item.seqEnd ?? item.seqStart ?? -Infinity,
        incoming.seqEnd ?? incoming.seqStart ?? -Infinity,
      );
      if (Number.isFinite(end)) merged.seqEnd = end;
      if (incoming.timestamp !== undefined) merged.timestamp = incoming.timestamp;
      return prev.with(target, merged);
    }
  }

  if (!prev.some((p) => p.key === incoming.key)) return [...prev, incoming];
  const key = uniqueTimelineKey(incoming.key, prev.length, new Set(prev.map((p) => p.key)));
  return [...prev, { ...incoming, key }];
}

function sameImages(a?: readonly UserImageRef[], b?: readonly UserImageRef[]): boolean {
  return (
    a === b ||
    (!!a &&
      a.length === b?.length &&
      a.every(({ id, path }, i) => id === b[i]?.id && path === b[i].path))
  );
}

function sameItemContent(a: TimelineItem, b: TimelineItem): boolean {
  if (a === b) return true;
  if (a.type === "user_message" && b.type === "user_message") {
    const { key: _a, images: left, attachments: _left, draftThreadLinks: _draftA, ...first } = a;
    const { key: _b, images: right, attachments: _right, draftThreadLinks: _draftB, ...second } = b;
    return sameImages(left, right) && sameValue(first, second);
  }
  if (a.key === b.key) return sameValue(a, b);
  return sameValue({ ...a, key: b.key }, b);
}

function signature(item: TimelineItem): string {
  const id = item.type === "tool_call" ? item.callId : "messageId" in item ? item.messageId : "";
  return `${item.type}\0${id}\0${"text" in item ? item.text : ""}`;
}

export function reconcileTimelineItems(
  prev: readonly TimelineItem[],
  next: readonly TimelineItem[],
): TimelineItem[] {
  const byKey = new Map<string, TimelineItem>();
  const bySignature = new Map<string, TimelineItem[]>();
  for (const item of prev) {
    byKey.set(item.key, item);
    const sig = signature(item);
    const list = bySignature.get(sig);
    if (list) list.push(item);
    else bySignature.set(sig, [item]);
  }

  const used = new Set<TimelineItem>();
  const keys = new Set<string>();
  return next.map((incoming, index) => {
    let item = incoming;
    let match = byKey.get(incoming.key);
    if (incoming.type === "tool_call" && incoming.callId) {
      match = bySignature
        .get(signature(incoming))
        ?.find(
          (c): c is ToolItem =>
            c.type === "tool_call" &&
            !used.has(c) &&
            sameTimelineEpoch(c.epoch, incoming.epoch) &&
            toolCallSeqOverlap(c, incoming),
        );
      if (match) {
        const start =
          incoming.startTimestamp ??
          (continuesCall(match, incoming) ? callStart(match, incoming) : undefined);
        if (start && start !== incoming.startTimestamp)
          item = { ...incoming, startTimestamp: start };
        if (!keys.has(match.key) && match.key !== item.key) item = { ...item, key: match.key };
      }
    } else if (!match || used.has(match) || match.type !== item.type) {
      match = bySignature
        .get(signature(incoming))
        ?.find((c) => !used.has(c) && !keys.has(c.key) && sameItemContent(c, incoming));
      if (match) item = match;
    }
    if (match) {
      used.add(match);
      if (!keys.has(match.key) && sameItemContent(match, item)) item = match;
    }
    const key = uniqueTimelineKey(item.key, index, keys);
    keys.add(key);
    return key === item.key ? item : { ...item, key };
  });
}

function isRetiredItem(
  item: TimelineItem,
  retirements: readonly TimelineRetirement[] | undefined,
): boolean {
  const anchor = item.seqStart ?? item.seqEnd;
  return (
    anchor !== undefined && !!retirements?.some((r) => anchor >= r.retireFromSeq && anchor < r.seq)
  );
}

export function pruneRetiredTimelineItems<T extends readonly TimelineItem[]>(
  items: T,
  retirements: readonly TimelineRetirement[] | undefined,
): T | TimelineItem[] {
  if (!retirements || retirements.length === 0 || items.length === 0) return items;
  const kept = items.filter((item) => !isRetiredItem(item, retirements));
  return kept.length === items.length ? items : kept;
}

export function stripReplacedTimelineKeys<T extends readonly TimelineItem[]>(
  older: T,
  newer: readonly TimelineItem[],
  includeToolCall?: (item: ToolItem) => boolean,
): T | TimelineItem[] {
  if (older.length === 0 || newer.length === 0) return older;
  const replaced = new Set<string>();
  const replacedCalls = new Map<string, Set<string | undefined>>();
  let sawSwitch = false;
  for (const item of newer) {
    if (item.type === "provider_switch") {
      sawSwitch = true;
      continue;
    }
    if (item.type === "tool_call") {
      if (sawSwitch || !item.callId || (includeToolCall && !includeToolCall(item))) continue;
      const epochs = replacedCalls.get(item.callId);
      if (epochs) epochs.add(item.epoch);
      else replacedCalls.set(item.callId, new Set([item.epoch]));
    } else if (item.type === "user_message" && item.key.startsWith("user:")) {
      replaced.add(item.key);
    }
  }
  if (replaced.size === 0 && replacedCalls.size === 0) return older;
  const olderSegStart = older.findLastIndex((item) => item.type === "provider_switch") + 1;
  const kept = older.filter((item, index) => {
    if (item.type !== "tool_call") return !replaced.has(item.key);
    if (index < olderSegStart) return true;
    const epochs = replacedCalls.get(item.callId);
    for (const epoch of epochs ?? []) {
      if (sameTimelineEpoch(epoch, item.epoch)) return false;
    }
    return !replaced.has(item.key);
  });
  return kept.length === older.length ? older : kept;
}

export function filterTimelineOlderPrefix<T extends readonly TimelineItem[]>(
  prev: T,
  incoming: readonly TimelineItem[],
  epoch: string,
  pageMinSeq: number,
  reset = false,
  retirements?: readonly TimelineRetirement[],
): T | TimelineItem[] {
  if (reset || !epoch || pageMinSeq <= 0 || prev.length === 0) {
    return [];
  }
  const candidates = prev.filter(
    (item) =>
      item.epoch === epoch &&
      typeof item.seqEnd === "number" &&
      item.seqEnd < pageMinSeq &&
      !isRetiredItem(item, retirements),
  );
  if (candidates.length === 0) return [];
  const kept = stripReplacedTimelineKeys(
    candidates,
    incoming,
    (item) =>
      sameTimelineEpoch(item.epoch, epoch) &&
      (item.seqStart === undefined || item.seqStart < pageMinSeq),
  );
  return kept.length === prev.length ? prev : kept;
}

export function mergeTimelineTailPage(
  prev: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
  epoch: string,
  pageMinSeq: number,
  reset = false,
  retirements?: readonly TimelineRetirement[],
): TimelineItem[] {
  const olderPrefix = filterTimelineOlderPrefix(
    prev,
    incoming,
    epoch,
    pageMinSeq,
    reset,
    retirements,
  );
  return reconcileTimelineItems(
    prev,
    olderPrefix.length === 0 ? incoming : [...olderPrefix, ...incoming],
  );
}

export function isMessageEcho(item: TimelineItem, id: string): boolean {
  return item.type === "user_message" && (item.clientMessageId === id || item.messageId === id);
}

export function findMatchedOptimisticIds(
  serverItems: readonly TimelineItem[],
  pending: readonly OptimisticTimelineEntry[],
): string[] {
  return pending
    .filter(({ id }) => serverItems.some((item) => isMessageEcho(item, id)))
    .map(({ id }) => id);
}

function isRejectedUserMessageFollowup(item: TimelineItem | undefined): boolean {
  return (
    item?.type === "error" ||
    (item?.type === "assistant_message" && item.text.startsWith("[System Error]"))
  );
}

export function collectConfirmedMessageIds(serverItems: readonly TimelineItem[]): string[] {
  const ids: string[] = [];
  for (const [i, item] of serverItems.entries()) {
    if (item.type !== "user_message" || item.rejected) continue;
    if (isRejectedUserMessageFollowup(serverItems[i + 1])) continue;
    if (item.clientMessageId) ids.push(item.clientMessageId);
    if (item.messageId && item.messageId !== item.clientMessageId) ids.push(item.messageId);
  }
  return ids;
}

const previewedItemCache = new WeakMap<UserItem, UserItem>();

type ImagePreviews = (id: string) => readonly UserImageRef[] | undefined;

function withLocalPreviews(item: TimelineItem, previewsFor?: ImagePreviews): TimelineItem {
  if (item.type !== "user_message" || !item.images?.length || !previewsFor) return item;
  const previews =
    (item.clientMessageId && previewsFor(item.clientMessageId)) ||
    (item.messageId && previewsFor(item.messageId));
  if (!previews) return item;
  const images = item.images.map(
    (image) => previews.find((local) => local.id === image.id) ?? image,
  );
  if (sameImages(images, item.images)) return item;
  const cached = previewedItemCache.get(item);
  if (cached && sameImages(cached.images, images)) return cached;
  const previewed: UserItem = { ...item, images };
  previewedItemCache.set(item, previewed);
  return previewed;
}

export function mergeOptimisticItems<T extends readonly TimelineItem[]>(
  serverItems: T,
  pending: readonly OptimisticTimelineEntry[],
  previewsFor?: ImagePreviews,
): T | TimelineItem[] {
  const previewed = serverItems.map((item) => withLocalPreviews(item, previewsFor));
  const baseServer: T | TimelineItem[] = previewed.some((item, i) => item !== serverItems[i])
    ? previewed
    : serverItems;
  if (pending.length === 0) return baseServer;
  const matchedIds = new Set(findMatchedOptimisticIds(baseServer, pending));
  const extra = pending.filter((entry) => !matchedIds.has(entry.id)).map((entry) => entry.item);
  return extra.length ? [...baseServer, ...extra] : baseServer;
}
