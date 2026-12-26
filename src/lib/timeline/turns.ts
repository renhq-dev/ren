import { localDateFormat } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { parseMessageSegments } from "./segments";
import {
  API_KEY_SWITCH_TYPE,
  FORK_ORIGIN_TYPE,
  isThreadMessageItem,
  type TimelineItem,
} from "./timeline";

export function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function ensureEllipsis(label: string, translator: Translator = i18n()): string {
  const trimmed = label.trim().replace(/[.:…]+$/, "");
  return trimmed
    ? translator.t("format.status.ellipsis", { label: trimmed })
    : translator.t("format.status.working");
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
    (item.type === API_KEY_SWITCH_TYPE && Boolean(item.text)) ||
    (item.type === FORK_ORIGIN_TYPE && Boolean(item.forkOrigin))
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

export function reconcileTimelineBlocks<T extends readonly TimelineBlock[]>(
  prev: T,
  next: TimelineBlock[],
): T | TimelineBlock[] {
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

  return changed ? out : prev;
}

export function formatRelativeTime(
  iso: string | undefined,
  nowMs = Date.now(),
  translator: Translator = i18n(),
): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return translator.t("format.relative.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return translator.format.relativeTime(-diffMin, "minute", {
      style: "narrow",
      numeric: "always",
    });
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return translator.format.relativeTime(-diffHr, "hour", {
      style: "narrow",
      numeric: "always",
    });
  }
  const date = localDateFormat({ month: "short", day: "numeric" }, translator).format(ts);
  const time = localDateFormat({ hour: "2-digit", minute: "2-digit" }, translator).format(ts);
  return translator.t("format.dateTime.short", { date, time });
}

export function formatFullTimestamp(
  iso: string | undefined,
  translator: Translator = i18n(),
): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return undefined;
  return localDateFormat({ dateStyle: "medium", timeStyle: "short" }, translator).format(ts);
}

type DurationUnit = "second" | "minute" | "hour" | "day";

function formatDurationUnit(value: number, unit: DurationUnit, translator: Translator): string {
  return translator.format.number(value, { style: "unit", unit, unitDisplay: "narrow" });
}

function joinDurationUnits(
  majorValue: number,
  majorUnit: Exclude<DurationUnit, "second">,
  minorValue: number,
  minorUnit: Exclude<DurationUnit, "day">,
  translator: Translator,
): string {
  const major = formatDurationUnit(majorValue, majorUnit, translator);
  if (minorValue <= 0) return major;
  return translator.format.list([major, formatDurationUnit(minorValue, minorUnit, translator)], {
    style: "narrow",
    type: "unit",
  });
}

function formatSeconds(totalSec: number, translator: Translator): string {
  if (totalSec < 60) return formatDurationUnit(totalSec, "second", translator);
  const min = Math.floor(totalSec / 60);
  if (min < 60) return joinDurationUnits(min, "minute", totalSec % 60, "second", translator);
  const hours = Math.floor(min / 60);
  if (hours < 24) return joinDurationUnits(hours, "hour", min % 60, "minute", translator);
  return joinDurationUnits(Math.floor(hours / 24), "day", hours % 24, "hour", translator);
}

export function formatDuration(ms: number | undefined, translator: Translator = i18n()): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1000) return "";
  return formatSeconds(Math.round(ms / 1000), translator);
}

export function formatElapsedSeconds(ms: number, translator: Translator = i18n()): string {
  if (!Number.isFinite(ms) || ms < 0) return formatDurationUnit(0, "second", translator);
  return formatSeconds(Math.floor(ms / 1000), translator);
}
