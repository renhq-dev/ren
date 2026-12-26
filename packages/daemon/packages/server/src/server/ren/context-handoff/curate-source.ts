import { isRecord } from "@ren/protocol/ren/records";
import type {
  AgentProvider,
  AgentTimelineItem,
  ToolCallTimelineItem,
} from "../../agent/agent-sdk-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import { curateProjectedActivityEntries } from "../../agent/activity-curator.js";
import { escapeEnvelopeTags } from "./escape-inline.js";

export const VERBATIM_HANDOFF_TOKEN_THRESHOLD = 8_000;
export const COMMAND_OUTPUT_TAIL_CHARS = 2_000;
export const MAX_COMPACTION_INPUT_CHARS = 180_000;

const TRUNCATED_PREFIX = "[truncated]\n";
const SPLIT_HIGH_BEFORE_ELLIPSIS = /[\uD800-\uDBFF](?=\.\.\.$)/;

const SOURCE_KINDS: readonly AgentTimelineItem["type"][] = [
  "user_message",
  "assistant_message",
  "tool_call",
  "provider_switch",
  "compaction",
];

export interface CuratedHandoffSource {
  readonly text: string;
  readonly estimatedTokens: number;
  readonly itemCount: number;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly truncatedForInput: boolean;
  readonly omittedBeforeSeq: number | null;
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function sliceSafeHead(text: string, maxChars: number): string {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = Math.floor(maxChars);
  if (end <= 0) return "";
  if (isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
    end -= 1;
  }
  return text.slice(0, end);
}

export function repairCuratorEllipsisSplit(text: string): string {
  return text.replace(SPLIT_HIGH_BEFORE_ELLIPSIS, "");
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isValidToolCallDetail(detail: Record<string, unknown>): boolean {
  switch (detail.type) {
    case "shell":
      return typeof detail.command === "string";
    case "read":
    case "edit":
    case "write":
      return typeof detail.filePath === "string";
    case "search":
      return isOptionalString(detail.query);
    case "fetch":
      return isOptionalString(detail.url);
    case "worktree_setup":
      return isOptionalString(detail.branchName);
    case "plain_text":
      return isOptionalString(detail.label) && isOptionalString(detail.text);
    case "sub_agent":
    case "plan":
    case "unknown":
      return true;
    default:
      return false;
  }
}

export function isValidTimelineItem(value: unknown): value is AgentTimelineItem {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return typeof value.text === "string";
    case "tool_call": {
      if (
        typeof value.name !== "string" ||
        typeof value.status !== "string" ||
        !isOptionalString(value.callId) ||
        (value.metadata !== undefined && !isRecord(value.metadata)) ||
        !isRecord(value.detail) ||
        !isValidToolCallDetail(value.detail)
      ) {
        return false;
      }
      if (value.mcp !== undefined) {
        if (
          !isRecord(value.mcp) ||
          typeof value.mcp.server !== "string" ||
          typeof value.mcp.tool !== "string"
        ) {
          return false;
        }
      }
      if (value.agentMessage !== undefined) {
        if (!isRecord(value.agentMessage)) return false;
        if (value.agentMessage.event === "message") {
          const sender = value.agentMessage.sender;
          if (
            !isRecord(sender) ||
            typeof sender.id !== "string" ||
            !isOptionalString(sender.title) ||
            !isOptionalString(value.agentMessage.text)
          ) {
            return false;
          }
        }
      }
      return true;
    }
    case "todo":
      return (
        Array.isArray(value.items) &&
        value.items.every((entry) => isRecord(entry) && typeof entry.text === "string")
      );
    case "notification":
      return typeof value.level === "string" && typeof value.message === "string";
    case "error":
      return typeof value.message === "string";
    case "compaction":
      return typeof value.status === "string";
    case "provider_switch":
      return typeof value.fromProvider === "string" && typeof value.toProvider === "string";
    default:
      return false;
  }
}

export function tailTruncateText(text: string, maxChars: number): string {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const limit = Math.floor(maxChars);
  if (limit <= 0) return "";
  const takeTail = (budget: number): string => {
    if (budget <= 0) return "";
    let start = text.length - budget;
    if (
      start > 0 &&
      start < text.length &&
      isLowSurrogate(text.charCodeAt(start)) &&
      isHighSurrogate(text.charCodeAt(start - 1))
    ) {
      start += 1;
    }
    return text.slice(start);
  };
  if (limit <= TRUNCATED_PREFIX.length) {
    return takeTail(limit);
  }
  return `${TRUNCATED_PREFIX}${takeTail(limit - TRUNCATED_PREFIX.length)}`;
}

export function formatShellToolCallWithOutput(
  item: ToolCallTimelineItem,
  maxOutputChars = COMMAND_OUTPUT_TAIL_CHARS,
): string | null {
  if (!isRecord(item) || !isRecord(item.detail) || item.detail.type !== "shell") return null;
  if (typeof item.detail.command !== "string") return null;
  const parts = [`[Shell] ${item.detail.command}`];
  if (typeof item.detail.exitCode === "number" && Number.isFinite(item.detail.exitCode)) {
    parts.push(`Exit code: ${item.detail.exitCode}`);
  }
  if (typeof item.detail.output === "string" && item.detail.output.trim().length > 0) {
    parts.push(tailTruncateText(item.detail.output.trim(), maxOutputChars));
  }
  return parts.join("\n");
}

function formatToolCallForHandoff(item: ToolCallTimelineItem): string | null {
  const shellText = formatShellToolCallWithOutput(item, COMMAND_OUTPUT_TAIL_CHARS);
  if (shellText) return shellText;
  const entries = curateProjectedActivityEntries([item], {
    maxItems: 0,
    includeKinds: ["tool_call"],
    includeExternalToolInput: false,
  });
  if (entries.length === 0) return null;
  return entries.map((entry) => repairCuratorEllipsisSplit(entry.text)).join("\n");
}

function formatRowForHandoff(row: ProjectedTimelineRow): { seq: number; text: string } | null {
  if (
    !isRecord(row) ||
    typeof row.seqStart !== "number" ||
    !Number.isSafeInteger(row.seqStart) ||
    !isValidTimelineItem(row.item)
  ) {
    return null;
  }
  const item = row.item;
  if (!SOURCE_KINDS.includes(item.type)) return null;
  const seq = row.seqStart;
  if (item.type === "tool_call") {
    const formatted = formatToolCallForHandoff(item);
    return formatted ? { seq, text: `[seq ${seq}] ${formatted}` } : null;
  }
  const entries = curateProjectedActivityEntries([item], {
    maxItems: 0,
    labelAssistantMessages: true,
    includeKinds: SOURCE_KINDS,
    includeExternalToolInput: false,
  });
  if (entries.length === 0) return null;
  return {
    seq,
    text: entries
      .map((entry) => `[seq ${seq}] ${repairCuratorEllipsisSplit(entry.text)}`)
      .join("\n"),
  };
}

export function curateHandoffSource(input: {
  readonly rows: readonly ProjectedTimelineRow[];
  readonly maxInputChars?: number;
}): CuratedHandoffSource {
  const maxInputChars = input.maxInputChars ?? MAX_COMPACTION_INPUT_CHARS;
  const validRows = Array.isArray(input.rows)
    ? input.rows.filter(
        (row): row is ProjectedTimelineRow =>
          isRecord(row) &&
          typeof row.seqStart === "number" &&
          Number.isSafeInteger(row.seqStart) &&
          isValidTimelineItem(row.item),
      )
    : [];
  const sortedRows = [...validRows].sort((left, right) => {
    const leftEnd =
      typeof left.seqEnd === "number" && Number.isSafeInteger(left.seqEnd)
        ? left.seqEnd
        : left.seqStart;
    const rightEnd =
      typeof right.seqEnd === "number" && Number.isSafeInteger(right.seqEnd)
        ? right.seqEnd
        : right.seqStart;
    return left.seqStart - right.seqStart || leftEnd - rightEnd;
  });
  const formattedRows: Array<{ seq: number; text: string }> = [];
  for (const row of sortedRows) {
    const formatted = formatRowForHandoff(row);
    if (formatted) {
      formattedRows.push(formatted);
    }
  }

  if (formattedRows.length === 0) {
    return {
      text: "",
      estimatedTokens: 0,
      itemCount: 0,
      firstSeq: null,
      lastSeq: null,
      truncatedForInput: false,
      omittedBeforeSeq: null,
    };
  }

  const fullText = formattedRows.map((entry) => entry.text).join("\n\n");
  if (fullText.length <= maxInputChars) {
    return {
      text: fullText,
      estimatedTokens: estimateTextTokens(fullText),
      itemCount: formattedRows.length,
      firstSeq: formattedRows.at(0)?.seq ?? null,
      lastSeq: formattedRows.at(-1)?.seq ?? null,
      truncatedForInput: false,
      omittedBeforeSeq: null,
    };
  }

  const kept: Array<{ seq: number; text: string }> = [];
  let remaining = maxInputChars;
  for (let i = formattedRows.length - 1; i >= 0; i -= 1) {
    const entry = formattedRows.at(i);
    if (!entry) continue;
    const cost = entry.text.length + (kept.length > 0 ? 2 : 0);
    if (cost > remaining) {
      if (kept.length === 0 && remaining > 0) {
        kept.push({ seq: entry.seq, text: tailTruncateText(entry.text, remaining) });
      }
      break;
    }
    kept.push(entry);
    remaining -= cost;
  }
  kept.reverse();
  const text = kept.map((entry) => entry.text).join("\n\n");
  const firstKept = kept.at(0);
  const lastKept = kept.at(-1);
  return {
    text,
    estimatedTokens: estimateTextTokens(text),
    itemCount: kept.length,
    firstSeq: firstKept?.seq ?? null,
    lastSeq: lastKept?.seq ?? null,
    truncatedForInput: true,
    omittedBeforeSeq: firstKept?.seq ?? null,
  };
}

function sanitizeHeaderValue(value: string | null | undefined, maxChars?: number): string {
  if (typeof value !== "string") return "";
  const collapsed = value.replace(/[\r\n]+/g, " ").trim();
  const bounded = maxChars !== undefined ? sliceSafeHead(collapsed, maxChars) : collapsed;
  return escapeEnvelopeTags(bounded);
}

export function wrapHandoffContext(input: {
  readonly body: string;
  readonly agentId: string;
  readonly fromProvider: AgentProvider;
  readonly toProvider: AgentProvider;
  readonly mode: "verbatim" | "compacted";
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly firstSeq?: number | null;
  readonly lastSeq?: number | null;
}): string {
  const safeAgentId = sanitizeHeaderValue(input.agentId);
  const headerLines = [
    input.mode === "compacted"
      ? `Compacted chat history from this ren thread before switching from ${input.fromProvider} to ${input.toProvider}.`
      : `Chat history from this ren thread before switching from ${input.fromProvider} to ${input.toProvider}.`,
    `Source thread: ${safeAgentId}`,
  ];
  const title = sanitizeHeaderValue(input.agentTitle, 1_000);
  const cwd = sanitizeHeaderValue(input.cwd, 1_000);
  if (title) headerLines.push(`Conversation: ${title}`);
  if (cwd) headerLines.push(`Directory: ${cwd}`);
  if (input.mode === "compacted") {
    const range =
      input.firstSeq != null && input.lastSeq != null
        ? ` (seq ${input.firstSeq}–${input.lastSeq})`
        : "";
    headerLines.push(
      `If you need exact earlier logs or omitted details${range}, call get_agent_activity({ agentId: ${JSON.stringify(safeAgentId)}, afterSeq, beforeSeq }).`,
    );
  }
  const safeBody = escapeEnvelopeTags(input.body);
  return `<chat-history-summary>\n${headerLines.join("\n")}\n\n${safeBody}\n</chat-history-summary>`;
}
