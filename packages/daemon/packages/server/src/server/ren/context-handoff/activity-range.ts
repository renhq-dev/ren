import {
  iterateAgentTimelinePages,
  type DaemonClient,
  type FetchAgentTimelinePayload,
} from "@ren/client/internal/daemon-client";
import type { AgentTimelineItem } from "../../agent/agent-sdk-types.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import {
  DEFAULT_AGENT_ACTIVITY_LIMIT,
  normalizeAgentActivityLimit,
  formatActivityCountHeader,
  curateProjectedActivityEntries,
} from "../../agent/activity-curator.js";
import {
  formatShellToolCallWithOutput,
  isValidTimelineItem,
  normalizeProjectedTimelineRows,
  repairCuratorEllipsisSplit,
  sliceSafeHead,
} from "./curate-source.js";

const RANGE_SHELL_OUTPUT_CHARS = 4_000;
const TRUNCATION_SUFFIX = "\n[Output truncated; narrow afterSeq/beforeSeq to read more]";

export interface ActivityRangeRow {
  seq: number;
  seqStart?: number;
  seqEnd?: number;
  timestamp?: string;
  item: AgentTimelineItem;
}

interface SummarizeActivityRangeOptions {
  limit?: number;
  afterSeq?: number;
  beforeSeq?: number;
  maxChars?: number;
  totalRows?: number;
  hasOlderHint?: boolean;
  hasNewerHint?: boolean;
}

interface ActivityRangeSummary {
  updateCount?: number;
  content: string;
  firstSeq: number | null;
  lastSeq: number | null;
  hasOlder: boolean;
  hasNewer: boolean;
  truncated: boolean;
}

type NormalizedActivityRow = Required<Pick<ActivityRangeRow, "seqStart" | "seqEnd" | "item">>;

function formatActivityRow(row: NormalizedActivityRow, includeShellOutput: boolean): string[] {
  if (!isValidTimelineItem(row.item)) return [];
  if (includeShellOutput && row.item.type === "tool_call" && row.item.detail.type === "shell") {
    const shellText = formatShellToolCallWithOutput(row.item, RANGE_SHELL_OUTPUT_CHARS);
    if (shellText) return [`[seq ${row.seqStart}] ${shellText}`];
  }
  const entries = curateProjectedActivityEntries([row.item], { maxItems: 0 });
  return entries.map((entry) => `[seq ${row.seqStart}] ${repairCuratorEllipsisSplit(entry.text)}`);
}

function isRenderableActivityItem(item: AgentTimelineItem, includeShellOutput: boolean): boolean {
  return formatActivityRow({ seqStart: 0, seqEnd: 0, item }, includeShellOutput).length > 0;
}

function clampSingleBlock(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return sliceSafeHead(text, maxChars);
  }
  return `${sliceSafeHead(text, maxChars - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`;
}

