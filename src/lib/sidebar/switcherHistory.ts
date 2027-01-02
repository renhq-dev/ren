import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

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
