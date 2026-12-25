import { readText } from "./daemonTools";
import { summarizeFinishedSteps, type StepsDiffSummary } from "./stepsSummary";
import { isThreadMessageItem, isToolRunning, type TimelineItem } from "./timeline";
import { stepStartMs } from "./toolCalls";
import { describeTool } from "./toolDescription";
import {
  ensureEllipsis,
  isStepItem,
  readToolImage,
  truncateText,
  type TurnBoundary,
} from "./turns";
import type { RunningTurnCommand } from "./waitingActivity";

interface WorkingStatusOptions {
  threadStatus?: string | null | undefined;
  boundary?: TurnBoundary | undefined;
}

function rawReasoningHeading(text: string | undefined): string | null {
  if (!text) return null;
  const boldMatches = Array.from(text.matchAll(/\*\*([^*\n]{3,64})\*\*/g));
  const lastBold = boldMatches.at(-1)?.[1]?.replace(/\s+/g, " ").trim();
  if (lastBold && !/^working$/i.test(lastBold)) {
    return truncateText(lastBold, 44);
  }
  const headingMatches = Array.from(text.matchAll(/^#{1,4}\s+([^\n]{3,64})$/gm));
  const lastHeading = headingMatches.at(-1)?.[1]?.replace(/\s+/g, " ").trim();
  if (lastHeading && !/^working$/i.test(lastHeading)) {
    return truncateText(lastHeading, 44);
  }
  return null;
}

export function extractReasoningHeading(text: string | undefined): string | null {
  const heading = rawReasoningHeading(text);
  return heading ? ensureEllipsis(heading) : null;
}

const COMPACTING_STATUS_LABEL = "Compacting context…";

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

export function deriveWorkingStatus(
  items: readonly TimelineItem[],
  options: WorkingStatusOptions = {},
): string {
  const turnItems = currentTurnItems(items, options.boundary);

  if (hasLoadingCompaction(turnItems)) {
    return COMPACTING_STATUS_LABEL;
  }

  if (lastRunningTool(turnItems)) {
    return "Working…";
  }

  const tail = turnItems.at(-1);
  if (tail?.type === "reasoning") {
    return extractReasoningHeading(tail.text) ?? "Thinking…";
  }

  const todo = turnItems.findLast((item) => item.type === "todo")?.activeTodo;
  if (todo) return ensureEllipsis(truncateText(todo, 42));

  if (turnItems.every((it) => it.type === "user_message")) {
    return "Starting…";
  }

  return "Thinking…";
}

export interface StepsGroupHeader {
  label: string;
  runningCount: number;
  diff?: StepsDiffSummary;
}

export function sameStepsGroupHeader(a: StepsGroupHeader, b: StepsGroupHeader): boolean {
  return (
    a.label === b.label &&
    a.runningCount === b.runningCount &&
    a.diff?.added === b.diff?.added &&
    a.diff?.removed === b.diff?.removed &&
    a.diff?.suffix === b.diff?.suffix
  );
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
  if (summary) return { ...summary, runningCount };
  if (runningCount > 0) {
    const doneToolCount = items.filter(
      (it) => it.type === "tool_call" && !isToolRunning(it.status),
    ).length;
    return {
      label:
        doneToolCount > 0
          ? `${doneToolCount} ${doneToolCount === 1 ? "tool call" : "tool calls"}`
          : "",
      runningCount,
    };
  }
  const toolCount = items.filter((it) => it.type === "tool_call").length;
  const thoughtCount = items.filter((it) => it.type === "reasoning").length;
  if (toolCount > 0 && thoughtCount > 0) {
    return {
      label: `${toolCount} ${toolCount === 1 ? "tool" : "tools"}, ${thoughtCount} ${thoughtCount === 1 ? "thought" : "thoughts"}`,
      runningCount: 0,
    };
  }
  if (toolCount > 0) {
    return {
      label: `${toolCount} ${toolCount === 1 ? "tool call" : "tool calls"}`,
      runningCount: 0,
    };
  }
  return {
    label: thoughtCount === 1 ? "Thought" : `${thoughtCount} thoughts`,
    runningCount: 0,
  };
}

const GENERIC_WORKING_LABELS = new Set(["Starting…", "Thinking…"]);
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

function holdDurationFor(shown: string, next: string, minHoldMs: number): number {
  if (GENERIC_WORKING_LABELS.has(shown)) return 0;
  if (GENERIC_WORKING_LABELS.has(next)) return ACTION_TO_GENERIC_HOLD_MS;
  return minHoldMs;
}

export function createStatusHold(
  onChange: (status: string | null) => void,
  minHoldMs = ACTION_SWITCH_HOLD_MS,
): DwellHold<string> {
  return createDwellHold({
    onChange,
    holdMs: (shown, next) => holdDurationFor(shown, next, minHoldMs),
  });
}