function positiveLimit(value = 0): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function summarizeAgentActivityRange(
  rows: readonly ActivityRangeRow[],
  options: SummarizeActivityRangeOptions = {},
): ActivityRangeSummary {
  const safeRows = Array.isArray(rows) ? rows : [];
  const projected = normalizeProjectedTimelineRows(safeRows, { validateItems: true }).sort(
    (left, right) => left.seqStart - right.seqStart || left.seqEnd - right.seqEnd,
  );
  const after = Number.isFinite(options.afterSeq) ? options.afterSeq : undefined;
  const before = Number.isFinite(options.beforeSeq) ? options.beforeSeq : undefined;
  const forward = after !== undefined;
  const includeShellOutput = forward || before !== undefined;
  const renderable = projected
    .map((row) => ({
      seq: row.seqStart,
      lines: formatActivityRow(row, includeShellOutput),
    }))
    .filter((entry) => entry.lines.length);
  const filtered = renderable.filter(
    ({ seq }) => (after === undefined || seq > after) && (before === undefined || seq < before),
  );
  const limit = positiveLimit(options.limit);
  const clipped = limit > 0 && filtered.length > limit;
  const selected = !clipped
    ? filtered
    : forward
      ? filtered.slice(0, limit)
      : filtered.slice(-limit);

  const maxChars = positiveLimit(options.maxChars);
  let body = "";
  let included = 0;
  let truncated = false;
  for (const entry of selected) {
    const block = entry.lines.join("\n");
    const next = body ? `${body}\n${block}` : block;
    if (maxChars && next.length > maxChars) {
      truncated = true;
      if (!included) {
        body = clampSingleBlock(block, maxChars);
        included++;
      }
      break;
    }
    body = next;
    included++;
  }

  const clippedByChars = included < selected.length;
  if (clippedByChars && body.length + TRUNCATION_SUFFIX.length <= maxChars)
    body += TRUNCATION_SUFFIX;

  const totalProjected =
    options.totalRows ??
    (options.hasOlderHint || options.hasNewerHint ? undefined : safeRows.length);
  const countHeader = formatActivityCountHeader({
    shownProjected: included,
    ...(totalProjected !== undefined ? { totalProjected } : {}),
    hasOlder: Boolean(options.hasOlderHint),
    limit: limit || included,
  });

  return {
    ...(totalProjected !== undefined ? { updateCount: totalProjected } : {}),
    content: `${countHeader}\n\n${body || "No activity to display."}`,
    firstSeq: selected[0]?.seq ?? null,
    lastSeq: selected[included - 1]?.seq ?? null,
    hasOlder:
      Boolean(options.hasOlderHint) ||
      (filtered.length > 0 && filtered[0] !== renderable[0]) ||
      (clipped && !forward),
    hasNewer:
      Boolean(options.hasNewerHint) ||
      (filtered.length > 0 && filtered.at(-1) !== renderable.at(-1)) ||
      (clipped && forward) ||
      clippedByChars,
    truncated,
  };
}

export async function fetchLocalAgentActivity(
  manager: AgentManager,
  agentId: string,
  options: SummarizeActivityRangeOptions,
): Promise<ActivityRangeSummary> {
  const head = await manager.describeTimeline(agentId);
  const { afterSeq, beforeSeq } = options;
  if (
    head.size === 0 ||
    (afterSeq !== undefined && beforeSeq !== undefined && beforeSeq <= afterSeq)
  ) {
    return summarizeAgentActivityRange([], options);
  }
  const limit = normalizeAgentActivityLimit(options.limit);
  const walk = {
    expected: head,
    batchSize: Math.min(Math.max(50, limit), DEFAULT_AGENT_ACTIVITY_LIMIT),
  };
  const forward = afterSeq !== undefined;
  const source = forward
    ? manager.walkTimelineForward(agentId, { ...walk, afterSeq })
    : manager.walkTimelineBack(agentId, {
        ...walk,
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      });
  const rows: ActivityRangeRow[] = [];
  let hasOlderHint = forward && afterSeq > 0;
  let hasNewerHint = !forward && beforeSeq !== undefined && beforeSeq <= head.seq;
  let scanned = 0;
  for await (const row of source) {
    if (beforeSeq !== undefined && row.seqStart >= beforeSeq) {
      hasNewerHint = true;
      break;
    }
    scanned++;
    if (!isRenderableActivityItem(row.item, forward || beforeSeq !== undefined)) continue;
    if (rows.length === limit) {
      if (forward) hasNewerHint = true;
      else hasOlderHint = true;
      break;
    }
    rows.push(row);
    if (rows.length === limit && !forward && beforeSeq === undefined) {
      hasOlderHint = scanned < head.size;
      break;
    }
  }
  return summarizeAgentActivityRange(rows, {
    ...options,
    limit,
    hasOlderHint,
    hasNewerHint,
    totalRows: head.size,
  });
}

function hasTimelineRows(window: FetchAgentTimelinePayload["window"] | null | undefined): boolean {
  return window != null && window.minSeq > 0 && window.maxSeq >= window.minSeq;
}

