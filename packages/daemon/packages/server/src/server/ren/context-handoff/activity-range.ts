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

function inRange(seq: number, after = -Infinity, before = Infinity) {
  return seq > after && seq < before;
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
  const filtered = renderable.filter(({ seq }) => inRange(seq, after, before));
  const limit = positiveLimit(options.limit);
  const selected = forward ? filtered.slice(0, limit || undefined) : filtered.slice(-limit);
  const clipped = selected.length < filtered.length;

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

function emptyRange({ afterSeq, beforeSeq }: SummarizeActivityRangeOptions) {
  return afterSeq !== undefined && beforeSeq !== undefined && beforeSeq <= afterSeq;
}

export async function fetchLocalAgentActivity(
  manager: AgentManager,
  agentId: string,
  options: SummarizeActivityRangeOptions,
): Promise<ActivityRangeSummary> {
  const head = await manager.describeTimeline(agentId);
  const { afterSeq, beforeSeq } = options;
  if (head.size === 0 || emptyRange(options)) {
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

type ActivityRequest = Pick<
  SummarizeActivityRangeOptions,
  "limit" | "afterSeq" | "beforeSeq" | "maxChars"
>;

async function recentActivity(
  client: DaemonClient,
  agentId: string,
  options: ActivityRequest,
  limit: number,
) {
  const rows: ActivityRangeRow[] = [];
  let totalRows: number | undefined;
  let scanned = 0;
  let hasOlderHint = false;
  const pages = iterateAgentTimelinePages((request) => client.fetchAgentTimeline(agentId, request));
  read: for await (const page of pages) {
    totalRows ??= page.totalCount;
    hasOlderHint = page.hasOlder;
    for (const entry of [...page.entries].reverse()) {
      scanned++;
      if (!isRenderableActivityItem(entry.item, false)) continue;
      rows.push({ ...entry, seq: entry.seqEnd });
      if (rows.length === limit) {
        hasOlderHint ||= entry !== page.entries[0];
        break read;
      }
    }
  }
  if (!hasOlderHint) totalRows ??= scanned;
  return summarizeAgentActivityRange(rows, {
    ...options,
    limit,
    hasOlderHint,
    ...(totalRows !== undefined ? { totalRows } : {}),
  });
}

export async function fetchRemoteAgentActivity(
  client: DaemonClient,
  agentId: string,
  options: ActivityRequest,
): Promise<ActivityRangeSummary> {
  const { afterSeq, beforeSeq } = options;
  if (emptyRange(options)) return summarizeAgentActivityRange([], options);
  const limit = normalizeAgentActivityLimit(options.limit);
  const forward = afterSeq !== undefined;
  if (!forward && beforeSeq === undefined) return recentActivity(client, agentId, options, limit);

  const probe = await client.fetchAgentTimeline(agentId, { direction: "tail", limit: 1 });
  if (!hasTimelineRows(probe.window)) return summarizeAgentActivityRange([], options);
  const { minSeq: windowMinSeq, maxSeq: windowMaxSeq } = probe.window;
  if (forward && afterSeq >= windowMaxSeq) {
    return summarizeAgentActivityRange([], { ...options, hasOlderHint: true });
  }
  if (!forward && beforeSeq !== undefined && beforeSeq <= windowMinSeq) {
    return summarizeAgentActivityRange([], { ...options, hasNewerHint: true });
  }

  let hasOlderHint = false;
  let hasNewerHint = false;
  let scannedSeq: number | undefined;
  const pageLimit = Math.min(200, Math.max(limit * 4, 50));
  const maxPages = 10;
  const seen = new Map<number, ActivityRangeRow>();
  const matches = new Set<number>();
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
      const seq = entry.seqStart;
      seen.set(seq, { ...entry, seq: entry.seqEnd });
      if (inRange(seq, afterSeq, beforeSeq) && isRenderableActivityItem(entry.item, true))
        matches.add(seq);
      else matches.delete(seq);
    }
    const nextSeq = (forward ? page.endCursor : page.startCursor)?.seq;
    if (nextSeq !== undefined) scannedSeq = nextSeq;
    const hasMore = forward ? page.hasNewer : page.hasOlder;
    if (
      matches.size >= limit ||
      !hasMore ||
      nextSeq === undefined ||
      (forward && beforeSeq !== undefined && nextSeq >= beforeSeq) ||
      (forward ? nextSeq <= cursorSeq : nextSeq >= cursorSeq)
    ) {
      break;
    }
    cursorSeq = nextSeq;
  }
  const summary = summarizeAgentActivityRange([...seen.values()], {
    ...options,
    limit,
    ...(probe.totalCount !== undefined ? { totalRows: probe.totalCount } : {}),
    hasOlderHint,
    hasNewerHint,
  });
  if (scannedSeq !== undefined) {
    if (forward && summary.lastSeq === null && summary.hasNewer) summary.lastSeq = scannedSeq;
    if (!forward && summary.firstSeq === null && summary.hasOlder) summary.firstSeq = scannedSeq;
  }
  return summary;
}
