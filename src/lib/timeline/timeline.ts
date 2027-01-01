import type { RenAgentTimelineHandle, RenAgentTimelineRefetchOptions } from "@ren/client";
import type {
  AgentTaskItem,
  AgentTimelineItem,
  ProviderSwitchTimelineItem,
  ToolCallTimelineItem,
  UploadedImage,
} from "@ren/protocol/agent-types";
import type { AgentAttachment as SentAttachment } from "@ren/protocol/messages";
import { createContext } from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import type { HostId } from "../daemon/hostRef";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isVideoPath } from "../links";
import { localVideoUrl } from "../platform/edgeContract";
import { isPrWakeMessage } from "../prWatch/prWatchCore";
import { swarmWakeId } from "../swarm/swarm";
import { isWorkflowWake } from "../workflows/workflow";

export const API_KEY_SWITCH_TYPE = "api_key_switch";
export const FORK_ORIGIN_TYPE = "fork_origin";

export interface ForkOrigin {
  sourceAgentId: string | null;
  sourceTitle: string | null;
  turnNumber: number | null;
  totalTurns: number | null;
}

export interface OptimisticTimelineEntry {
  id: string;
  item: UserItem;
}

export interface TimelineOptimisticStore {
  messagesFor: (
    threadId: string,
  ) => readonly (OptimisticTimelineEntry & { state: "sending" | "sent" })[];
  sendingNowMaskFor?: (threadId: string) => ReadonlySet<string>;
  clearStarting: (threadId: string) => void;
  confirmPromotedItems?: (threadId: string, items: readonly TimelineItem[]) => void;
  recordConfirmedIds?: (threadId: string, ids: readonly string[]) => void;
  confirmMessages?: (threadId: string, ids: readonly string[]) => void;
}

interface TimelineBottomState {
  ready: boolean;
  failed: boolean;
  recovering: boolean;
  searching: boolean;
  atLatest: boolean;
}

export function timelineAtBottom(state: TimelineBottomState): boolean {
  return state.ready && !state.failed && !state.recovering && !state.searching && state.atLatest;
}

export type UserImageRef = Pick<UploadedImage, "id" | "path"> &
  Partial<Pick<UploadedImage, "fileName" | "mimeType">>;

type UserFileKind = "video" | "file" | "text";

type FileAttachment = Extract<SentAttachment, { type: "uploaded_file" }>;

export interface UserFileRef
  extends
    Pick<FileAttachment, "fileName">,
    Partial<Pick<FileAttachment, "id" | "path" | "mimeType" | "size">> {
  kind?: UserFileKind;
}

export type NoticeLevel = Extract<AgentTimelineItem, { type: "notification" }>["level"];

type HarnessSwitchContext = Pick<
  ProviderSwitchTimelineItem["context"],
  "includedItems" | "truncated"
>;

export interface HarnessSwitch extends Required<
  Pick<ProviderSwitchTimelineItem, "fromModel" | "toModel">
> {
  fromHarness: ProviderSwitchTimelineItem["fromProvider"];
  toHarness: ProviderSwitchTimelineItem["toProvider"];
  context: HarnessSwitchContext | null;
}

export type ThreadMessageEvent =
  | "message"
  | "finished"
  | "errored"
  | "canceled"
  | "closed"
  | "needs_input";

export interface ThreadMessage extends Pick<RawThreadMessage, "text"> {
  event: ThreadMessageEvent;
  senderId: string | null;
  senderTitle: string | null;
  senderServerId?: string;
}

export const MessageFileReaderContext = createContext<
  (hostId: HostId | null) => RenDaemonClient["readFile"] | null
>(() => null);

interface Row {
  key: string;
  epoch?: string;
  seqStart?: number;
  seqEnd?: number;
  timestamp?: string;
  rejected?: boolean;
}

type ProtocolItem<K extends AgentTimelineItem["type"]> = Extract<AgentTimelineItem, { type: K }>;

export type UserItem = Row &
  Omit<ProtocolItem<"user_message">, "images" | "author"> & {
    draftThreadLinks?: boolean;
    images?: UserImageRef[];
    files?: UserFileRef[];
    forkOrigin?: ForkOrigin;
  };

export type ToolItem = Row &
  Pick<ToolCallTimelineItem, "type" | "name" | "callId" | "status" | "mcp" | "detail"> & {
    error?: unknown;
    startTimestamp?: string;
    threadMessage?: ThreadMessage;
  };

export type StepItem = ToolItem | (Row & ProtocolItem<"reasoning">);

