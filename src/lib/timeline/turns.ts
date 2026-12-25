import { localDateFormat } from "../dateFormat";
import type { RenAgent } from "@ren/client";
import { threadDisplayName } from "../daemon/threads";
import {
  buildParentHarnessByAccountId,
  resolveAccountTag,
  type RegisteredAlternateAccount,
} from "../harnesses/accountRegistry";
import {
  formatBaseHarnessLabel,
  formatHarnessLabel,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { parseMessageSegments } from "./segments";
import { summarizeFinishedSteps, type StepsDiffSummary } from "./stepsSummary";
import { describeTool } from "./toolDescription";
import { readText } from "./daemonTools";
import { stepStartMs } from "./toolCalls";
import type { RunningTurnCommand } from "./waitingActivity";
import {
  API_KEY_SWITCH_TYPE,
  isThreadMessageItem,
  isToolRunning,
  isUuid,
  type ThreadMessage,
  type ThreadMessageEvent,
  type HarnessSwitch,
  type TimelineItem,
} from "./timeline";

export { isToolRunning };

export function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function ensureEllipsis(label: string): string {
  const trimmed = label.trim().replace(/[.:…]+$/, "");
  return trimmed ? `${trimmed}…` : "Working…";
}

export type TimelineBlock =
  | { kind: "steps"; key: string; items: TimelineItem[]; toolImages?: TimelineItem[] }
  | {
      kind: "item";
      key: string;
      item: TimelineItem;
      isTurnEnd: boolean;
      isTurnStart: boolean;
      turnDurationMs?: number;
    };

export function resolveBlockHarnessIds(
  blocks: readonly TimelineBlock[],
  currentHarnessId: string | null | undefined,
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  let firstFrom: string | null = null;
  for (const block of blocks) {
    if (
      block.kind === "item" &&
      block.item.type === "provider_switch" &&
      block.item.harnessSwitch
    ) {
      firstFrom = block.item.harnessSwitch.fromHarness;
      break;
    }
  }
  let active = firstFrom ?? (currentHarnessId?.trim() || null);
  for (const block of blocks) {
    if (block.kind !== "item") continue;
    if (block.item.type === "provider_switch" && block.item.harnessSwitch) {
      active = block.item.harnessSwitch.toHarness;
      continue;
    }
    if (active) result.set(block.item.key, active);
  }
  return result;
}

export interface TimelineTurnFloor {
  epoch: string;
  seq: number;
}

export interface TurnBoundary {
  floor?: TimelineTurnFloor | null;
  startedAtMs?: number | null;
}

interface WorkingStatusOptions {
  threadStatus?: string | null | undefined;
  boundary?: TurnBoundary | undefined;
}

export interface ToolImage {
  key: string;
  callId: string;
  src: string;
  alt: string;
}

const TOOL_IMAGE_MESSAGE_ID = /^tool-image:(.+):\d+$/;

export function readToolImage(item: TimelineItem): ToolImage | null {
  if (item.type !== "assistant_message") return null;
  const callId = TOOL_IMAGE_MESSAGE_ID.exec(item.messageId ?? "")?.[1];
  if (!callId) return null;
  const segments = parseMessageSegments(item.text ?? "");
  const image = segments[0];
  if (segments.length !== 1 || image?.kind !== "image") return null;
  return { key: item.key, callId, src: image.src, alt: image.alt };
}

export function isStepItem(item: TimelineItem): boolean {
  return item.type === "reasoning" || (item.type === "tool_call" && !item.threadMessage);
}

function isTurnTriggerItem(item: TimelineItem): boolean {
  return item.type === "user_message" || isThreadMessageItem(item);
}

function isMessageItem(item: TimelineItem): boolean {
  return isTurnTriggerItem(item) || item.type === "assistant_message" || item.type === "error";
}

export function isChapterItem(item: TimelineItem): boolean {
  return (
    (item.type === "provider_switch" && Boolean(item.harnessSwitch)) ||
    (item.type === "compaction" && item.status === "completed") ||
    (item.type === API_KEY_SWITCH_TYPE && Boolean(item.text))
  );
}

export function isNoticeItem(item: TimelineItem): boolean {
  return item.type === "notification" && Boolean(item.text?.trim());
}

function isMarkerItem(item: TimelineItem): boolean {
  return isChapterItem(item) || isNoticeItem(item);
}

function isMarkerBlock(block: TimelineBlock | undefined): boolean {
  return block?.kind === "item" && isMarkerItem(block.item);
}

function isOverlappedStepsBlock(block: TimelineBlock | undefined, message: TimelineItem): boolean {
  const { seqStart, seqEnd } = message;
  if (block?.kind !== "steps" || seqStart === undefined || seqEnd === undefined) {
    return false;
  }
  return block.items.every(
    (step) =>
      step.type === "tool_call" &&
      !step.threadMessage &&
      step.seqStart !== undefined &&
      seqStart < step.seqStart &&
      step.seqStart < seqEnd,
  );
}

interface TurnFooterState {
  held: string | null;
  reserved: string | null;
}

type WorkingSlotState = "reserve" | "reserve-double" | "idle";

export function resolveWorkingSlotState(options: {
  showWorking: boolean;
  footerHeld: string | null;
  footerReserved?: string | null;
  hasWaiting?: boolean;
  holdEmptyStatus?: boolean;
}): WorkingSlotState {
  const rendered = options.showWorking ? 1 : 0;
  const footer = options.footerHeld !== null && !options.footerReserved ? 1 : 0;
  const waiting = options.hasWaiting ? 1 : 0;
  const held = options.holdEmptyStatus ? 1 : 0;
  const reserve = Math.max(0, footer + waiting + held - rendered);
  if (reserve >= 2) return "reserve-double";
  if (reserve === 1) return "reserve";
  return "idle";
}

export function createEmptyStatusSlotHold() {
  let scope: string | null | undefined;
  let armedTailKey: string | null = null;
  let heldTailKey: string | null = null;
  return (input: {
    scope: string | null | undefined;
    working: boolean;
    showWorking: boolean;
    footerHeld: string | null;
    hasWaiting: boolean;
    tailKey: string | null;
  }): boolean => {
    if (input.scope !== scope) {
      scope = input.scope;
      armedTailKey = null;
      heldTailKey = null;
    }
    if (input.working) {
      heldTailKey = null;
      armedTailKey =
        input.showWorking && input.footerHeld === null && !input.hasWaiting ? input.tailKey : null;
      return false;
    }
    if (
      armedTailKey !== null &&
      !input.showWorking &&
      input.footerHeld === null &&
      input.tailKey === armedTailKey
    ) {
      heldTailKey = armedTailKey;
    }
    armedTailKey = null;
    if (heldTailKey !== null && (input.showWorking || input.tailKey !== heldTailKey)) {
      heldTailKey = null;
    }
    return heldTailKey !== null;
  };
}

export function stepsKeyAfter(prevKey: string | undefined): string {
  return `steps-after:${prevKey ?? "start"}`;
}

interface TurnFooterTurn {
  working: boolean;
  streamingKey: string | null;
  scope?: string | null;
}

function tailTurnEnd(blocks: readonly TimelineBlock[]): number {
  let index = blocks.length - 1;
  while (index >= 0 && isMarkerBlock(blocks[index])) index--;
  const block = index >= 0 ? blocks[index] : undefined;
  if (block?.kind === "item" && block.item.type === "assistant_message" && block.isTurnEnd) {
    return index;
  }
  if (block?.kind === "steps") {
    let prev = index - 1;
    while (prev >= 0 && isMarkerBlock(blocks[prev])) prev--;
    const candidate = prev >= 0 ? blocks[prev] : undefined;
    if (
      candidate?.kind === "item" &&
      candidate.item.type === "assistant_message" &&
      candidate.isTurnEnd &&
      isOverlappedStepsBlock(block, candidate.item)
    ) {
      return prev;
    }
  }
  return -1;
}

export function createTurnFooterHold() {
  let shownKey: string | null = null;
  let keptKey: string | null = null;
  let scope: string | null | undefined;
  const tail = (blocks: readonly TimelineBlock[], turn: TurnFooterTurn): string | null => {
    const index = tailTurnEnd(blocks);
    const block = index >= 0 ? blocks[index] : undefined;
    if (!block) return null;
    const streaming =
      turn.working &&
      index === blocks.length - 1 &&
      block.kind === "item" &&
      block.item.key === turn.streamingKey;
    if (shownKey === block.key && !streaming) return null;
    if (holdsTurnFooter(blocks, index, { working: turn.working, streaming })) {
      if (index < blocks.length - 1) keptKey = block.key;
      return block.key;
    }
    shownKey = block.key;
    return null;
  };
  return (blocks: readonly TimelineBlock[], turn: TurnFooterTurn): TurnFooterState => {
    if (turn.scope !== scope) {
      scope = turn.scope;
      shownKey = null;
      keptKey = null;
    }
    const held = tail(blocks, turn);
    if (keptKey !== null) {
      const kept = blocks.find((b) => b.key === keptKey);
      if (kept?.kind !== "item" || !kept.isTurnEnd || kept.key !== held) keptKey = null;
    }
    return { held, reserved: keptKey };
  };
}

export function sameTurnFooterState(a: TurnFooterState, b: TurnFooterState): boolean {
  return a.held === b.held && a.reserved === b.reserved;
}

export function holdsTurnFooter(
  blocks: readonly TimelineBlock[],
  index: number,
  turn: { working: boolean; streaming: boolean },
): boolean {
  const block = index >= 0 ? blocks.at(index) : undefined;
  if (block?.kind !== "item" || block.item.type !== "assistant_message" || !block.isTurnEnd)
    return false;
  if (turn.streaming) return true;
  if (!turn.working) return false;
  for (let n = index + 1; n < blocks.length; n++) {
    if (!isMarkerBlock(blocks[n]) && !isOverlappedStepsBlock(blocks[n], block.item)) return false;
  }
  return true;
}

export function resolveModelLabel(
  catalog: readonly HarnessCatalogEntry[],
  harness: string,
  modelId: string | null,
  options?: {
    omitAccount?: boolean | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): string {
  const entry = catalog.find((candidate) => candidate.provider === harness);
  if (modelId) return entry?.models.find((model) => model.id === modelId)?.label ?? modelId;
  if (options?.omitAccount)
    return formatBaseHarnessLabel(harness, undefined, options.parentHarnessByAccountId);
  return entry?.label ?? formatHarnessLabel(harness, undefined, options?.parentHarnessByAccountId);
}

export function resolveSwitchHarnessLabel(
  catalog: readonly HarnessCatalogEntry[],
  harness: string,
  options?: {
    accounts?: readonly RegisteredAlternateAccount[] | undefined;
    disabledBaseHarnesses?: ReadonlySet<string> | readonly string[] | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): string {
  const parentHarnessByAccountId =
    options?.parentHarnessByAccountId ??
    (options?.accounts ? buildParentHarnessByAccountId(options.accounts) : undefined);
  if (resolveAccountTag(harness, options?.accounts, options?.disabledBaseHarnesses)) {
    return formatBaseHarnessLabel(harness, undefined, parentHarnessByAccountId);
  }
  return (
    catalog.find((entry) => entry.provider === harness)?.label ??
    formatHarnessLabel(harness, undefined, parentHarnessByAccountId)
  );
}

export function formatHarnessSwitchAriaLabel(
  fromLabel: string | null,
  fromTag: string | null,
  toLabel: string | null,
  toTag: string | null,
  harnesses?: { from: string; to: string },
): string {
  const side = (label: string | null, tag: string | null, harness: string | undefined) => {
    if (harness === undefined) return tag ? `${label ?? ""} (${tag})` : (label ?? "");
    const named = tag ? `${harness} (${tag})` : harness;
    return label ? `${named}, ${label}` : named;
  };
  return `${side(fromLabel, fromTag, harnesses?.from)} to ${side(toLabel, toTag, harnesses?.to)}`;
}

export function harnessSwitchSummary(change: HarnessSwitch): string | null {
  const { context } = change;
  if (!context) return null;
  const count = context.includedItems;
  if (count === 0) return "Nothing carried over";
  return `${count} ${count === 1 ? "item" : "items"} carried over`;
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

export function groupTimelineBlocks(items: readonly TimelineItem[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let stepBuffer: TimelineItem[] = [];
  let stepImages: TimelineItem[] = [];
  const imagesByCall = new Map<string, TimelineItem[]>();

  const flushSteps = () => {
    if (stepBuffer.length === 0) return;
    blocks.push({
      kind: "steps",
      key: stepsKeyAfter(blocks[blocks.length - 1]?.key),
      items: stepBuffer,
      toolImages: stepImages,
    });
    stepBuffer = [];
    stepImages = [];
  };

  for (const item of items) {
    if (isStepItem(item)) {
      if (item.type === "reasoning" && !item.text?.trim()) continue;
      stepBuffer.push(item);
      if (item.type === "tool_call" && item.callId) imagesByCall.set(item.callId, stepImages);
      continue;
    }
    const image = readToolImage(item);
    const callImages = image ? imagesByCall.get(image.callId) : undefined;
    if (callImages) {
      callImages.push(item);
      continue;
    }
    if (!isMessageItem(item) && !isMarkerItem(item)) continue;
    if (item.type === "assistant_message" && !item.text?.trim()) continue;
    flushSteps();
    const previous = blocks.at(-1);
    blocks.push({
      kind: "item",
      key: item.key,
      item,
      isTurnEnd: false,
      isTurnStart:
        isTurnTriggerItem(item) &&
        previous !== undefined &&
        !(previous.kind === "item" && isChapterItem(previous.item)),
    });
  }
  flushSteps();

  let lastUserTs: number | null = null;
  for (const [i, b] of blocks.entries()) {
    if (b.kind === "item" && isTurnTriggerItem(b.item) && b.item.timestamp) {
      const parsed = Date.parse(b.item.timestamp);
      if (Number.isFinite(parsed)) lastUserTs = parsed;
    }
    if (b.kind === "item" && b.item.type === "assistant_message") {
      let n = i + 1;
      while (isMarkerBlock(blocks[n])) n++;
      if (isOverlappedStepsBlock(blocks[n], b.item)) {
        n++;
        while (isMarkerBlock(blocks[n])) n++;
      }
      const next = blocks.at(n);
      if (!next || (next.kind === "item" && isTurnTriggerItem(next.item))) {
        b.isTurnEnd = true;
        if (lastUserTs !== null && b.item.timestamp) {
          const endTs = Date.parse(b.item.timestamp);
          if (Number.isFinite(endTs) && endTs >= lastUserTs) {
            b.turnDurationMs = endTs - lastUserTs;
          }
        }
      }
    }
  }

  return blocks;
}

function sameItems(a: readonly TimelineItem[], b: readonly TimelineItem[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameBlock(a: TimelineBlock, b: TimelineBlock): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "item" && b.kind === "item") {
    return (
      a.item === b.item &&
      a.isTurnStart === b.isTurnStart &&
      a.isTurnEnd === b.isTurnEnd &&
      a.turnDurationMs === b.turnDurationMs
    );
  }
  if (a.kind === "steps" && b.kind === "steps") {
    return (
      a.key === b.key &&
      sameItems(a.items, b.items) &&
      sameItems(a.toolImages ?? [], b.toolImages ?? [])
    );
  }
  return false;
}

export function reconcileTimelineBlocks(
  prev: readonly TimelineBlock[],
  next: TimelineBlock[],
): TimelineBlock[] {
  if (prev.length === 0) return next;
  const prevByKey = new Map<string, TimelineBlock>();
  const prevByItem = new Map<TimelineItem, TimelineBlock>();
  for (const b of prev) {
    prevByKey.set(b.key, b);
    if (b.kind === "item") prevByItem.set(b.item, b);
  }

  let changed = prev.length !== next.length;
  const out = next.map((b, i) => {
    const candidate =
      (b.kind === "item" ? prevByItem.get(b.item) : undefined) ?? prevByKey.get(b.key);
    if (candidate && sameBlock(candidate, b)) {
      if (prev[i] !== candidate) changed = true;
      return candidate;
    }
    changed = true;
    return b;
  });

  return changed ? out : (prev as TimelineBlock[]);
}

export function formatRelativeTime(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const date = localDateFormat({ month: "short", day: "numeric" }).format(ts);
  const time = localDateFormat({ hour: "2-digit", minute: "2-digit" }).format(ts);
  return `${date}, ${time}`;
}

export function formatFullTimestamp(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return undefined;
  return localDateFormat({ dateStyle: "medium", timeStyle: "short" }).format(ts);
}

function joinUnits(major: string, minor: number, minorUnit: string): string {
  return minor > 0 ? `${major} ${minor}${minorUnit}` : major;
}

function formatSeconds(totalSec: number): string {
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  if (min < 60) return joinUnits(`${min}m`, totalSec % 60, "s");
  const hours = Math.floor(min / 60);
  if (hours < 24) return joinUnits(`${hours}h`, min % 60, "m");
  return joinUnits(`${Math.floor(hours / 24)}d`, hours % 24, "h");
}

export function formatDuration(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1000) return "";
  return formatSeconds(Math.round(ms / 1000));
}

export function formatElapsedSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  return formatSeconds(Math.floor(ms / 1000));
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

export const THREAD_MESSAGE_VERBS: Record<ThreadMessageEvent, string> = {
  message: "sent a message",
  finished: "finished",
  errored: "errored",
  canceled: "was canceled",
  closed: "closed",
  needs_input: "needs input",
};

export function threadMessagePreview(text: string): string {
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|`+|~~)/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (line && !/^(-{3,}|\*{3,}|_{3,})$/.test(line)) return line;
  }
  return "";
}

export function threadSenderName(
  message: Pick<ThreadMessage, "senderTitle">,
  thread?: Pick<RenAgent, "id" | "title">,
  resolvedTitle?: string,
): string {
  const carried = message.senderTitle && !isUuid(message.senderTitle) ? message.senderTitle : null;
  return (
    thread?.title?.trim() ||
    carried ||
    resolvedTitle ||
    (thread ? threadDisplayName(thread) : "Another thread")
  );
}

export const THREAD_MESSAGE_INTERACTIVE_SELECTOR =
  'a, button, summary, input, textarea, select, [role="button"], [role="link"], img[src]';

const THREAD_MESSAGE_DRAG_THRESHOLD_PX = 4;

export interface CardClickPoint {
  x: number;
  y: number;
  pointerType?: string;
}

export interface CardSelectionLike {
  isCollapsed: boolean;
  rangeCount: number;
  getRangeAt(index: number): { intersectsNode(node: Node): boolean };
}

export interface CardClickTarget {
  closest(selector: string): unknown;
}

export interface CardClickEventLike {
  defaultPrevented: boolean;
  detail: number;
  clientX: number;
  clientY: number;
  target: EventTarget | CardClickTarget | null;
}

function closestCardElement(target: EventTarget | CardClickTarget | null): CardClickTarget | null {
  if (!target || typeof target !== "object") return null;
  if ("closest" in target && typeof target.closest === "function") return target;
  if ("parentElement" in target) {
    const parent = (target as { parentElement?: unknown }).parentElement;
    if (
      parent &&
      typeof parent === "object" &&
      "closest" in parent &&
      typeof parent.closest === "function"
    ) {
      return parent as CardClickTarget;
    }
  }
  return null;
}

export function hasCardSelection(
  selection: CardSelectionLike | null,
  cardEl: Node | null | undefined,
): boolean {
  if (!selection || selection.isCollapsed || selection.rangeCount <= 0 || !cardEl) return false;
  try {
    return selection.getRangeAt(0).intersectsNode(cardEl);
  } catch {
    return true;
  }
}

function movedPastThreshold(
  pressStart: CardClickPoint | null,
  event: Pick<CardClickEventLike, "clientX" | "clientY">,
): boolean {
  return (
    pressStart !== null &&
    Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) >
      THREAD_MESSAGE_DRAG_THRESHOLD_PX
  );
}

export function shouldToggleThreadMessageButton(options: {
  event: Pick<CardClickEventLike, "defaultPrevented" | "detail" | "clientX" | "clientY">;
  pressStart: CardClickPoint | null;
  cardEl: Node | null | undefined;
  selection: CardSelectionLike | null;
}): boolean {
  if (options.event.defaultPrevented) return false;
  if (options.event.detail === 0) return true;
  if (movedPastThreshold(options.pressStart, options.event)) return false;
  if (hasCardSelection(options.selection, options.cardEl)) return false;
  return true;
}

export function shouldToggleThreadMessageCard(options: {
  expandable: boolean;
  event: CardClickEventLike;
  pressStart: CardClickPoint | null;
  toggleSelector: string;
  cardEl: Node | null | undefined;
  selection: CardSelectionLike | null;
}): boolean {
  if (!options.expandable || options.event.defaultPrevented) return false;
  const el = closestCardElement(options.event.target);
  if (el?.closest(options.toggleSelector)) return false;
  if (el?.closest(THREAD_MESSAGE_INTERACTIVE_SELECTOR)) return false;
  if (movedPastThreshold(options.pressStart, options.event)) return false;
  if (options.event.detail > 1) return false;
  if (hasCardSelection(options.selection, options.cardEl)) return false;
  return true;
}
