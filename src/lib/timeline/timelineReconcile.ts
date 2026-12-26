import { isRecord } from "../records";
import {
  isToolRunning,
  type TimelineItem,
  type TimelineRetirement,
  type UserImageRef,
} from "./timeline";

function minSeq(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function maxSeq(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function sameTimelineEpoch(a: string | undefined, b: string | undefined): boolean {
  return !a || !b || a === b;
}

function toolCallSeqOverlap(a: TimelineItem, b: TimelineItem): boolean {
  const aStart = a.seqStart ?? a.seqEnd;
  const aEnd = a.seqEnd ?? a.seqStart;
  const bStart = b.seqStart ?? b.seqEnd;
  const bEnd = b.seqEnd ?? b.seqStart;
  if (aStart === undefined || aEnd === undefined || bStart === undefined || bEnd === undefined) {
    return true;
  }
  return aStart <= bEnd && bStart <= aEnd;
}

function currentProviderSegmentStart(items: readonly TimelineItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.type === "provider_switch") return i + 1;
  }
  return 0;
}

function uniqueTimelineKey(baseKey: string, index: number, usedKeys: ReadonlySet<string>): string {
  if (!usedKeys.has(baseKey)) return baseKey;
  let suffix = 1;
  let uniqueKey = `${baseKey}#${index}`;
  while (usedKeys.has(uniqueKey)) {
    suffix++;
    uniqueKey = `${baseKey}#${index}:${suffix}`;
  }
  return uniqueKey;
}

function sameToolCallLifecycle(existing: TimelineItem, incoming: TimelineItem): boolean {
  if (existing.type !== "tool_call" || incoming.type !== "tool_call") return false;
  if (!sameTimelineEpoch(existing.epoch, incoming.epoch)) return false;
  if (isToolRunning(existing.status)) return true;
  if (isToolRunning(incoming.status) || !existing.startTimestamp) return false;
  if (!toolCallSeqOverlap(existing, incoming)) return false;
  return existing.name === incoming.name;
}

function isStableReplacementKey(item: TimelineItem): boolean {
  return (
    (item.type === "tool_call" && Boolean(item.callId)) ||
    (item.type === "user_message" && item.key.startsWith("user:"))
  );
}

function appendStreamText(prev: TimelineItem, chunk: TimelineItem): TimelineItem {
  const nextSeqEnd = maxSeq(prev.seqEnd ?? prev.seqStart, chunk.seqEnd ?? chunk.seqStart);
  const nextTimestamp = chunk.timestamp ?? prev.timestamp;
  return {
    ...prev,
    ...(nextSeqEnd !== undefined ? { seqEnd: nextSeqEnd } : {}),
    ...(nextTimestamp !== undefined ? { timestamp: nextTimestamp } : {}),
    text: (prev.text ?? "") + (chunk.text ?? ""),
  };
}

export function mergeTimelineItem(
  prev: readonly TimelineItem[],
  incoming: TimelineItem,
  allowStreamAppend = true,
): TimelineItem[] {
  if (incoming.type === "tool_call" && incoming.callId) {
    const segStart = currentProviderSegmentStart(prev);
    let idx = -1;
    for (let i = prev.length - 1; i >= segStart; i--) {
      const candidate = prev[i];
      if (
        candidate?.type === "tool_call" &&
        candidate.callId === incoming.callId &&
        sameTimelineEpoch(candidate.epoch, incoming.epoch)
      ) {
        idx = i;
        break;
      }
    }
    const existing = idx !== -1 ? prev[idx] : undefined;
    if (existing) {
      let replacement =
        incoming.key === existing.key ? incoming : { ...incoming, key: existing.key };
      if (
        incoming.detail?.type === "unknown" &&
        existing.detail &&
        existing.detail.type !== "unknown"
      ) {
        replacement = { ...replacement, detail: existing.detail };
      }
      if (sameToolCallLifecycle(existing, incoming)) {
        const startTimestamp =
          existing.startTimestamp ??
          (isToolRunning(existing.status) &&
          (!isToolRunning(incoming.status) || incoming.timestamp !== existing.timestamp)
            ? existing.timestamp
            : undefined);
        if (startTimestamp && startTimestamp !== replacement.startTimestamp) {
          replacement = { ...replacement, startTimestamp };
        }
        const seqStart = minSeq(existing.seqStart, incoming.seqStart);
        const seqEnd = maxSeq(
          existing.seqEnd ?? existing.seqStart,
          incoming.seqEnd ?? incoming.seqStart,
        );
        if (seqStart !== replacement.seqStart || seqEnd !== replacement.seqEnd) {
          replacement = {
            ...replacement,
            ...(seqStart !== undefined ? { seqStart } : {}),
            ...(seqEnd !== undefined ? { seqEnd } : {}),
          };
        }
      }
      return prev.map((p, i) => (i === idx ? replacement : p));
    }
    if (prev.some((p) => p.key === incoming.key)) {
      const usedKeys = new Set(prev.map((p) => p.key));
      const key = uniqueTimelineKey(incoming.key, prev.length, usedKeys);
      return [...prev, { ...incoming, key }];
    }
    return [...prev, incoming];
  }

  if (incoming.type === "user_message" && incoming.key.startsWith("user:")) {
    const idx = prev.findIndex((p) => p.key === incoming.key);
    if (idx !== -1) {
      return prev.map((p, i) => (i === idx ? incoming : p));
    }
  }

  if (incoming.type === "assistant_message" || incoming.type === "reasoning") {
    const last = prev.at(-1);
    const sameStream =
      allowStreamAppend &&
      last &&
      last.type === incoming.type &&
      (!incoming.messageId || !last.messageId || last.messageId === incoming.messageId);
    const anchored = prev.findLastIndex((p) => p.key === incoming.key && p.type === incoming.type);
    const target = anchored === -1 && sameStream ? prev.length - 1 : anchored;
    if (target !== -1) {
      return prev.map((p, i) => (i === target ? appendStreamText(p, incoming) : p));
    }
  }

  if (prev.some((p) => p.key === incoming.key)) {
    const usedKeys = new Set(prev.map((p) => p.key));
    const key = uniqueTimelineKey(incoming.key, prev.length, usedKeys);
    return [...prev, { ...incoming, key }];
  }
  return [...prev, incoming];
}

