import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { readText } from "./toolMeta";
import {
  formatStepsSecondaryHeader,
  formatStepsSecondaryTooltip,
  formatStepsSummaryLabel,
  sameFinishedStepsSummary,
  summarizeFinishedSteps,
  type FinishedStepsSummary,
} from "./stepsSummary";
import { isThreadMessageItem, isToolRunning, type TimelineItem } from "./timeline";
import { stepStartMs } from "./toolCalls";
import { describeTool } from "./toolDescription";
import { ensureEllipsis } from "../timeFormat";
import { isStepItem, readToolImage, type ToolImage, type TurnBoundary } from "./turns";
import type { RunningTurnCommand } from "./waitingActivity";

interface WorkingStatusOptions {
  threadStatus?: string | null | undefined;
  boundary?: TurnBoundary | undefined;
}

function truncateStatusText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  let end = Math.max(1, maxLen - 1);
  if (end < clean.length) {
    const prev = clean.charCodeAt(end - 1);
    const next = clean.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
  }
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

export function extractReasoningHeading(
  text: string | undefined,
  translator: Translator = i18n(),
): string | null {
  const heading = rawReasoningHeading(text);
  return heading ? ensureEllipsis(heading, translator) : null;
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

function hasRunningToolBefore(
  items: readonly TimelineItem[],
  beforeIndex: number,
  boundary?: TurnBoundary,
): boolean {
  for (let j = beforeIndex - 1; j >= 0; j--) {
    const item = items[j];
    if (!item) continue;
    if (isBeforeTurnBoundary(item, boundary)) return false;
    if (isThreadMessageItem(item)) return false;
    if (item.type === "tool_call" && isToolRunning(item.status)) return true;
  }
  return false;
}

function currentTurnItems(items: readonly TimelineItem[], boundary?: TurnBoundary): TimelineItem[] {
  const turnItems: TimelineItem[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item) continue;
    if (isBeforeTurnBoundary(item, boundary)) break;
    if (isThreadMessageItem(item)) break;
    if (item.type === "user_message") {
      if (hasRunningToolBefore(items, i, boundary)) {
        turnItems.push(item);
        continue;
      }
      break;
    }
    turnItems.push(item);
  }
  turnItems.reverse();
  return turnItems;
}

function hasLoadingCompaction(turnItems: readonly TimelineItem[]): boolean {
  for (let i = turnItems.length - 1; i >= 0; i--) {
    const it = turnItems[i];
    if (!it) continue;
    if (it.type === "compaction") return it.status === "loading";
    if (
      it.type === "tool_call" ||
      it.type === "reasoning" ||
      it.type === "assistant_message" ||
      it.type === "error"
    ) {
      return false;
    }
  }
  return false;
}

function lastRunningTool(turnItems: readonly TimelineItem[]): TimelineItem | null {
  for (let i = turnItems.length - 1; i >= 0; i--) {
    const it = turnItems[i];
    if (it?.type === "tool_call" && isToolRunning(it.status)) return it;
  }
  return null;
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
    if (item.type !== "tool_call" || item.threadMessage || !isToolRunning(item.status)) continue;
    const desc = describeTool(item);
    if (desc.action !== "command") continue;
    const raw = readText(item.detail?.command) || readText(item.detail?.label) || desc.target;
    out.push({
      key: item.key,
      command: desc.target || raw || "command",
      rawCommand: raw || desc.target || "command",
      startedAtMs: stepStartMs(item),
    });
  }
  return out;
}

export function trailingAssistantProse(
  items: readonly TimelineItem[],
  boundary?: TurnBoundary,
): TimelineItem | null {
  const turnItems = currentTurnItems(items, boundary);
  if (hasLoadingCompaction(turnItems)) return null;
  const tail = turnItems.at(-1);
  if (tail?.type !== "assistant_message" || !tail.text?.trim()) {
    return null;
  }
  const image = readToolImage(tail);
  const folded =
    image !== null &&
    items.some((it) => it.type === "tool_call" && it.callId === image.callId && isStepItem(it));
  return folded ? null : tail;
}

export function isStreamingAssistantProse(
  items: readonly TimelineItem[],
  streamingKey: string | null,
  boundary?: TurnBoundary,
): boolean {
  const tail = trailingAssistantProse(items, boundary);
  return tail?.key === streamingKey;
}

export type WorkingStatus =
  | { kind: "starting" }
  | { kind: "thinking" }
  | { kind: "working" }
  | { kind: "compacting" }
  | { kind: "creating_worktree" }
  | { kind: "reasoning"; label: string }
  | { kind: "todo"; label: string }
  | { kind: "custom"; label: string };

function isGenericWorkingStatus(status: WorkingStatus): boolean {
  return status.kind === "starting" || status.kind === "thinking";
}

function sameWorkingStatus(a: WorkingStatus, b: WorkingStatus): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "reasoning":
      return b.kind === "reasoning" && a.label === b.label;
    case "todo":
      return b.kind === "todo" && a.label === b.label;
    case "custom":
      return b.kind === "custom" && a.label === b.label;
    case "starting":
    case "thinking":
    case "working":
    case "compacting":
    case "creating_worktree":
      return true;
    default:
      return a satisfies never;
  }
}

