import { isRecord } from "@ren/protocol/ren/records";
import { isTimelineTurnTrigger } from "@ren/protocol/timeline-turn";
import type {
  AgentProvider,
  AgentTimelineItem,
  ToolCallTimelineItem,
} from "../../agent/agent-sdk-types.js";
import { projectTimelineRows, type ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import { curateProjectedActivityEntries } from "../../agent/activity-curator.js";
import { sliceSafeHead, sliceSafeTail } from "../utils.js";
import { escapeEnvelopeTags } from "./escape-inline.js";

export { sliceSafeHead };

declare const TIMELINE_REVISION_BRAND: unique symbol;

export type TimelineRevision = string & {
  readonly [TIMELINE_REVISION_BRAND]: "TimelineRevision";
};

export function formatTimelineRevision(
  epoch: string | null | undefined,
  retirementCount?: number,
): TimelineRevision | null {
  const trimmed = typeof epoch === "string" ? epoch.trim() : "";
  if (!trimmed) return null;
  const revision =
    typeof retirementCount === "number" && Number.isFinite(retirementCount) && retirementCount >= 0
      ? `${trimmed}#r${Math.floor(retirementCount)}`
      : trimmed;
  return revision as TimelineRevision;
}

export const VERBATIM_HANDOFF_TOKEN_THRESHOLD = 8_000;
export const COMMAND_OUTPUT_TAIL_CHARS = 2_000;
export const MAX_COMPACTION_INPUT_CHARS = 180_000;

export type HandoffSurface = "provider_switch" | "fork" | "fresh_thread" | "subagent";

export interface RawOrProjectedTimelineRow {
  readonly seq: number;
  readonly seqStart?: number;
  readonly seqEnd?: number;
  readonly sourceSeqRanges?: ProjectedTimelineRow["sourceSeqRanges"];
  readonly collapsed?: ProjectedTimelineRow["collapsed"];
  readonly timestamp?: string;
  readonly rejected?: boolean;
  readonly item: AgentTimelineItem;
}

export interface BundleHeaderDescriptor {
  readonly conversationPath: string;
  readonly indexPath: string;
  readonly outputsDir: string | null;
  readonly outputFileCount: number;
  readonly conversationChars: number;
  readonly dialogueTurnCount: number;
}

export interface HandoffHeaderInput {
  readonly agentId: string;
  readonly surface: HandoffSurface;
  readonly fromProvider?: AgentProvider;
  readonly toProvider?: AgentProvider;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly epoch?: string | null;
  readonly maxSeq?: number | null;
  readonly firstSeq?: number | null;
  readonly lastSeq?: number | null;
  readonly includeRetrievalHint?: boolean;
  readonly bundle?: BundleHeaderDescriptor | null;
}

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
  readonly sourceTruncated: boolean;
  readonly omittedBeforeSeq: number | null;
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

export function repairCuratorEllipsisSplit(text: string): string {
  return text.replace(SPLIT_HIGH_BEFORE_ELLIPSIS, "");
}

const isOptStr = (value: unknown): boolean => value === undefined || typeof value === "string";

function isValidToolCallDetail(detail: Record<string, unknown>): boolean {
  switch (detail.type) {
    case "shell":
      return typeof detail.command === "string";
    case "read":
    case "edit":
    case "write":
      return typeof detail.filePath === "string";
    case "search":
      return isOptStr(detail.query);
    case "fetch":
      return isOptStr(detail.url);
    case "worktree_setup":
      return isOptStr(detail.branchName);
    case "plain_text":
      return isOptStr(detail.label) && isOptStr(detail.text);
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
        !isOptStr(value.callId) ||
        (value.metadata !== undefined && !isRecord(value.metadata)) ||
        !isRecord(value.detail) ||
        !isValidToolCallDetail(value.detail)
      ) {
        return false;
      }
      if (
        value.mcp !== undefined &&
        (!isRecord(value.mcp) ||
          typeof value.mcp.server !== "string" ||
          typeof value.mcp.tool !== "string")
      ) {
        return false;
      }
      if (value.agentMessage !== undefined) {
        if (!isRecord(value.agentMessage)) return false;
        if (value.agentMessage.event === "message") {
          const sender = value.agentMessage.sender;
          if (
            !isRecord(sender) ||
            typeof sender.id !== "string" ||
            !isOptStr(sender.title) ||
            !isOptStr(value.agentMessage.text)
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

export function headTailTruncateText(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) {
    return { text: "", truncated: text.length > 0 };
  }
  const limit = Math.floor(maxChars);
  if (text.length <= limit) return { text, truncated: false };
  const sampleMarker = `\n[truncated ${text.length} chars]\n`;
  if (limit <= sampleMarker.length + 12) {
    return { text: sliceSafeHead(text, limit), truncated: true };
  }
  const available = limit - sampleMarker.length;
  const headBudget = Math.max(1, Math.ceil(available * 0.55));
  const tailBudget = Math.max(1, available - headBudget);
  const head = sliceSafeHead(text, headBudget);
  const tail = sliceSafeTail(text.slice(head.length), tailBudget);
  const omitted = Math.max(1, text.length - head.length - tail.length);
  const combined = `${head}\n[truncated ${omitted} chars]\n${tail}`;
  return {
    text: combined.length <= limit ? combined : sliceSafeHead(combined, limit),
    truncated: true,
  };
}

export function tailTruncateText(text: string, maxChars: number): string {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const limit = Math.floor(maxChars);
  if (limit <= 0) return "";
  if (limit <= TRUNCATED_PREFIX.length) return sliceSafeTail(text, limit);
  return `${TRUNCATED_PREFIX}${sliceSafeTail(text, limit - TRUNCATED_PREFIX.length)}`;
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

function stringifyUnknown(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

export function formatToolErrorSummary(error: ToolCallTimelineItem["error"]): string {
  if (error === null || error === undefined) return "";
  if (typeof error === "string") return error.trim();
  return stringifyUnknown(error).trim();
}

function safeTrim(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function extractInlineDeliveredMessage(
  item: ToolCallTimelineItem,
): { readonly label: string; readonly body: string } | null {
  if (isRecord(item.agentMessage) && item.agentMessage.event === "message") {
    const sender = isRecord(item.agentMessage.sender) ? item.agentMessage.sender : null;
    const senderLabel = safeTrim(sender?.title) || safeTrim(sender?.id) || "agent";
    const body = safeTrim(item.agentMessage.text);
    if (body) {
      return { label: `[Message received] ${senderLabel}`, body };
    }
  }
  if (isTimelineTurnTrigger(item) && item.detail.type === "plain_text") {
    const body = safeTrim(item.detail.text);
    if (body) {
      const label = safeTrim(item.detail.label) || safeTrim(item.name) || "event";
      return { label: `[${label}]`, body };
    }
  }
  return null;
}

export function extractToolOutputText(item: ToolCallTimelineItem): string {
  const detail = item.detail;
  switch (detail.type) {
    case "shell":
      return typeof detail.output === "string" ? detail.output : "";
    case "read":
      return typeof detail.content === "string" ? detail.content : "";
    case "edit": {
      if (typeof detail.unifiedDiff === "string" && detail.unifiedDiff.length > 0) {
        return detail.unifiedDiff;
      }
      if (typeof detail.oldString === "string" || typeof detail.newString === "string") {
        const filePath = typeof detail.filePath === "string" ? detail.filePath : "";
        const parts: string[] = [`--- ${filePath}`, `+++ ${filePath}`];
        if (typeof detail.oldString === "string") parts.push(`- ${detail.oldString}`);
        if (typeof detail.newString === "string") parts.push(`+ ${detail.newString}`);
        return parts.join("\n");
      }
      return "";
    }
    case "write":
      return typeof detail.content === "string" ? detail.content : "";
    case "search": {
      const parts: string[] = [];
      const meta: string[] = [];
      const mode = safeTrim(detail.mode);
      if (mode) meta.push(`mode: ${mode}`);
      if (typeof detail.numMatches === "number" && Number.isFinite(detail.numMatches)) {
        meta.push(`matches: ${detail.numMatches}`);
      }
      if (typeof detail.numFiles === "number" && Number.isFinite(detail.numFiles)) {
        meta.push(`files: ${detail.numFiles}`);
      }
      if (detail.truncated === true) meta.push("truncated: true");
      if (meta.length > 0) parts.push(meta.join(", "));
      if (typeof detail.content === "string" && detail.content.trim().length > 0) {
        parts.push(detail.content);
      }
      if (Array.isArray(detail.filePaths)) {
        const paths = detail.filePaths.filter(
          (entry): entry is string => typeof entry === "string" && entry.length > 0,
        );
        if (paths.length > 0) parts.push(paths.join("\n"));
      }
      if (Array.isArray(detail.webResults) && detail.webResults.length > 0) {
        const formatted = detail.webResults
          .map((entry) => {
            if (!isRecord(entry)) return "";
            const title = safeTrim(entry.title);
            const url = safeTrim(entry.url);
            if (title && url) return `- ${title}: ${url}`;
            return url ? `- ${url}` : title ? `- ${title}` : "";
          })
          .filter((line) => line.length > 0);
        if (formatted.length > 0) parts.push(formatted.join("\n"));
      }
      if (Array.isArray(detail.annotations) && detail.annotations.length > 0) {
        const notes = detail.annotations
          .map((note) => safeTrim(note))
          .filter((note) => note.length > 0);
        if (notes.length > 0) parts.push(notes.join("\n"));
      }
      return parts.join("\n\n");
    }
    case "fetch": {
      const statusParts: string[] = [];
      const hasCode = typeof detail.code === "number" && Number.isFinite(detail.code);
      const codeText = safeTrim(detail.codeText);
      const hasBytes = typeof detail.bytes === "number" && Number.isFinite(detail.bytes);
      if (hasCode || codeText) {
        const head = hasCode
          ? `HTTP ${detail.code}${codeText ? ` ${codeText}` : ""}`
          : `HTTP ${codeText}`;
        statusParts.push(head);
      }
      if (hasBytes) {
        statusParts.push(`(${detail.bytes} bytes)`);
      }
      const statusHeader = statusParts.join(" ");
      const resultText = typeof detail.result === "string" ? detail.result : "";
      if (resultText.trim().length > 0) {
        return statusHeader ? `${statusHeader}\n${resultText}` : resultText;
      }
      return statusHeader;
    }
    case "plain_text":
      return typeof detail.text === "string" ? detail.text : "";
    case "plan":
      return typeof detail.text === "string" ? detail.text : "";
    case "worktree_setup": {
      if (typeof detail.log === "string" && detail.log.trim().length > 0) {
        return detail.log;
      }
      if (Array.isArray(detail.commands) && detail.commands.length > 0) {
        return detail.commands
          .map((cmd) => {
            if (!isRecord(cmd)) return "";
            const command = safeTrim(cmd.command);
            const status = safeTrim(cmd.status);
            const exitCode =
              typeof cmd.exitCode === "number" && Number.isFinite(cmd.exitCode)
                ? `, exit ${cmd.exitCode}`
                : "";
            const header = `$ ${command} (${status}${exitCode})`.trim();
            const body = safeTrim(cmd.log);
            return body ? `${header}\n${body}` : header;
          })
          .filter((line) => line.length > 0)
          .join("\n\n");
      }
      return "";
    }
    case "sub_agent": {
      if (typeof detail.log === "string" && detail.log.trim().length > 0) {
        return detail.log;
      }
      if (Array.isArray(detail.actions) && detail.actions.length > 0) {
        return detail.actions
          .map((action) => {
            if (!isRecord(action)) return "";
            const index =
              typeof action.index === "number" && Number.isFinite(action.index)
                ? `#${action.index} `
                : "";
            const toolName = safeTrim(action.toolName);
            const summary = safeTrim(action.summary);
            return summary ? `${index}${toolName}: ${summary}` : `${index}${toolName}`;
          })
          .filter((line) => line.length > 0)
          .join("\n");
      }
      return "";
    }
    case "unknown":
      return stringifyUnknown(detail.output);
    default:
      return "";
  }
}

function formatRowForHandoff(
  row: ProjectedTimelineRow,
): { seq: number; text: string; truncated: boolean } | null {
  const item = row.item;
  if (!SOURCE_KINDS.includes(item.type)) return null;
  const seq = row.seqStart;
  if (item.type === "tool_call") {
    const formatted = formatToolCallForHandoff(item);
    if (!formatted) return null;
    const inlineDelivered = extractInlineDeliveredMessage(item);
    const hasError = formatToolErrorSummary(item.error).length > 0;
    const rawOutput = extractToolOutputText(item).trim();
    const fullyRenderedInline =
      inlineDelivered !== null &&
      !hasError &&
      (rawOutput.length === 0 || rawOutput === inlineDelivered.body);
    const omittedOutput = fullyRenderedInline
      ? false
      : item.detail.type === "shell"
        ? typeof item.detail.output === "string" &&
          item.detail.output.trim().length > COMMAND_OUTPUT_TAIL_CHARS
        : rawOutput.length > 0 || hasError;
    return { seq, text: `[seq ${seq}] ${formatted}`, truncated: omittedOutput };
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
    truncated: false,
  };
}

export function normalizeProjectedTimelineRows(
  rows: readonly RawOrProjectedTimelineRow[],
  options?: { readonly validateItems?: boolean },
): ProjectedTimelineRow[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const typedRows: readonly RawOrProjectedTimelineRow[] = rows;
  const inputRows: readonly RawOrProjectedTimelineRow[] =
    options?.validateItems === true
      ? typedRows.filter(
          (row): row is RawOrProjectedTimelineRow =>
            isRecord(row) &&
            typeof row.seq === "number" &&
            Number.isSafeInteger(row.seq) &&
            isValidTimelineItem(row.item),
        )
      : typedRows;
  if (inputRows.length === 0) return [];
  let alreadyProjected = true;
  const projected: ProjectedTimelineRow[] = [];
  for (const row of inputRows) {
    if (typeof row.seqStart !== "number" || !Number.isSafeInteger(row.seqStart)) {
      alreadyProjected = false;
      break;
    }
    const seqEnd =
      typeof row.seqEnd === "number" && Number.isSafeInteger(row.seqEnd) ? row.seqEnd : row.seq;
    projected.push({
      seq: row.seq,
      seqStart: row.seqStart,
      seqEnd,
      sourceSeqRanges: row.sourceSeqRanges ?? [{ startSeq: row.seqStart, endSeq: seqEnd }],
      collapsed: row.collapsed ?? [],
      timestamp: typeof row.timestamp === "string" ? row.timestamp : "",
      ...(row.rejected === true ? { rejected: true } : {}),
      item: row.item,
    });
  }
  if (alreadyProjected) return projected;
  return projectTimelineRows({
    rows: inputRows.map((row) => ({
      seq: row.seq,
      timestamp: typeof row.timestamp === "string" ? row.timestamp : "",
      ...(row.rejected === true ? { rejected: true } : {}),
      item: row.item,
    })),
    mode: "projected",
  }).map((entry) => ({
    ...entry,
    seq: entry.seqEnd,
  }));
}

export function filterScopedRowsByMaxSeq(
  rows: readonly ProjectedTimelineRow[],
  maxSeq: number,
): ProjectedTimelineRow[] {
  const scoped: ProjectedTimelineRow[] = [];
  for (const row of rows) {
    const seqEnd =
      typeof row.seqEnd === "number" && Number.isSafeInteger(row.seqEnd)
        ? row.seqEnd
        : row.seqStart;
    if (row.seqStart > maxSeq || seqEnd > maxSeq) continue;
    scoped.push(row);
  }
  return scoped;
}

function isValidProjectedRow(row: unknown): row is ProjectedTimelineRow {
  return (
    isRecord(row) &&
    typeof row.seqStart === "number" &&
    Number.isSafeInteger(row.seqStart) &&
    row.rejected !== true &&
    isValidTimelineItem(row.item)
  );
}

export function scopeTimelineRowsForCutoff(
  rows: readonly ProjectedTimelineRow[],
  options: {
    readonly maxSeq?: number | null;
  } = {},
): ProjectedTimelineRow[] {
  const maxSeq = options.maxSeq ?? null;
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const validRows: ProjectedTimelineRow[] = [];
  for (const row of rows) {
    if (!isValidProjectedRow(row)) continue;
    if (maxSeq !== null) {
      const seqEnd =
        typeof row.seqEnd === "number" && Number.isSafeInteger(row.seqEnd)
          ? row.seqEnd
          : row.seqStart;
      if (row.seqStart > maxSeq || seqEnd > maxSeq) continue;
    }
    validRows.push(row);
  }
  validRows.sort((left, right) => {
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
  return validRows;
}

export function curateHandoffSource(input: {
  readonly rows: readonly ProjectedTimelineRow[];
  readonly maxInputChars?: number;
  readonly prescoped?: boolean;
}): CuratedHandoffSource {
  const maxInputChars = input.maxInputChars ?? MAX_COMPACTION_INPUT_CHARS;
  const sortedRows = input.prescoped ? input.rows : scopeTimelineRowsForCutoff(input.rows);
  const formattedRows: Array<{ seq: number; text: string; truncated: boolean }> = [];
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
      sourceTruncated: false,
      omittedBeforeSeq: null,
    };
  }

  const fullText = formattedRows.map((entry) => entry.text).join("\n\n");
  const anyRowTruncated = formattedRows.some((entry) => entry.truncated);
  if (fullText.length <= maxInputChars) {
    return {
      text: fullText,
      estimatedTokens: estimateTextTokens(fullText),
      itemCount: formattedRows.length,
      firstSeq: formattedRows.at(0)?.seq ?? null,
      lastSeq: formattedRows.at(-1)?.seq ?? null,
      truncatedForInput: false,
      sourceTruncated: anyRowTruncated,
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
  const ordered = [...kept].reverse();
  const text = ordered.map((entry) => entry.text).join("\n\n");
  const firstKept = ordered.at(0);
  const lastKept = ordered.at(-1);
  return {
    text,
    estimatedTokens: estimateTextTokens(text),
    itemCount: kept.length,
    firstSeq: firstKept?.seq ?? null,
    lastSeq: lastKept?.seq ?? null,
    truncatedForInput: true,
    sourceTruncated: true,
    omittedBeforeSeq: firstKept?.seq ?? null,
  };
}

export function sanitizeHeaderValue(value: string | null | undefined, maxChars?: number): string {
  if (typeof value !== "string") return "";
  const collapsed = value.replace(/[\r\n]+/g, " ").trim();
  const bounded = maxChars !== undefined ? sliceSafeHead(collapsed, maxChars) : collapsed;
  return escapeEnvelopeTags(bounded);
}

export function formatCharSize(chars: number): string {
  if (chars < 1_000) return `${chars} chars`;
  return `${(chars / 1_024).toFixed(1)} KB`;
}

export function formatBundleHeaderLines(
  bundle: BundleHeaderDescriptor,
  maxSeq?: number | null,
): string[] {
  const scopeNote = maxSeq !== undefined && maxSeq !== null ? `, seq <= ${maxSeq}` : "";
  const lines = [
    `Full earlier context (read-only files${scopeNote}):`,
    `- Conversation (${bundle.dialogueTurnCount} ${bundle.dialogueTurnCount === 1 ? "turn" : "turns"}, ${formatCharSize(bundle.conversationChars)}): ${sanitizeHeaderValue(bundle.conversationPath)}`,
    `- Event index: ${sanitizeHeaderValue(bundle.indexPath)}`,
  ];
  if (bundle.outputsDir && bundle.outputFileCount > 0) {
    lines.push(
      `- Raw tool outputs (${bundle.outputFileCount} ${bundle.outputFileCount === 1 ? "file" : "files"}): ${sanitizeHeaderValue(bundle.outputsDir)}`,
    );
  }
  lines.push(
    "Prefer built-in file read and search tools over shell commands on these paths if you need earlier turns, decisions, or exact logs.",
  );
  return lines;
}

export function buildHandoffHeaderLines(input: HandoffHeaderInput): string[] {
  const safeAgentId = sanitizeHeaderValue(input.agentId);
  const lead =
    input.surface === "provider_switch" && input.fromProvider && input.toProvider
      ? `Chat history from this ren thread before switching from ${input.fromProvider} to ${input.toProvider}.`
      : input.surface === "fork"
        ? "Chat history forked from an earlier ren checkpoint."
        : input.surface === "fresh_thread"
          ? "Chat history carried over from a previous ren thread."
          : "Chat history from this ren thread.";
  const lines = [lead, `Source thread: ${safeAgentId}`];
  const title = sanitizeHeaderValue(input.agentTitle, 1_000);
  const cwd = sanitizeHeaderValue(input.cwd, 1_000);
  if (title) lines.push(`Conversation: ${title}`);
  if (cwd) lines.push(`Directory: ${cwd}`);
  if (input.epoch) lines.push(`Timeline epoch: ${sanitizeHeaderValue(input.epoch)}`);
  if (input.maxSeq !== undefined && input.maxSeq !== null) {
    lines.push(`Checkpoint cutoff: seq <= ${input.maxSeq}`);
  }
  const isHistoricalCutoff =
    input.surface === "fork" || (input.maxSeq !== undefined && input.maxSeq !== null);
  if (input.bundle) {
    lines.push(...formatBundleHeaderLines(input.bundle, input.maxSeq));
  } else if (input.includeRetrievalHint !== false && !isHistoricalCutoff) {
    const range =
      input.firstSeq !== undefined &&
      input.firstSeq !== null &&
      input.lastSeq !== undefined &&
      input.lastSeq !== null
        ? ` (seq ${input.firstSeq}–${input.lastSeq})`
        : "";
    lines.push(
      `If you need exact earlier logs or omitted details${range}, call get_agent_activity({ agentId: ${JSON.stringify(safeAgentId)}, afterSeq, beforeSeq }).`,
    );
  }
  return lines;
}

export function formatHandoffEnvelope(headerLines: readonly string[], body: string): string {
  return `<chat-history-summary>\n${headerLines.join("\n")}\n\n${escapeEnvelopeTags(body)}\n</chat-history-summary>`;
}

export function wrapHandoffContext(input: {
  readonly body: string;
  readonly agentId: string;
  readonly surface?: HandoffSurface;
  readonly fromProvider?: AgentProvider;
  readonly toProvider?: AgentProvider;
  readonly agentTitle?: string | null;
  readonly cwd?: string | null;
  readonly epoch?: string | null;
  readonly maxSeq?: number | null;
  readonly firstSeq?: number | null;
  readonly lastSeq?: number | null;
  readonly includeRetrievalHint?: boolean;
  readonly bundle?: BundleHeaderDescriptor | null;
}): string {
  const headerLines = buildHandoffHeaderLines({
    ...input,
    surface: input.surface ?? "provider_switch",
    includeRetrievalHint: input.includeRetrievalHint === true,
  });
  return formatHandoffEnvelope(headerLines, input.body);
}
