import type { AgentManager } from "../../agent/agent-manager.js";
import type { TimelineHead } from "../../agent/timeline/index.js";
import { HandoffTimelineItemSchema } from "@ren/protocol/ren/handoff";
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
const COMMAND_OUTPUT_TAIL_CHARS = 2_000;
const MAX_COMPACTION_INPUT_CHARS = 180_000;

export type HandoffSurface = "provider_switch" | "fork" | "fresh_thread" | "subagent";

interface RawOrProjectedTimelineRow {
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
  readonly userTurns: number;
  readonly text: string;
  readonly estimatedTokens: number;
  readonly itemCount: number;
  readonly hasContent: boolean;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly truncatedForInput: boolean;
  readonly sourceTruncated: boolean;
  readonly omittedBeforeSeq: number | null;
}

function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

export function repairCuratorEllipsisSplit(text: string): string {
  return text.replace(SPLIT_HIGH_BEFORE_ELLIPSIS, "");
}

export function isValidTimelineItem(value: unknown): value is AgentTimelineItem {
  return HandoffTimelineItemSchema.safeParse(value).success;
}

export function headTailTruncateText(
  text: string,
  maxChars: number,
  originalLength = text.length,
): { readonly text: string; readonly truncated: boolean } {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) {
    return { text: "", truncated: text.length > 0 };
  }
  const limit = Math.floor(maxChars);
  if (text.length <= limit) return { text, truncated: false };
  const sampleMarker = `\n[truncated ${originalLength} chars]\n`;
  if (limit <= sampleMarker.length + 12) {
    return { text: sliceSafeHead(text, limit), truncated: true };
  }
  const available = limit - sampleMarker.length;
  const headBudget = Math.max(1, Math.ceil(available * 0.55));
  const tailBudget = Math.max(1, available - headBudget);
  const head = sliceSafeHead(text, headBudget);
  const tail = sliceSafeTail(text.slice(head.length), tailBudget);
  const omitted = Math.max(1, originalLength - head.length - tail.length);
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
  return stringifyUnknown(error).trim();
}

function textOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function safeTrim(value: unknown): string {
  return textOrEmpty(value).trim();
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

function nonBlank(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : "";
}

function lines(parts: string[], separator = "\n"): string {
  return parts.filter(Boolean).join(separator);
}

function values(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function extractToolOutputText({ detail }: ToolCallTimelineItem): string {
  switch (detail.type) {
    case "shell":
      return textOrEmpty(detail.output);
    case "read":
    case "write":
      return textOrEmpty(detail.content);
    case "plain_text":
    case "plan":
      return textOrEmpty(detail.text);
    case "edit": {
      const diff = textOrEmpty(detail.unifiedDiff);
      if (diff) return diff;
      const changes: string[] = [];
      if (typeof detail.oldString === "string") changes.push(`- ${detail.oldString}`);
      if (typeof detail.newString === "string") changes.push(`+ ${detail.newString}`);
      if (!changes.length) return "";
      const path = textOrEmpty(detail.filePath);
      return [`--- ${path}`, `+++ ${path}`, ...changes].join("\n");
    }
    case "search": {
      const mode = safeTrim(detail.mode);
      const meta = lines(
        [
          mode && `mode: ${mode}`,
          Number.isFinite(detail.numMatches) ? `matches: ${detail.numMatches}` : "",
          Number.isFinite(detail.numFiles) ? `files: ${detail.numFiles}` : "",
          detail.truncated === true ? "truncated: true" : "",
        ],
        ", ",
      );
      const results = values(detail.webResults)
        .filter(isRecord)
        .map(({ title, url }) => {
          const label = lines([safeTrim(title), safeTrim(url)], ": ");
          return label && `- ${label}`;
        });
      return lines(
        [
          meta,
          nonBlank(detail.content),
          lines(values(detail.filePaths).map(textOrEmpty)),
          lines(results),
          lines(values(detail.annotations).map(safeTrim)),
        ],
        "\n\n",
      );
    }
    case "fetch": {
      const code = Number.isFinite(detail.code) ? String(detail.code) : "";
      const status = lines([code, safeTrim(detail.codeText)], " ");
      const size = Number.isFinite(detail.bytes) ? `(${detail.bytes} bytes)` : "";
      const header = lines([status && `HTTP ${status}`, size], " ");
      return lines([header, nonBlank(detail.result)]);
    }
    case "worktree_setup": {
      const log = nonBlank(detail.log);
      if (log) return log;
      return values(detail.commands)
        .filter(isRecord)
        .map((cmd) => {
          const exit = Number.isFinite(cmd.exitCode) ? `, exit ${String(cmd.exitCode)}` : "";
          const header = `$ ${safeTrim(cmd.command)} (${safeTrim(cmd.status)}${exit})`;
          return lines([header, safeTrim(cmd.log)]);
        })
        .join("\n\n");
    }
    case "sub_agent": {
      const log = nonBlank(detail.log);
      if (log) return log;
      return lines(
        values(detail.actions)
          .filter(isRecord)
          .map((action) => {
            const index = Number.isFinite(action.index) ? `#${String(action.index)} ` : "";
            const summary = safeTrim(action.summary);
            return `${index}${safeTrim(action.toolName)}${summary ? `: ${summary}` : ""}`;
          }),
      );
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

export type HandoffRows = readonly ProjectedTimelineRow[] | AsyncIterable<ProjectedTimelineRow>;

export function handoffRows(
  manager: AgentManager,
  agentId: string,
  head: TimelineHead,
  maxSeq = head.seq,
): AsyncIterable<ProjectedTimelineRow> {
  return {
    async *[Symbol.asyncIterator]() {
      for await (const row of manager.walkTimelineForward(agentId, {
        expected: head,
        batchSize: 80,
      })) {
        if (row.seqStart > maxSeq) break;
        if (row.seqEnd <= maxSeq) yield row;
      }
    },
  };
}

export function scopedHandoffRows(rows: HandoffRows, maxSeq?: number | null): HandoffRows {
  if (!(Symbol.asyncIterator in rows))
    return scopeTimelineRowsForCutoff(rows, { maxSeq: maxSeq ?? null });
  return {
    async *[Symbol.asyncIterator]() {
      for await (const row of rows) {
        if (maxSeq != null && row.seqStart > maxSeq) break;
        if (isValidProjectedRow(row) && (maxSeq == null || row.seqEnd <= maxSeq)) yield row;
      }
    },
  };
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
  if (!Array.isArray(rows)) return [];
  const { maxSeq } = options;
  const end = (row: ProjectedTimelineRow) =>
    Number.isSafeInteger(row.seqEnd) ? row.seqEnd : row.seqStart;
  return rows
    .filter(
      (row): row is ProjectedTimelineRow =>
        isValidProjectedRow(row) &&
        (maxSeq == null || (row.seqStart <= maxSeq && end(row) <= maxSeq)),
    )
    .sort((a, b) => a.seqStart - b.seqStart || end(a) - end(b));
}

export async function curateHandoffSource(input: {
  readonly rows: HandoffRows;
  readonly maxInputChars?: number;
  readonly prescoped?: boolean;
}): Promise<CuratedHandoffSource> {
  const maxInputChars = input.maxInputChars ?? MAX_COMPACTION_INPUT_CHARS;
  const rows = input.prescoped ? input.rows : scopedHandoffRows(input.rows);
  const kept: Array<{ seq: number; text: string }> = [];
  let hasContent = false;
  let userTurns = 0;
  let length = 0;
  let sourceTruncated = false;
  let truncatedForInput = false;
  for await (const row of rows) {
    if (row.item.type === "user_message" && row.item.text.trim()) userTurns++;
    const entry = formatRowForHandoff(row);
    if (!entry) continue;
    hasContent ||= row.item.type !== "provider_switch";
    sourceTruncated ||= entry.truncated;
    length += entry.text.length + (kept.length ? 2 : 0);
    kept.push(entry);
    while (length > maxInputChars && kept.length > 1) {
      const dropped = kept.shift();
      if (!dropped) break;
      length -= dropped.text.length + 2;
      truncatedForInput = true;
    }
    if (length > maxInputChars) {
      entry.text = tailTruncateText(entry.text, maxInputChars);
      length = entry.text.length;
      truncatedForInput = true;
    }
  }
  const text = kept.map((entry) => entry.text).join("\n\n");
  const firstSeq = kept.at(0)?.seq ?? null;
  return {
    text,
    estimatedTokens: estimateTextTokens(text),
    itemCount: kept.length,
    hasContent,
    userTurns,
    firstSeq,
    lastSeq: kept.at(-1)?.seq ?? null,
    truncatedForInput,
    sourceTruncated: sourceTruncated || truncatedForInput,
    omittedBeforeSeq: truncatedForInput ? firstSeq : null,
  };
}

function sanitizeHeaderValue(value: string | null | undefined, maxChars?: number): string {
  if (typeof value !== "string") return "";
  const collapsed = value.replace(/[\r\n]+/g, " ").trim();
  const bounded = maxChars !== undefined ? sliceSafeHead(collapsed, maxChars) : collapsed;
  return escapeEnvelopeTags(bounded);
}

export function formatCharSize(chars: number): string {
  if (chars < 1_000) return `${chars} chars`;
  return `${(chars / 1_024).toFixed(1)} KB`;
}

function formatBundleHeaderLines(bundle: BundleHeaderDescriptor, maxSeq?: number | null): string[] {
  const scopeNote = maxSeq != null ? `, seq <= ${maxSeq}` : "";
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
  if (input.maxSeq != null) {
    lines.push(`Checkpoint cutoff: seq <= ${input.maxSeq}`);
  }
  const isHistoricalCutoff = input.surface === "fork" || input.maxSeq != null;
  if (input.bundle) {
    lines.push(...formatBundleHeaderLines(input.bundle, input.maxSeq));
  } else if (input.includeRetrievalHint !== false && !isHistoricalCutoff) {
    const range =
      input.firstSeq != null && input.lastSeq != null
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

export function wrapHandoffContext(
  input: Omit<HandoffHeaderInput, "surface"> & {
    readonly body: string;
  },
): string {
  const headerLines = buildHandoffHeaderLines({
    ...input,
    surface: "provider_switch",
    includeRetrievalHint: input.includeRetrievalHint === true,
  });
  return formatHandoffEnvelope(headerLines, input.body);
}
