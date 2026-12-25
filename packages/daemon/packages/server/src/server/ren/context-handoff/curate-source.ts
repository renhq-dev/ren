import type {
  AgentProvider,
  AgentTimelineItem,
  ToolCallTimelineItem,
} from "../../agent/agent-sdk-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import { curateProjectedActivityEntries } from "../../agent/activity-curator.js";

export const VERBATIM_HANDOFF_TOKEN_THRESHOLD = 8_000;
export const COMMAND_OUTPUT_TAIL_CHARS = 2_000;
export const MAX_COMPACTION_INPUT_CHARS = 180_000;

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

export function tailTruncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const tail = text.slice(-maxChars).replace(/^[\uDC00-\uDFFF]/u, "");
  return `[truncated]\n${tail}`;
}

export function formatShellToolCallWithOutput(
  item: ToolCallTimelineItem,
  maxOutputChars = COMMAND_OUTPUT_TAIL_CHARS,
): string | null {
  if (item.detail.type !== "shell") return null;
  const parts = [`[Shell] ${item.detail.command}`];
  if (typeof item.detail.exitCode === "number") {
    parts.push(`Exit code: ${item.detail.exitCode}`);
  }
  if (item.detail.output && item.detail.output.trim().length > 0) {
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
  return entries.map((entry) => entry.text).join("\n");
}

function formatRowForHandoff(row: ProjectedTimelineRow): { seq: number; text: string } | null {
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
    text: entries.map((entry) => `[seq ${seq}] ${entry.text}`).join("\n"),
  };
}

export function curateHandoffSource(input: {
  readonly rows: readonly ProjectedTimelineRow[];
  readonly maxInputChars?: number;
}): CuratedHandoffSource {
  const maxInputChars = input.maxInputChars ?? MAX_COMPACTION_INPUT_CHARS;
  const sortedRows = [...input.rows].sort(
    (left, right) => left.seqStart - right.seqStart || left.seqEnd - right.seqEnd,
  );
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
  const headerLines = [
    input.mode === "compacted"
      ? `Compacted chat history from this ren thread before switching from ${input.fromProvider} to ${input.toProvider}.`
      : `Chat history from this ren thread before switching from ${input.fromProvider} to ${input.toProvider}.`,
    `Source thread: ${input.agentId}`,
  ];
  const title = input.agentTitle?.trim().slice(0, 1_000);
  const cwd = input.cwd?.trim().slice(0, 1_000);
  if (title) headerLines.push(`Conversation: ${title}`);
  if (cwd) headerLines.push(`Directory: ${cwd}`);
  if (input.mode === "compacted") {
    const range =
      input.firstSeq != null && input.lastSeq != null
        ? ` (seq ${input.firstSeq}–${input.lastSeq})`
        : "";
    headerLines.push(
      `If you need exact earlier logs or omitted details${range}, call get_agent_activity({ agentId: "${input.agentId}", afterSeq, beforeSeq }).`,
    );
  }
  return `<chat-history-summary>\n${headerLines.join("\n")}\n\n${input.body}\n</chat-history-summary>`;
}
