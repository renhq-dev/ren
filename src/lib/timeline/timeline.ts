import type { RenAgentQueueItem, RenAgentTimelineHandle } from "@ren/client";
import type {
  AgentTaskItem,
  AgentTimelineItem,
  ProviderSwitchTimelineItem,
  ToolCallTimelineItem,
} from "@ren/protocol/agent-types";
import { isVideoPath } from "../links";
import { localVideoUrl } from "../platform/edgeContract";

export const API_KEY_SWITCH_TYPE = "api_key_switch";

export interface TimelineOptimisticStore {
  messagesFor: (threadId: string) => readonly { state: string }[];
  clearStarting: (threadId: string) => void;
}

export interface TimelineBottomState {
  ready: boolean;
  failed: boolean;
  recovering: boolean;
  searching: boolean;
  atLatest: boolean;
}

export function timelineAtBottom(state: TimelineBottomState): boolean {
  return state.ready && !state.failed && !state.recovering && !state.searching && state.atLatest;
}

export interface UserImageRef {
  id: string;
  path: string;
  fileName?: string;
  mimeType?: string;
}

type UserFileKind = "video" | "file" | "text";

type SentAttachment = NonNullable<RenAgentQueueItem["attachments"]>[number];

export interface UserFileRef {
  id?: string;
  path?: string;
  fileName: string;
  mimeType?: string;
  size?: number;
  kind?: UserFileKind;
}

interface McpToolIdentity {
  server: string;
  tool: string;
}

export type NoticeLevel = "info" | "warning" | "error";

interface HarnessSwitchContext {
  includedItems: number;
  truncated: boolean;
}

export interface HarnessSwitch {
  fromHarness: string;
  toHarness: string;
  fromModel: string | null;
  toModel: string | null;
  context: HarnessSwitchContext | null;
}

export type ThreadMessageEvent =
  | "message"
  | "finished"
  | "errored"
  | "canceled"
  | "closed"
  | "needs_input";

export interface ThreadMessage {
  event: ThreadMessageEvent;
  senderId: string | null;
  senderTitle: string | null;
  senderServerId?: string;
  text: string;
}

export interface TimelineItem {
  key: string;
  type: string;
  epoch?: string;
  seqStart?: number;
  seqEnd?: number;
  timestamp?: string;
  startTimestamp?: string;
  text?: string;
  name?: string;
  status?: string;
  callId?: string;
  messageId?: string;
  clientMessageId?: string;
  rejected?: boolean;
  images?: UserImageRef[];
  files?: UserFileRef[];
  attachments?: SentAttachment[];
  error?: unknown;
  mcp?: McpToolIdentity;
  detail?: Record<string, unknown>;
  activeTodo?: string;
  level?: NoticeLevel;
  preTokens?: number;
  harnessSwitch?: HarnessSwitch;
  threadMessage?: ThreadMessage;
}

const REFETCH_EVENT_TYPES = new Set([
  "replacement",
  "rewind",
  "subscription_restored",
  "turn_completed",
  "turn_failed",
  "turn_canceled",
]);

export function shouldRefetchOnEvent(eventType: string | undefined): boolean {
  return typeof eventType === "string" && REFETCH_EVENT_TYPES.has(eventType);
}

type FileAttachment = Extract<SentAttachment, { type: "uploaded_file" }>;

function parseUploadedFile(att: FileAttachment): UserFileRef | null {
  const { id, path, size } = att;
  const mimeType = att.mimeType.toLowerCase();
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (att.role === "image" || mimeType.startsWith("image/")) return null;
  return {
    id,
    path,
    fileName: att.fileName || "Attached file",
    mimeType,
    size,
    kind: isVideoPath(path) ? "video" : "file",
  };
}

function parseUserFile(att: SentAttachment): UserFileRef | null {
  if (att.type === "uploaded_file") return parseUploadedFile(att);
  return att.type === "text"
    ? { fileName: att.title?.trim() || "Pasted text", kind: "text" }
    : null;
}

export function parseUserFiles(
  attachments: readonly SentAttachment[] | undefined,
): UserFileRef[] | undefined {
  const files = attachments?.map(parseUserFile).filter((file) => file !== null);
  return files?.length ? files : undefined;
}

const MEDIA_URL_RE = /^(https?:\/\/|data:video\/|blob:)/i;

export function userVideoSrc(file: UserFileRef): string | null {
  if (file.kind !== "video" || !file.path) return null;
  if (file.path.startsWith("/") && !file.path.startsWith("//")) {
    return isVideoPath(file.path) ? localVideoUrl(file.path) : null;
  }
  return MEDIA_URL_RE.test(file.path) ? file.path : null;
}

function parseActiveTodo(tasks: readonly AgentTaskItem[]): string | undefined {
  for (const task of tasks) {
    if (task.completed || task.status !== "in_progress") continue;
    const label = task.activeForm?.trim() || task.text.trim();
    if (label) return label;
  }
  return undefined;
}