export async function fetchRemoteAgentActivity(
  client: DaemonClient,
  agentId: string,
  options: Pick<SummarizeActivityRangeOptions, "limit" | "afterSeq" | "beforeSeq" | "maxChars">,
): Promise<ActivityRangeSummary> {
  const { limit, afterSeq, beforeSeq } = options;
  if (afterSeq !== undefined && beforeSeq !== undefined && beforeSeq <= afterSeq) {
    return summarizeAgentActivityRange([], options);
  }

  const targetCount = normalizeAgentActivityLimit(limit);
  const forward = afterSeq !== undefined;
  const includeShellOutput = forward || beforeSeq !== undefined;
  let entries: FetchAgentTimelinePayload["entries"] = [];
  let hasOlderHint = false;
  let hasNewerHint = false;
  let scannedSeq: number | undefined;
  let totalRows: number | undefined;

  if (!includeShellOutput) {
    const pages = iterateAgentTimelinePages((request) =>
      client.fetchAgentTimeline(agentId, request),
    );
    let scanned = 0;
    for await (const page of pages) {
      totalRows ??= page.totalCount;
      hasOlderHint = page.hasOlder;
      for (const entry of [...page.entries].reverse()) {
        scanned++;
        if (!isRenderableActivityItem(entry.item, false)) continue;
        entries.push(entry);
        if (entries.length === targetCount) {
          hasOlderHint ||= entry !== page.entries[0];
          break;
        }
      }
      if (entries.length === targetCount) break;
    }
    if (!hasOlderHint) totalRows ??= scanned;
  } else {
    const probe = await client.fetchAgentTimeline(agentId, { direction: "tail", limit: 1 });
    if (!hasTimelineRows(probe.window)) return summarizeAgentActivityRange([], options);
    const { minSeq: windowMinSeq, maxSeq: windowMaxSeq } = probe.window;
    if (forward && afterSeq >= windowMaxSeq) {
      return summarizeAgentActivityRange([], { ...options, hasOlderHint: true });
    }
    if (!forward && beforeSeq !== undefined && beforeSeq <= windowMinSeq) {
      return summarizeAgentActivityRange([], { ...options, hasNewerHint: true });
    }

    totalRows = probe.totalCount;
    const pageLimit = Math.min(200, Math.max(targetCount * 4, 50));
    const maxPages = 10;
    const seen = new Map<number, FetchAgentTimelinePayload["entries"][number]>();
    let cursorSeq = forward
      ? Math.max(afterSeq, windowMinSeq - 1)
      : Math.min(beforeSeq ?? Infinity, windowMaxSeq + 1);

    for (let step = 0; step < maxPages; step += 1) {
      const page = await client.fetchAgentTimeline(agentId, {
        direction: forward ? "after" : "before",
        cursor: { epoch: probe.epoch, seq: cursorSeq },
        limit: pageLimit,
      });
      if (step === 0 || !forward) hasOlderHint = page.hasOlder;
      if (step === 0 || forward) hasNewerHint = page.hasNewer;
      for (const entry of page.entries) {
        seen.set(entry.seqStart, entry);
      }
      const matchingCount = [...seen.values()].filter(
        (entry) =>
          (!forward || entry.seqStart > afterSeq) &&
          (beforeSeq === undefined || entry.seqStart < beforeSeq) &&
          isRenderableActivityItem(entry.item, includeShellOutput),
      ).length;
      const nextSeq = (forward ? page.endCursor : page.startCursor)?.seq;
      if (nextSeq !== undefined) scannedSeq = nextSeq;
      const hasMore = forward ? page.hasNewer : page.hasOlder;
      if (
        matchingCount >= targetCount ||
        !hasMore ||
        nextSeq === undefined ||
        (forward && beforeSeq !== undefined && nextSeq >= beforeSeq) ||
        (forward ? nextSeq <= cursorSeq : nextSeq >= cursorSeq)
      ) {
        break;
      }
      cursorSeq = nextSeq;
    }
    entries = [...seen.values()];
  }

  const summary = summarizeAgentActivityRange(
    entries.map(({ seqStart, seqEnd, timestamp, item }) => ({
      seq: seqEnd,
      seqStart,
      seqEnd,
      timestamp,
      item,
    })),
    {
      ...options,
      limit: targetCount,
      ...(totalRows !== undefined ? { totalRows } : {}),
      hasOlderHint,
      hasNewerHint,
    },
  );
  if (scannedSeq !== undefined) {
    if (forward && summary.lastSeq === null && summary.hasNewer) summary.lastSeq = scannedSeq;
    if (!forward && summary.firstSeq === null && summary.hasOlder) summary.firstSeq = scannedSeq;
  }
  return summary;
}