type Marker =
  | { type: "error"; text: string }
  | { type: "notification"; level: NoticeLevel; text: string }
  | Pick<ProtocolItem<"compaction">, "type" | "status" | "preTokens">
  | { type: "todo"; todoItems: readonly AgentTaskItem[]; activeTodo?: string }
  | { type: "plugin" }
  | { type: "provider_switch"; harnessSwitch: HarnessSwitch }
  | { type: typeof FORK_ORIGIN_TYPE; forkOrigin: ForkOrigin }
  | { type: typeof API_KEY_SWITCH_TYPE; text: string };

export type TimelineItem =
  | UserItem
  | StepItem
  | (Row & (ProtocolItem<"assistant_message"> | Marker));

type TimelineItemMeta = Omit<Row, "key" | "timestamp">;

export type TimelineCursor = NonNullable<FetchedPage["startCursor"]>;
export type TimelineRetirement = NonNullable<FetchedPage["retirements"]>[number];

export interface TimelinePageFetchOptions
  extends
    Pick<RenAgentTimelineRefetchOptions, "cursor">,
    Required<Pick<RenAgentTimelineRefetchOptions, "limit" | "wholeTurns">> {
  direction: Extract<RenAgentTimelineRefetchOptions["direction"], "tail" | "before">;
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

function parseUploadedFile(att: FileAttachment): UserFileRef | null {
  const { id, path, size } = att;
  const mimeType = att.mimeType.toLowerCase();
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (att.role === "image" || mimeType.startsWith("image/")) return null;
  return {
    id,
    path,
    fileName: att.fileName,
    mimeType,
    size,
    kind: isVideoPath(path) ? "video" : "file",
  };
}

function parseUserFile(att: SentAttachment): UserFileRef | null {
  if (att.type === "uploaded_file") return parseUploadedFile(att);
  if (att.type === "text" && att.contextKind === "chat_history") return null;
  return att.type === "text" ? { fileName: att.title?.trim() ?? "", kind: "text" } : null;
}

const LEGACY_CHAT_HISTORY_RE = /^chat history$/i;
const LEGACY_FORK_PREFIX_RE = /^forked from\s+(.+)$/i;

function parseLegacyForkTitle(rawTitle: string | null | undefined): string | null {
  const trimmed = rawTitle?.trim() ?? "";
  if (!trimmed || LEGACY_CHAT_HISTORY_RE.test(trimmed)) return null;
  const prefixed = LEGACY_FORK_PREFIX_RE.exec(trimmed);
  if (prefixed) {
    const inner = prefixed[1]?.trim() ?? "";
    return inner || null;
  }
  return trimmed;
}

function positiveInt(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

export function parseForkOrigin(
  attachments: readonly SentAttachment[] | undefined,
): ForkOrigin | undefined {
  if (!attachments?.length) return undefined;
  for (const att of attachments) {
    if (att.type !== "text" || att.contextKind !== "chat_history") continue;
    const source = att.forkSource;
    if (source) {
      return {
        sourceAgentId: source.agentId.trim() || null,
        sourceTitle: source.title?.trim() || parseLegacyForkTitle(att.title),
        turnNumber: positiveInt(source.turnNumber),
        totalTurns: positiveInt(source.totalTurns),
      };
    }
    return {
      sourceAgentId: null,
      sourceTitle: parseLegacyForkTitle(att.title),
      turnNumber: null,
      totalTurns: null,
    };
  }
  return undefined;
}

const forkOriginDividerCache = new WeakMap<TimelineItem, TimelineItem>();

export function insertForkOriginDividers<T extends readonly TimelineItem[]>(
  items: T,
): T | TimelineItem[] {
  if (!items.some((item) => item.type === "user_message" && item.forkOrigin)) return items;
  const out: TimelineItem[] = [];
  for (const item of items) {
    if (item.type === "user_message" && item.forkOrigin) {
      let divider = forkOriginDividerCache.get(item);
      if (!divider) {
        divider = {
          key: `fork:${item.key}`,
          type: FORK_ORIGIN_TYPE,
          forkOrigin: item.forkOrigin,
          ...(item.timestamp !== undefined ? { timestamp: item.timestamp } : {}),
        };
        forkOriginDividerCache.set(item, divider);
      }
      out.push(divider);
    }
    out.push(item);
  }
  return out;
}

export function formatUserFileName(
  file: Pick<UserFileRef, "fileName" | "kind">,
  translator: Translator = i18n(),
): string {
  const trimmed = file.fileName.trim();
  if (trimmed) return trimmed;
  return file.kind === "text"
    ? translator.t("timeline.media.pastedText")
    : translator.t("timeline.media.attachedFile");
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

const UNKNOWN_STATUS_SECTION_RE = /^Status of agent \S+ \(.*\) is unknown\.$/s;
const REMOVED_SUBSCRIPTION_SECTION_RE = /^Your subscription to this agent has been removed\.$/;

function cleanNoticeText(text: string): string {
  return text
    .split("\n\n")
    .filter((section) => {
      const trimmed = section.trim();
      return Boolean(trimmed) && !REMOVED_SUBSCRIPTION_SECTION_RE.test(trimmed);
    })
    .join("\n\n")
    .trim();
}

export function formatThreadMessageText(
  message: Pick<ThreadMessage, "event" | "text">,
  translator: Translator = i18n(),
): string {
  if (message.event === "message") return message.text;
  return message.text
    .split("\n\n")
    .map((section) =>
      UNKNOWN_STATUS_SECTION_RE.test(section.trim())
        ? translator.t("timeline.notice.unknownStatus")
        : section,
    )
    .join("\n\n");
}

export function toThreadMessage(
  sender: Pick<RawThreadMessage["sender"], "id" | "serverId"> & {
    title?: string | null | undefined;
  },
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

export function isPluginWake(item: { type: string; messageId?: string }) {
  return (
    isPrWakeMessage(item) ||
    isWorkflowWake(item) ||
    (item.type === "user_message" && Boolean(swarmWakeId(item.messageId)))
  );
}

export function isThreadMessageItem(item: TimelineItem): boolean {
  return item.type === "tool_call" && Boolean(item.threadMessage);
}

export function isTurnTriggerItem(item: TimelineItem): boolean {
  return item.type === "user_message" || isThreadMessageItem(item);
}

export function toTimelineItem<T extends AgentTimelineItem>(
  raw: T,
  fallbackKey: string,
  timestamp?: string,
  meta?: TimelineItemMeta,
): Extract<TimelineItem, { type: T["type"] }>;
export function toTimelineItem(
  raw: AgentTimelineItem,
  fallbackKey: string,
  timestamp?: string,
  meta?: TimelineItemMeta,
): TimelineItem {
  const item: Row = { key: fallbackKey, ...meta };
  if (timestamp !== undefined) item.timestamp = timestamp;
  if (item.seqStart !== undefined) item.seqEnd ??= item.seqStart;
  switch (raw.type) {
    case "user_message": {
      const files = parseUserFiles(raw.attachments);
      const forkOrigin = parseForkOrigin(raw.attachments);
      return {
        ...item,
        type: raw.type,
        key: raw.clientMessageId ? `user:${raw.clientMessageId}` : fallbackKey,
        text: raw.text,
        ...(raw.messageId !== undefined ? { messageId: raw.messageId } : {}),
        ...(raw.clientMessageId ? { clientMessageId: raw.clientMessageId } : {}),
        ...(raw.images?.length ? { images: raw.images } : {}),
        ...(files ? { files } : {}),
        ...(forkOrigin ? { forkOrigin } : {}),
        ...(raw.attachments?.length ? { attachments: raw.attachments } : {}),
      };
    }
    case "assistant_message":
    case "reasoning":
      return { ...raw, ...item };
    case "tool_call": {
      const threadMessage = parseThreadMessage(raw);
      return {
        ...item,
        type: raw.type,
        key: raw.callId ? `call:${raw.callId}` : fallbackKey,
        name: raw.name,
        status: raw.status,
        callId: raw.callId,
        error: raw.error,
        ...(raw.mcp !== undefined ? { mcp: raw.mcp } : {}),
        detail: raw.detail,
        ...(threadMessage !== undefined ? { threadMessage } : {}),
      };
    }
    case "todo": {
      const activeTodo = parseActiveTodo(raw.items);
      return {
        ...item,
        type: raw.type,
        todoItems: raw.items,
        ...(activeTodo !== undefined ? { activeTodo } : {}),
      };
    }
    case "error":
      return { ...item, type: raw.type, text: raw.message };
    case "notification":
      return {
        ...item,
        type: raw.type,
        text: raw.message,
        level: raw.level,
      };
    case "compaction":
      return {
        ...item,
        type: raw.type,
        status: raw.status,
        ...(raw.preTokens ? { preTokens: raw.preTokens } : {}),
      };
    case "provider_switch":
      return { ...item, type: raw.type, harnessSwitch: toHarnessSwitch(raw) };
    case "plugin":
      return { ...item, type: raw.type };
    default:
      return raw satisfies never;
  }
}
