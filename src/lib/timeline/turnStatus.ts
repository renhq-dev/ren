import { sameValue } from "../sameValue";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isInsideSurrogatePair } from "@ren/protocol/ren/records";
import { readText } from "./toolMeta";
import {
  formatStepsSecondaryHeader,
  formatStepsSecondaryTooltip,
  formatStepsSummaryLabel,
  summarizeFinishedSteps,
  type FinishedStepsSummary,
} from "./stepsSummary";
import { isThreadMessageItem, type TimelineItem } from "./timeline";
import { stepStartMs } from "./toolCalls";
import { describeTool } from "./toolDescription";
import { ensureEllipsis } from "../timeFormat";
import { timelineStep, readToolImage, type ToolImage, type TurnBoundary } from "./turns";
import type { RunningTurnCommand } from "./waitingActivity";

interface WorkingStatusOptions {
  threadStatus?: string | null | undefined;
  boundary?: TurnBoundary | undefined;
}

function truncateStatusText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  let end = Math.max(1, maxLen - 1);
  if (isInsideSurrogatePair(clean, end)) end -= 1;
  return clean.slice(0, end).trimEnd();
}

function rawReasoningHeading(text: string | undefined): string | null {
  if (!text) return null;
  const boldMatches = Array.from(text.matchAll(/\*\*([^*\n]{3,64})\*\*/g));
  const lastBold = boldMatches.at(-1)?.[1]?.replace(/\s+/g, " ").trim();
  if (lastBold && !/^working$/i.test(lastBold)) {
    return truncateStatusText(lastBold, 44);
  }
  const headingMatches = Array.from(text.matchAll(/^#{1,4}\s+([^\n]{3,64})$/gm));
  const lastHeading = headingMatches.at(-1)?.[1]?.replace(/\s+/g, " ").trim();
  if (lastHeading && !/^working$/i.test(lastHeading)) {
    return truncateStatusText(lastHeading, 44);
  }
  return null;
}

function cleanStatusText(text: string): string {
  return text.trim().replace(/[.:…]+$/, "");
}

function parseTimestampMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function isBeforeTurnBoundary(item: TimelineItem, boundary?: TurnBoundary): boolean {
  if (!boundary) return false;
  const { floor, startedAtMs } = boundary;
  if (floor && item.epoch && item.epoch === floor.epoch) {
    const seq = item.seqEnd ?? item.seqStart;
    if (typeof seq === "number" && seq <= floor.seq) return true;
  }
  if (
    startedAtMs != null &&
    (item.type !== "user_message" ||
      item.epoch !== undefined ||
      item.seqStart !== undefined ||
      item.seqEnd !== undefined)
  ) {
    const ts = item.type === "tool_call" ? stepStartMs(item) : parseTimestampMs(item.timestamp);
    if (ts !== null && ts < startedAtMs) return true;
  }
  return false;
}

function currentTurnItems(items: readonly TimelineItem[], boundary?: TurnBoundary): TimelineItem[] {
  let start = items.length;
  let afterUser: number | undefined;
  while (start > 0) {
    const item = items[start - 1];
    if (!item || isBeforeTurnBoundary(item, boundary) || isThreadMessageItem(item)) break;
    if (item.type === "user_message") afterUser ??= start;
    if (item.type === "tool_call" && item.status === "running") afterUser = undefined;
    start--;
  }
  return items.slice(afterUser ?? start);
}

export function currentTurnTodos(items: readonly TimelineItem[], boundary?: TurnBoundary) {
  const tasks = currentTurnItems(items, boundary).findLast(
    (item) => item.type === "todo",
  )?.todoItems;
  return tasks?.length ? tasks : null;
}

function hasLoadingCompaction(turnItems: readonly TimelineItem[]): boolean {
  const last = turnItems.findLast(
    (item) =>
      item.type === "compaction" ||
      item.type === "tool_call" ||
      item.type === "reasoning" ||
      item.type === "assistant_message" ||
      item.type === "error",
  );
  return last?.type === "compaction" && last.status === "loading";
}

export function hasLoadingCompactionInTurn(
  items: readonly TimelineItem[],
  boundary?: TurnBoundary,
): boolean {
  return hasLoadingCompaction(currentTurnItems(items, boundary));
}

export function runningTurnCommands(
  items: readonly TimelineItem[],
  boundary?: TurnBoundary,
): RunningTurnCommand[] {
  const out: RunningTurnCommand[] = [];
  for (const item of currentTurnItems(items, boundary)) {
    if (item.type !== "tool_call" || item.threadMessage || item.status !== "running") continue;
    const desc = describeTool(item);
    if (desc.action !== "command") continue;
    const { detail } = item;
    const command = "command" in detail ? detail.command : "label" in detail ? detail.label : "";
    const raw = readText(command) || desc.target;
    out.push({
      key: item.key,
      command: desc.target || raw || "command",
      rawCommand: raw || "command",
      startedAtMs: stepStartMs(item),
    });
  }
  return out;
}

export function trailingAssistantProse(items: readonly TimelineItem[], boundary?: TurnBoundary) {
  const turnItems = currentTurnItems(items, boundary);
  if (hasLoadingCompaction(turnItems)) return null;
  const tail = turnItems.at(-1);
  if (tail?.type !== "assistant_message" || !tail.text.trim()) {
    return null;
  }
  const image = readToolImage(tail);
  const folded =
    image !== null &&
    items.some((it) => it.type === "tool_call" && it.callId === image.callId && timelineStep(it));
  return folded ? null : tail;
}

export function streamingAssistantProse(
  items: readonly TimelineItem[],
  streamingKey: string | null,
  boundary?: TurnBoundary,
) {
  const tail = trailingAssistantProse(items, boundary);
  return tail?.key === streamingKey ? tail : null;
}

export type WorkingStatus =
  | { kind: "starting" | "thinking" | "working" | "compacting" | "creating_worktree" }
  | { kind: "reasoning" | "todo" | "custom"; label: string };

export function formatWorkingStatus(
  status: WorkingStatus,
  translator: Translator = i18n(),
): string {
  switch (status.kind) {
    case "starting":
      return translator.t("format.status.starting");
    case "thinking":
      return translator.t("format.status.thinking");
    case "working":
      return translator.t("format.status.working");
    case "compacting":
      return translator.t("format.status.compacting");
    case "creating_worktree":
      return translator.t("format.status.creatingWorktree");
    case "reasoning":
    case "todo":
    case "custom":
      return status.label;
    default:
      return status satisfies never;
  }
}

export function deriveWorkingStatus(
  items: readonly TimelineItem[],
  options: WorkingStatusOptions = {},
): WorkingStatus {
  const turnItems = currentTurnItems(items, options.boundary);

  if (hasLoadingCompaction(turnItems)) {
    return { kind: "compacting" };
  }

  if (turnItems.some((it) => it.type === "tool_call" && it.status === "running")) {
    return { kind: "working" };
  }

  const tail = turnItems.at(-1);
  if (tail?.type === "reasoning") {
    const heading = rawReasoningHeading(tail.text);
    if (!heading) return { kind: "thinking" };
    const cleaned = cleanStatusText(heading);
    return cleaned ? { kind: "reasoning", label: ensureEllipsis(cleaned) } : { kind: "working" };
  }

  const todo = turnItems.findLast((item) => item.type === "todo")?.activeTodo;
  if (todo) {
    const cleaned = cleanStatusText(truncateStatusText(todo, 42));
    return cleaned ? { kind: "todo", label: ensureEllipsis(cleaned) } : { kind: "working" };
  }

  if (turnItems.every((it) => it.type === "user_message")) {
    return { kind: "starting" };
  }

  return { kind: "thinking" };
}

export type StepsGroupHeader =
  | { kind: "summary"; summary: FinishedStepsSummary; runningCount: number }
  | { kind: "running_only"; runningCount: number }
  | { kind: "tool_calls"; toolCount: number; runningCount: number }
  | { kind: "tools_and_thoughts"; toolCount: number; thoughtCount: number; runningCount: 0 }
  | { kind: "thoughts"; thoughtCount: number; runningCount: 0 };

export interface FormattedStepsDiff {
  added: number;
  removed: number;
  secondaryText: string | null;
  secondaryTooltip: string | null;
}

interface FormattedStepsGroupHeader {
  label: string;
  runningCount: number;
  diff?: FormattedStepsDiff;
  omittedText?: string;
}

export function formatStepsGroupHeader(
  header: StepsGroupHeader,
  translator: Translator = i18n(),
): FormattedStepsGroupHeader {
  switch (header.kind) {
    case "summary": {
      const { summary, runningCount } = header;
      const formatted: FormattedStepsGroupHeader = {
        label: formatStepsSummaryLabel(summary, translator),
        runningCount,
      };
      if (summary.omittedCount) {
        formatted.omittedText = translator.t("format.steps.omittedHeader", {
          count: summary.omittedCount,
        });
      }
      if (summary.diff) {
        formatted.diff = {
          added: summary.diff.added,
          removed: summary.diff.removed,
          secondaryText: summary.secondary
            ? formatStepsSecondaryHeader(summary.secondary, translator)
            : null,
          secondaryTooltip: summary.secondary
            ? formatStepsSecondaryTooltip(summary.secondary, translator)
            : null,
        };
      }
      return formatted;
    }
    case "running_only":
      return { label: "", runningCount: header.runningCount };
    case "tool_calls":
      return {
        label: translator.t("format.steps.toolCalls", { count: header.toolCount }),
        runningCount: header.runningCount,
      };
    case "tools_and_thoughts":
      return {
        label: translator.t("format.steps.toolsAndThoughts", {
          tools: translator.t("format.steps.tools", { count: header.toolCount }),
          thoughts: translator.t("format.steps.thoughtsCount", { count: header.thoughtCount }),
        }),
        runningCount: 0,
      };
    case "thoughts":
      return {
        label: translator.t("format.steps.thoughts", { count: header.thoughtCount }),
        runningCount: 0,
      };
    default:
      return header satisfies never;
  }
}

export const sameStepsGroupHeader: (a: StepsGroupHeader, b: StepsGroupHeader) => boolean =
  sameValue;

const EMPTY_IMAGES_BY_CALL: ReadonlyMap<string, ToolImage[]> = new Map();

export function stepImagesByCall(
  items: readonly TimelineItem[] | undefined,
): ReadonlyMap<string, ToolImage[]> {
  if (!items?.length) return EMPTY_IMAGES_BY_CALL;
  const byCall = new Map<string, ToolImage[]>();
  for (const item of items) {
    const image = readToolImage(item);
    if (!image) continue;
    const images = byCall.get(image.callId);
    if (images) images.push(image);
    else byCall.set(image.callId, [image]);
  }
  return byCall;
}

export function isStepsGroupOpen(itemCount: number, open: boolean): boolean {
  return itemCount > 0 && open;
}

export function computeStepRevealDelta(metrics: {
  btnTop: number;
  rowBottom: number;
  listHeight: number;
}): number {
  const { btnTop, rowBottom, listHeight } = metrics;
  if (listHeight <= 0) return 0;
  if (btnTop < 0) return btnTop;
  if (rowBottom <= listHeight) return 0;
  return Math.min(rowBottom - listHeight, btnTop);
}

export function stepsGroupSummary(
  items: readonly TimelineItem[],
  hideDiff = false,
): StepsGroupHeader {
  const runningCount = items.filter(
    (it) => it.type === "tool_call" && it.status === "running",
  ).length;
  const summary = summarizeFinishedSteps(items, hideDiff);
  if (summary) return { kind: "summary", summary, runningCount };
  if (runningCount > 0) {
    const doneToolCount = items.filter(
      (it) => it.type === "tool_call" && it.status !== "running",
    ).length;
    return doneToolCount > 0
      ? { kind: "tool_calls", toolCount: doneToolCount, runningCount }
      : { kind: "running_only", runningCount };
  }
  const toolCount = items.filter((it) => it.type === "tool_call").length;
  const thoughtCount = items.filter((it) => it.type === "reasoning").length;
  if (toolCount > 0 && thoughtCount > 0) {
    return { kind: "tools_and_thoughts", toolCount, thoughtCount, runningCount: 0 };
  }
  if (toolCount > 0) {
    return { kind: "tool_calls", toolCount, runningCount: 0 };
  }
  return { kind: "thoughts", thoughtCount, runningCount: 0 };
}