function sameImages(a?: readonly UserImageRef[], b?: readonly UserImageRef[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i];
    const bi = b[i];
    if (!ai || !bi || ai.id !== bi.id || ai.path !== bi.path) return false;
  }
  return true;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !sameValue(a[k], b[k])) {
      return false;
    }
  }
  return true;
}

function sameItemContent(a: TimelineItem, b: TimelineItem): boolean {
  return (
    a.type === b.type &&
    a.epoch === b.epoch &&
    a.seqStart === b.seqStart &&
    a.seqEnd === b.seqEnd &&
    a.callId === b.callId &&
    a.messageId === b.messageId &&
    a.clientMessageId === b.clientMessageId &&
    a.rejected === b.rejected &&
    a.text === b.text &&
    a.status === b.status &&
    a.name === b.name &&
    a.timestamp === b.timestamp &&
    a.startTimestamp === b.startTimestamp &&
    a.activeTodo === b.activeTodo &&
    a.level === b.level &&
    a.preTokens === b.preTokens &&
    sameValue(a.harnessSwitch, b.harnessSwitch) &&
    sameValue(a.threadMessage, b.threadMessage) &&
    sameValue(a.error, b.error) &&
    sameValue(a.mcp, b.mcp) &&
    sameImages(a.images, b.images) &&
    sameValue(a.files, b.files) &&
    sameValue(a.detail, b.detail)
  );
}

function itemFallbackSignature(item: TimelineItem): string | null {
  if (item.callId) return null;
  return `${item.type}\0${item.messageId ?? ""}\0${item.text ?? ""}\0${item.name ?? ""}\0${item.status ?? ""}`;
}

export function reconcileTimelineItems(
  prev: readonly TimelineItem[],
  next: readonly TimelineItem[],
): TimelineItem[] {
  const prevByKey = new Map<string, TimelineItem>();
  const prevByCallId = new Map<string, TimelineItem[]>();
  const prevBySig = new Map<string, TimelineItem[]>();
  for (const item of prev) {
    prevByKey.set(item.key, item);
    if (item.type === "tool_call" && item.callId) {
      const list = prevByCallId.get(item.callId);
      if (list) list.push(item);
      else prevByCallId.set(item.callId, [item]);
    }
    const sig = itemFallbackSignature(item);
    if (sig) {
      const list = prevBySig.get(sig);
      if (list) list.push(item);
      else prevBySig.set(sig, [item]);
    }
  }

  const usedItems = new Set<TimelineItem>();
  const usedKeys = new Set<string>();

  const ensureUniqueKey = (item: TimelineItem, index: number): TimelineItem => {
    const key = uniqueTimelineKey(item.key, index, usedKeys);
    usedKeys.add(key);
    return key === item.key ? item : { ...item, key };
  };

  return next.map((item, index) => {
    if (item.type === "tool_call" && item.callId) {
      const candidates = prevByCallId.get(item.callId);
      const match = candidates?.find(
        (c) =>
          !usedItems.has(c) &&
          sameTimelineEpoch(c.epoch, item.epoch) &&
          toolCallSeqOverlap(c, item),
      );
      if (match) {
        usedItems.add(match);
        const carriedStart =
          item.startTimestamp ??
          (sameToolCallLifecycle(match, item)
            ? (match.startTimestamp ??
              (isToolRunning(match.status) &&
              (!isToolRunning(item.status) || item.timestamp !== match.timestamp)
                ? match.timestamp
                : undefined))
            : undefined);
        let merged =
          carriedStart && carriedStart !== item.startTimestamp
            ? { ...item, startTimestamp: carriedStart }
            : item;
        if (sameItemContent(match, merged) && !usedKeys.has(match.key)) {
          usedKeys.add(match.key);
          return match;
        }
        if (!usedKeys.has(match.key) && match.key !== merged.key) {
          merged = { ...merged, key: match.key };
        }
        return ensureUniqueKey(merged, index);
      }
      return ensureUniqueKey(item, index);
    }

    const byKey = prevByKey.get(item.key);
    if (byKey && !usedItems.has(byKey) && byKey.type === item.type) {
      usedItems.add(byKey);
      if (sameItemContent(byKey, item) && !usedKeys.has(byKey.key)) {
        usedKeys.add(byKey.key);
        return byKey;
      }
      return ensureUniqueKey(item, index);
    }

    const sig = itemFallbackSignature(item);
    if (sig) {
      const candidates = prevBySig.get(sig);
      if (candidates) {
        const match = candidates.find(
          (c) => !usedItems.has(c) && !usedKeys.has(c.key) && sameItemContent(c, item),
        );
        if (match) {
          usedItems.add(match);
          usedKeys.add(match.key);
          return match;
        }
      }
    }

    return ensureUniqueKey(item, index);
  });
}

