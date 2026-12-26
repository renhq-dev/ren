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
import type { PlainMessageKey } from "../i18n/generated/types.ts";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import {
  isUuid,
  type HarnessSwitch,
  type ThreadMessage,
  type ThreadMessageEvent,
} from "./timeline";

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
  translator: Translator = i18n(),
): string {
  const side = (label: string | null, tag: string | null, harness: string | undefined) => {
    if (harness === undefined) {
      return tag
        ? translator.t("format.harnessSwitch.withTag", { label: label ?? "", tag })
        : (label ?? "");
    }
    const named = tag
      ? translator.t("format.harnessSwitch.withTag", { label: harness, tag })
      : harness;
    return label
      ? translator.t("format.harnessSwitch.withModel", { harness: named, model: label })
      : named;
  };
  return translator.t("format.harnessSwitch.aria", {
    from: side(fromLabel, fromTag, harnesses?.from),
    to: side(toLabel, toTag, harnesses?.to),
  });
}

export function harnessSwitchSummary(
  change: HarnessSwitch,
  translator: Translator = i18n(),
): string | null {
  const { context } = change;
  if (!context) return null;
  const count = context.includedItems;
  if (count === 0) return translator.t("format.harnessSwitch.nothingCarriedOver");
  if (context.truncated) {
    return translator.t("format.harnessSwitch.itemsCarriedOverCondensed", { count });
  }
  return translator.t("format.harnessSwitch.itemsCarriedOver", { count });
}

type ZeroParamMessageKey =
  | "threads.messageVerb.message"
  | "threads.messageVerb.finished"
  | "threads.messageVerb.errored"
  | "threads.messageVerb.canceled"
  | "threads.messageVerb.closed"
  | "threads.messageVerb.needsInput";

const THREAD_MESSAGE_VERB_KEYS: Readonly<Record<ThreadMessageEvent, ZeroParamMessageKey>> = {
  message: "threads.messageVerb.message",
  finished: "threads.messageVerb.finished",
  errored: "threads.messageVerb.errored",
  canceled: "threads.messageVerb.canceled",
  closed: "threads.messageVerb.closed",
  needs_input: "threads.messageVerb.needsInput",
};

export function formatThreadMessageVerb(
  event: ThreadMessageEvent,
  translator: Translator = i18n(),
): string {
  const key: PlainMessageKey & ZeroParamMessageKey = THREAD_MESSAGE_VERB_KEYS[event];
  return translator.t(key);
}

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
  translator: Translator = i18n(),
): string {
  const carried = message.senderTitle && !isUuid(message.senderTitle) ? message.senderTitle : null;
  return (
    thread?.title?.trim() ||
    carried ||
    resolvedTitle ||
    (thread ? threadDisplayName(thread) : translator.t("threads.sender.anotherThread"))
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

function isCardClickTarget(value: unknown): value is CardClickTarget {
  return (
    value !== null &&
    typeof value === "object" &&
    "closest" in value &&
    typeof value.closest === "function"
  );
}

function closestCardElement(target: EventTarget | CardClickTarget | null): CardClickTarget | null {
  if (!target || typeof target !== "object") return null;
  if (isCardClickTarget(target)) return target;
  if ("parentElement" in target && isCardClickTarget(target.parentElement)) {
    return target.parentElement;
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