function toHarnessSwitch(raw: ProviderSwitchTimelineItem): HarnessSwitch {
  const { includedItems, truncated } = raw.context;
  return {
    fromHarness: raw.fromProvider,
    toHarness: raw.toProvider,
    fromModel: raw.fromModel || null,
    toModel: raw.toModel || null,
    context: { includedItems, truncated },
  };
}

type RawThreadMessage = NonNullable<ToolCallTimelineItem["agentMessage"]>;

const LIFECYCLE_EVENTS: Record<RawThreadMessage["event"], ThreadMessageEvent> = {
  message: "message",
  finished: "finished",
  errored: "errored",
  closed: "closed",
  "permission-required": "needs_input",
};

const NOTICE_SECTIONS: readonly [RegExp, string][] = [
  [/^Status of agent \S+ \(.*\) is unknown\.$/s, "Its status is unknown."],
  [/^Your subscription to this agent has been removed\.$/, ""],
];

function cleanNoticeText(text: string): string {
  return text
    .split("\n\n")
    .map(
      (section) =>
        NOTICE_SECTIONS.find(([pattern]) => pattern.test(section.trim()))?.[1] ?? section,
    )
    .filter((section) => section.trim())
    .join("\n\n")
    .trim();
}

export function toThreadMessage(
  sender: { id: string; title?: string | null | undefined; serverId?: string | undefined },
  event: RawThreadMessage["event"],
  text: string,
  canceled = false,
): ThreadMessage {
  const known = LIFECYCLE_EVENTS[event];
  return {
    event: known === "errored" && canceled ? "canceled" : known,
    senderId: sender.id,
    senderTitle: sender.title?.trim() || null,
    ...(sender.serverId ? { senderServerId: sender.serverId } : {}),
    text: known === "message" ? text.trim() : cleanNoticeText(text),
  };
}

