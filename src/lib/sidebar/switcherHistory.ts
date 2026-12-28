import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { moveListIndex } from "../interaction/listNav";

export type HistoryTab = "archived" | "sessions";

export interface HistoryView {
  tab: HistoryTab | null;
  query: string;
}

interface HistoryStep {
  invalidate: boolean;
  search: "now" | "later";
}

export function stepHistoryView(applied: HistoryView, next: HistoryView): HistoryStep | null {
  if (next.tab === null) return null;
  const queryChanged = next.query.trim() !== applied.query.trim();
  const tabChanged = next.tab !== applied.tab;
  if (!tabChanged && !queryChanged) return null;
  return { invalidate: queryChanged, search: tabChanged ? "now" : "later" };
}

export function pickActiveOption<T extends { key: string }>(
  options: readonly T[],
  activeKey: string | null,
  isLive: (option: T) => boolean,
): T | undefined {
  const live = options.filter(isLive);
  return live.find((option) => option.key === activeKey) ?? live[0];
}

const PAGE_STEP = 8;

export function switcherKeyAction(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "shiftKey" | "ctrlKey" | "altKey">,
): number | "activate" | "peek" | null {
  if (event.shiftKey || event.metaKey) return null;
  const key = event.key;
  if (event.ctrlKey) {
    if (event.altKey) return null;
    if (key.toLowerCase() === "n") return 1;
    if (key.toLowerCase() === "p") return -1;
    return null;
  }
  if (key === "Enter") return event.altKey ? "peek" : "activate";
  if (event.altKey) return null;
  if (key === "ArrowDown") return 1;
  if (key === "ArrowUp") return -1;
  if (key === "PageDown") return PAGE_STEP;
  if (key === "PageUp") return -PAGE_STEP;
  return null;
}

export function moveActiveOption<T extends { key: string }>(
  options: readonly T[],
  current: T | undefined,
  delta: number,
  isLive: (option: T) => boolean = () => true,
): T | undefined {
  if (Math.abs(delta) === 1) {
    const index = moveListIndex(
      options.map(isLive),
      current ? options.indexOf(current) : -1,
      delta > 0 ? "next" : "previous",
      true,
    );
    return index < 0 ? undefined : options[index];
  }
  const live = options.filter(isLive);
  if (live.length === 0) return undefined;
  const currentIdx = current ? live.indexOf(current) : -1;
  const base = currentIdx === -1 ? (delta > 0 ? 0 : live.length - 1) : currentIdx + delta;
  return live[Math.max(0, Math.min(live.length - 1, base))];
}

export function describeHistoryOption(
  option: {
    action: string;
    title: string;
    accountTag?: string | null;
    hostLabel?: string | null | undefined;
    details: readonly (string | null)[];
    unavailableReason: string | null;
    error?: string | null;
  },
  time: string,
  translator: Translator = i18n(),
): { label: string; description: string } {
  const tag = option.accountTag?.trim() || null;
  const parts = [
    option.hostLabel,
    tag,
    ...option.details,
    time,
    option.unavailableReason,
    option.error,
  ].filter((part): part is string => Boolean(part));
  return {
    label: translator.t("switcher.history.optionLabel", {
      action: option.action,
      title: option.title,
    }),
    description: parts.join(translator.t("switcher.history.descriptionSeparator")),
  };
}