function isRetiredItem(
  item: TimelineItem,
  retirements: readonly TimelineRetirement[] | undefined,
): boolean {
  if (!retirements || retirements.length === 0) return false;
  const anchor = typeof item.seqStart === "number" ? item.seqStart : item.seqEnd;
  if (typeof anchor !== "number") return false;
  for (const r of retirements) {
    if (anchor >= r.retireFromSeq && anchor < r.seq) return true;
  }
  return false;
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
    if (isStableReplacementKey(item) && (!sawSwitch || item.type !== "tool_call")) {
      if (item.type === "tool_call" && item.callId) {
        const epochs = replacedCalls.get(item.callId);
        if (epochs) epochs.add(item.epoch);
        else replacedCalls.set(item.callId, new Set([item.epoch]));
      } else {
        replaced.add(item.key);
      }
    }
  }
  if (replaced.size === 0 && replacedCalls.size === 0) return older;
  const olderSegStart = currentProviderSegmentStart(older);
  const matchesReplacedCall = (item: TimelineItem): boolean => {
    if (item.type !== "tool_call" || item.callId === undefined) return false;
    const epochs = replacedCalls.get(item.callId);
    if (!epochs) return false;
    for (const epoch of epochs) {
      if (sameTimelineEpoch(epoch, item.epoch)) return true;
    }
    return false;
  };
  const kept = older.filter(
    (item, index) =>
      !(
        (replaced.has(item.key) || matchesReplacedCall(item)) &&
        (item.type !== "tool_call" || index >= olderSegStart)
      ),
  );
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
  const incomingStableKeys = new Set<string>();
  const incomingCallIds = new Set<string>();
  let sawSwitch = false;
  for (const item of incoming) {
    if (item.type === "provider_switch") {
      sawSwitch = true;
      continue;
    }
    if (
      isStableReplacementKey(item) &&
      (item.type !== "tool_call" ||
        (!sawSwitch &&
          sameTimelineEpoch(item.epoch, epoch) &&
          (item.seqStart === undefined || item.seqStart < pageMinSeq)))
    ) {
      incomingStableKeys.add(item.key);
      if (item.type === "tool_call" && item.callId) {
        incomingCallIds.add(item.callId);
      }
    }
  }
  const candidates = prev.filter(
    (item) =>
      item.epoch === epoch &&
      typeof item.seqEnd === "number" &&
      item.seqEnd < pageMinSeq &&
      !isRetiredItem(item, retirements),
  );
  if (candidates.length === 0) return [];
  const olderSegStart = currentProviderSegmentStart(candidates);
  const kept = candidates.filter(
    (item, index) =>
      !(
        (incomingStableKeys.has(item.key) ||
          (item.type === "tool_call" &&
            item.callId !== undefined &&
            incomingCallIds.has(item.callId))) &&
        (item.type !== "tool_call" || index >= olderSegStart)
      ),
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

interface OptimisticTimelineEntry {
  id: string;
  item: TimelineItem;
}

export function isMessageEcho(
  item: Pick<TimelineItem, "type" | "clientMessageId" | "messageId">,
  id: string,
): boolean {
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
  if (!item) return false;
  if (item.type === "error") return true;
  return item.type === "assistant_message" && Boolean(item.text?.startsWith("[System Error]"));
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

const previewedItemCache = new WeakMap<TimelineItem, TimelineItem>();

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
  const previewed: TimelineItem = { ...item, images };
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
  const extra: TimelineItem[] = [];
  for (const entry of pending) {
    if (!matchedIds.has(entry.id)) {
      extra.push(entry.item);
    }
  }
  if (extra.length === 0) return baseServer;
  return [...baseServer, ...extra];
}