function parseThreadMessage(call: ToolCallTimelineItem): ThreadMessage | undefined {
  if (call.agentNotification) {
    const { sender, event, body, canceled } = call.agentNotification;
    return toThreadMessage(sender, event, body, canceled);
  }
  const message = call.agentMessage;
  return message && toThreadMessage(message.sender, message.event, message.text);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function isThreadMessageItem(item: TimelineItem): boolean {
  return item.type === "tool_call" && Boolean(item.threadMessage);
}

export function isToolRunning(status: string | undefined): boolean {
  return status === "running";
}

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

interface TimelineItemMeta {
  epoch?: string | undefined;
  seqStart?: number | undefined;
  seqEnd?: number | undefined;
  rejected?: boolean | undefined;
}

export interface TimelineCursor {
  epoch: string;
  seq: number;
}

export interface TimelineRetirement {
  seq: number;
  retireFromSeq: number;
}

export interface TimelinePageFetchOptions {
  direction: "tail" | "before";
  cursor?: TimelineCursor;
  limit: number;
  wholeTurns: boolean;
}

type FetchedPage = Awaited<ReturnType<RenAgentTimelineHandle["refetch"]>>;

export type RawTimelinePageEntry = Pick<
  FetchedPage["entries"][number],
  "item" | "timestamp" | "seqStart" | "seqEnd" | "rejected"
>;

export interface RawTimelinePageResult<TThread = unknown> extends Pick<
  FetchedPage,
  "epoch" | "reset" | "staleCursor" | "startCursor" | "hasOlder" | "retirements"
> {
  agent?: TThread | undefined;
  window: Pick<FetchedPage["window"], "maxSeq">;
  entries: readonly RawTimelinePageEntry[];
}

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

function isStableReplacementKey(item: TimelineItem): boolean {
  return (
    (item.type === "tool_call" && Boolean(item.callId)) ||
    (item.type === "user_message" && item.key.startsWith("user:"))
  );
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

  const items = chunks.length === 1 ? (chunks[0] ?? []) : chunks.slice().reverse().flat();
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

export function toTimelineItem(
  raw: AgentTimelineItem,
  fallbackKey: string,
  timestamp?: string,
  meta?: TimelineItemMeta,
): TimelineItem {
  const seqEnd = meta?.seqEnd ?? meta?.seqStart;
  const item: TimelineItem = {
    key: fallbackKey,
    type: raw.type,
    ...(meta?.epoch !== undefined ? { epoch: meta.epoch } : {}),
    ...(meta?.seqStart !== undefined ? { seqStart: meta.seqStart } : {}),
    ...(seqEnd !== undefined ? { seqEnd } : {}),
    ...(meta?.rejected ? { rejected: true } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
  switch (raw.type) {
    case "user_message": {
      const files = parseUserFiles(raw.attachments);
      return {
        ...item,
        key: raw.clientMessageId ? `user:${raw.clientMessageId}` : fallbackKey,
        text: raw.text,
        ...(raw.messageId !== undefined ? { messageId: raw.messageId } : {}),
        ...(raw.clientMessageId ? { clientMessageId: raw.clientMessageId } : {}),
        ...(raw.images?.length ? { images: raw.images } : {}),
        ...(files ? { files } : {}),
        ...(raw.attachments?.length ? { attachments: raw.attachments } : {}),
      };
    }
    case "assistant_message":
      return {
        ...item,
        text: raw.text,
        ...(raw.messageId !== undefined ? { messageId: raw.messageId } : {}),
      };
    case "reasoning":
      return { ...item, text: raw.text };
    case "tool_call": {
      const threadMessage = parseThreadMessage(raw);
      return {
        ...item,
        key: raw.callId ? `call:${raw.callId}` : fallbackKey,
        name: raw.name,
        status: raw.status,
        callId: raw.callId,
        ...(raw.error !== undefined ? { error: raw.error } : {}),
        ...(raw.mcp !== undefined ? { mcp: raw.mcp } : {}),
        detail: raw.detail,
        ...(threadMessage !== undefined ? { threadMessage } : {}),
      };
    }
    case "todo": {
      const activeTodo = parseActiveTodo(raw.items);
      return activeTodo !== undefined ? { ...item, activeTodo } : item;
    }
    case "error":
      return { ...item, text: raw.message };
    case "notification":
      return {
        ...item,
        text: raw.message,
        level: raw.level,
      };
    case "compaction":
      return {
        ...item,
        status: raw.status,
        ...(raw.preTokens ? { preTokens: raw.preTokens } : {}),
      };
    case "provider_switch":
      return { ...item, harnessSwitch: toHarnessSwitch(raw) };
    case "plugin":
      return item;
    default:
      return raw satisfies never;
  }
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
        const startTimestamp = existing.startTimestamp ?? existing.timestamp;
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
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bRec, k) || !sameValue(aRec[k], bRec[k])) {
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

export function pruneRetiredTimelineItems(
  items: readonly TimelineItem[],
  retirements: readonly TimelineRetirement[] | undefined,
): TimelineItem[] {
  if (!retirements || retirements.length === 0 || items.length === 0)
    return items as TimelineItem[];
  const kept = items.filter((item) => !isRetiredItem(item, retirements));
  return kept.length === items.length ? (items as TimelineItem[]) : kept;
}

export function stripReplacedTimelineKeys(
  older: readonly TimelineItem[],
  newer: readonly TimelineItem[],
): TimelineItem[] {
  if (older.length === 0 || newer.length === 0) return older as TimelineItem[];
  const replaced = new Set<string>();
  let sawSwitch = false;
  for (const item of newer) {
    if (item.type === "provider_switch") {
      sawSwitch = true;
      continue;
    }
    if (isStableReplacementKey(item) && (!sawSwitch || item.type !== "tool_call")) {
      replaced.add(item.key);
    }
  }
  if (replaced.size === 0) return older as TimelineItem[];
  const olderSegStart = currentProviderSegmentStart(older);
  const kept = older.filter(
    (item, index) =>
      !(replaced.has(item.key) && (item.type !== "tool_call" || index >= olderSegStart)),
  );
  return kept.length === older.length ? (older as TimelineItem[]) : kept;
}

export function filterTimelineOlderPrefix(
  prev: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
  epoch: string,
  pageMinSeq: number,
  reset = false,
  retirements?: readonly TimelineRetirement[],
): TimelineItem[] {
  if (reset || !epoch || pageMinSeq <= 0 || prev.length === 0) {
    return [];
  }
  const incomingStableKeys = new Set<string>();
  let sawSwitch = false;
  for (const item of incoming) {
    if (item.type === "provider_switch") {
      sawSwitch = true;
      continue;
    }
    if (
      isStableReplacementKey(item) &&
      (item.type !== "tool_call" ||
        (!sawSwitch && (item.seqStart === undefined || item.seqStart < pageMinSeq)))
    ) {
      incomingStableKeys.add(item.key);
    }
  }
  const kept = prev.filter(
    (item) =>
      item.epoch === epoch &&
      typeof item.seqEnd === "number" &&
      item.seqEnd < pageMinSeq &&
      !incomingStableKeys.has(item.key) &&
      !isRetiredItem(item, retirements),
  );
  return kept.length === prev.length ? (prev as TimelineItem[]) : kept;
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

export function mergeOptimisticItems(
  serverItems: readonly TimelineItem[],
  pending: readonly OptimisticTimelineEntry[],
  previewsFor?: ImagePreviews,
): TimelineItem[] {
  const previewed = serverItems.map((item) => withLocalPreviews(item, previewsFor));
  const baseServer = previewed.some((item, i) => item !== serverItems[i])
    ? previewed
    : (serverItems as TimelineItem[]);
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
