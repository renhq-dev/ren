import type { AgentTimelineItem } from "../../agent/agent-sdk-types.js";
import { curateProjectedActivityEntries } from "../../agent/activity-curator.js";
import { projectTimelineRows } from "../../agent/timeline-projection.js";
import { formatShellToolCallWithOutput } from "./curate-source.js";

const RANGE_SHELL_OUTPUT_CHARS = 4_000;
const TRUNCATION_SUFFIX = "\n[Output truncated; narrow afterSeq/beforeSeq to read more]";

export interface ActivityRangeRow {
  seq: number;
  seqStart?: number;
  seqEnd?: number;
  timestamp?: string;
  item: AgentTimelineItem;
}

export interface SummarizeActivityRangeOptions {
  limit?: number;
  afterSeq?: number;
  beforeSeq?: number;
  maxChars?: number;
  hasOlderHint?: boolean;
  hasNewerHint?: boolean;
}

export interface ActivityRangeSummary {
  updateCount: number;
  content: string;
  firstSeq: number | null;
  lastSeq: number | null;
  hasOlder: boolean;
  hasNewer: boolean;
  truncated: boolean;
}

interface NormalizedActivityRow {
  seqStart: number;
  seqEnd: number;
  item: AgentTimelineItem;
}

function normalizeRows(rows: readonly ActivityRangeRow[]): NormalizedActivityRow[] {
  const alreadyProjected = rows.length > 0 && rows.every((row) => typeof row.seqStart === "number");
  const normalized: NormalizedActivityRow[] = alreadyProjected
    ? rows.map((row) => ({
        seqStart: row.seqStart!,
        seqEnd: row.seqEnd ?? row.seq,
        item: row.item,
      }))
    : projectTimelineRows({
        rows: rows.map((row) => ({
          seq: row.seq,
          timestamp: row.timestamp ?? "",
          item: row.item,
        })),
        mode: "projected",
      }).map((entry) => ({
        seqStart: entry.seqStart,
        seqEnd: entry.seqEnd,
        item: entry.item,
      }));

  return normalized.sort(
    (left, right) => left.seqStart - right.seqStart || left.seqEnd - right.seqEnd,
  );
}

function formatActivityRow(row: NormalizedActivityRow, includeShellOutput: boolean): string[] {
  if (includeShellOutput && row.item.type === "tool_call" && row.item.detail.type === "shell") {
    const shellText = formatShellToolCallWithOutput(row.item, RANGE_SHELL_OUTPUT_CHARS);
    if (shellText) return [`[seq ${row.seqStart}] ${shellText}`];
  }
  const entries = curateProjectedActivityEntries([row.item], { maxItems: 0 });
  return entries.map((entry) => `[seq ${row.seqStart}] ${entry.text}`);
}

export function isRenderableActivityItem(
  item: AgentTimelineItem,
  includeShellOutput: boolean,
): boolean {
  return formatActivityRow({ seqStart: 0, seqEnd: 0, item }, includeShellOutput).length > 0;
}

function clampSingleBlock(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return text.slice(0, maxChars);
  }
  return `${text.slice(0, maxChars - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`;
}

export function summarizeAgentActivityRange(
  rows: readonly ActivityRangeRow[],
  options: SummarizeActivityRangeOptions = {},
): ActivityRangeSummary {
  const projected = normalizeRows(rows);
  const { afterSeq, beforeSeq, limit, maxChars } = options;
  const includeShellOutput = afterSeq !== undefined || beforeSeq !== undefined;

  const renderable = projected
    .map((row) => ({
      row,
      lines: formatActivityRow(row, includeShellOutput),
    }))
    .filter((entry) => entry.lines.length > 0);

  const filtered = renderable.filter(({ row }) => {
    if (afterSeq !== undefined && row.seqStart <= afterSeq) return false;
    if (beforeSeq !== undefined && row.seqStart >= beforeSeq) return false;
    return true;
  });

  const hasRangeBefore =
    filtered.length > 0 &&
    renderable.some(({ row }) => row.seqStart < filtered[0]!.row.seqStart);
  const hasRangeAfter =
    filtered.length > 0 &&
    renderable.some(({ row }) => row.seqStart > filtered[filtered.length - 1]!.row.seqStart);

  const positiveLimit =
    typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;

  let selected = filtered;
  let clippedOlder = false;
  let clippedNewer = false;

  if (positiveLimit > 0 && filtered.length > positiveLimit) {
    if (afterSeq !== undefined) {
      selected = filtered.slice(0, positiveLimit);
      clippedNewer = true;
    } else {
      selected = filtered.slice(-positiveLimit);
      clippedOlder = true;
    }
  }

  const positiveMaxChars =
    typeof maxChars === "number" && Number.isFinite(maxChars) && maxChars > 0
      ? Math.floor(maxChars)
      : 0;

  const includedRows: NormalizedActivityRow[] = [];
  const blocks: string[] = [];
  let bodyLength = 0;
  let truncated = false;
  let clippedByChars = false;

  for (let index = 0; index < selected.length; index += 1) {
    const { row, lines: renderedLines } = selected[index]!;
    const block = renderedLines.join("\n");
    const separator = blocks.length > 0 ? 1 : 0;
    const candidateLength = bodyLength + separator + block.length;

    if (positiveMaxChars > 0 && candidateLength > positiveMaxChars) {
      truncated = true;
      if (blocks.length === 0) {
        blocks.push(clampSingleBlock(block, positiveMaxChars));
        includedRows.push(row);
        if (index + 1 < selected.length) {
          clippedByChars = true;
        }
      } else {
        clippedByChars = true;
      }
      break;
    }

    blocks.push(block);
    includedRows.push(row);
    bodyLength = candidateLength;
  }

  if (clippedByChars && positiveMaxChars > 0) {
    const joined = blocks.join("\n");
    if (joined.length + TRUNCATION_SUFFIX.length <= positiveMaxChars) {
      blocks.push(TRUNCATION_SUFFIX.slice(1));
    }
  }

  const body = blocks.length > 0 ? blocks.join("\n") : "No activity to display.";
  const totalProjected = renderable.length;
  const shownProjected = includedRows.length;
  const noun = totalProjected === 1 ? "activity" : "activities";
  const countHeader =
    shownProjected < totalProjected
      ? `Showing ${shownProjected} of ${totalProjected} ${noun}`
      : `Showing all ${totalProjected} ${noun}`;

  return {
    updateCount: rows.length,
    content: `${countHeader}\n\n${body}`,
    firstSeq: includedRows.length > 0 ? includedRows[0]!.seqStart : null,
    lastSeq: includedRows.length > 0 ? includedRows[includedRows.length - 1]!.seqStart : null,
    hasOlder: Boolean(options.hasOlderHint) || hasRangeBefore || clippedOlder,
    hasNewer: Boolean(options.hasNewerHint) || hasRangeAfter || clippedNewer || clippedByChars,
    truncated,
  };
}