export function sameNullableWorkingStatus(
  a: WorkingStatus | null,
  b: WorkingStatus | null,
): boolean {
  return a === b || (a !== null && b !== null && sameWorkingStatus(a, b));
}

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

  if (lastRunningTool(turnItems)) {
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

export interface FormattedStepsGroupHeader {
  label: string;
  runningCount: number;
  diff?: FormattedStepsDiff;
}

export function formatStepsGroupHeader(
  header: StepsGroupHeader,
  translator: Translator = i18n(),
): FormattedStepsGroupHeader {
  switch (header.kind) {
    case "summary": {
      const { summary, runningCount } = header;
      const label = formatStepsSummaryLabel(summary, translator);
      if (!summary.diff) return { label, runningCount };
      return {
        label,
        runningCount,
        diff: {
          added: summary.diff.added,
          removed: summary.diff.removed,
          secondaryText: summary.secondary
            ? formatStepsSecondaryHeader(summary.secondary, translator)
            : null,
          secondaryTooltip: summary.secondary
            ? formatStepsSecondaryTooltip(summary.secondary, translator)
            : null,
        },
      };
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

export function sameStepsGroupHeader(a: StepsGroupHeader, b: StepsGroupHeader): boolean {
  if (a.kind !== b.kind || a.runningCount !== b.runningCount) return false;
  switch (a.kind) {
    case "summary":
      return b.kind === "summary" && sameFinishedStepsSummary(a.summary, b.summary);
    case "running_only":
      return true;
    case "tool_calls":
      return b.kind === "tool_calls" && a.toolCount === b.toolCount;
    case "tools_and_thoughts":
      return (
        b.kind === "tools_and_thoughts" &&
        a.toolCount === b.toolCount &&
        a.thoughtCount === b.thoughtCount
      );
    case "thoughts":
      return b.kind === "thoughts" && a.thoughtCount === b.thoughtCount;
    default:
      return a satisfies never;
  }
}

export function stepImagesByCall(items: readonly TimelineItem[]): ReadonlyMap<string, ToolImage[]> {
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

export function stepsGroupSummary(items: readonly TimelineItem[]): StepsGroupHeader {
  const runningCount = items.filter(
    (it) => it.type === "tool_call" && isToolRunning(it.status),
  ).length;
  const summary = summarizeFinishedSteps(items);
  if (summary) return { kind: "summary", summary, runningCount };
  if (runningCount > 0) {
    const doneToolCount = items.filter(
      (it) => it.type === "tool_call" && !isToolRunning(it.status),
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

export const ACTION_SWITCH_HOLD_MS = 900;
const ACTION_TO_GENERIC_HOLD_MS = 4000;

export interface DwellHoldOptions<T> {
  onChange: (value: T | null) => void;
  holdMs: (shown: T, next: T) => number;
  equals?: (a: T, b: T) => boolean;
}

export interface DwellHold<T> {
  update: (next: T | null) => void;
  flush: () => void;
  reset: () => void;
}

export function createDwellHold<T>(options: DwellHoldOptions<T>): DwellHold<T> {
  const equals = options.equals ?? Object.is;
  let shown: T | null = null;
  let shownAt = 0;
  let pending: T | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerDueAt = 0;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    timerDueAt = 0;
  };

  const commit = (value: T | null) => {
    cancel();
    pending = null;
    shown = value;
    shownAt = value === null ? 0 : Date.now();
    options.onChange(value);
  };

  return {
    update(next) {
      if (next === null) {
        commit(null);
        return;
      }
      if (shown === null) {
        commit(next);
        return;
      }
      if (equals(shown, next)) {
        pending = null;
        cancel();
        return;
      }
      const holdMs = Math.max(0, options.holdMs(shown, next));
      const elapsed = Date.now() - shownAt;
      if (elapsed >= holdMs) {
        commit(next);
        return;
      }
      pending = next;
      const dueAt = shownAt + holdMs;
      if (timer === null || dueAt !== timerDueAt) {
        cancel();
        timerDueAt = dueAt;
        timer = setTimeout(() => {
          timer = null;
          timerDueAt = 0;
          if (pending !== null && (shown === null || !equals(shown, pending))) {
            commit(pending);
          }
        }, holdMs - elapsed);
      }
    },
    flush() {
      if (pending !== null && (shown === null || !equals(shown, pending))) {
        commit(pending);
        return;
      }
      pending = null;
      cancel();
    },
    reset() {
      pending = null;
      commit(null);
    },
  };
}

function holdDurationFor(shown: WorkingStatus, next: WorkingStatus, minHoldMs: number): number {
  if (isGenericWorkingStatus(shown)) return 0;
  if (isGenericWorkingStatus(next)) return ACTION_TO_GENERIC_HOLD_MS;
  return minHoldMs;
}

export function createStatusHold(
  onChange: (status: WorkingStatus | null) => void,
  minHoldMs = ACTION_SWITCH_HOLD_MS,
): DwellHold<WorkingStatus> {
  return createDwellHold({
    onChange,
    equals: sameWorkingStatus,
    holdMs: (shown, next) => holdDurationFor(shown, next, minHoldMs),
  });
}
