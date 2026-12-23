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

export function moveActiveOption<T extends { key: string }>(
  options: readonly T[],
  current: T | undefined,
  delta: 1 | -1,
  isLive: (option: T) => boolean,
): T | undefined {
  const index = moveListIndex(
    options.map(isLive),
    current ? options.indexOf(current) : -1,
    delta > 0 ? "next" : "previous",
    true,
  );
  return index < 0 ? undefined : options[index];
}

export function describeHistoryOption(
  option: {
    action: string;
    title: string;
    accountTag?: string | null;
    details: readonly (string | null)[];
    unavailableReason: string | null;
  },
  time: string,
): { label: string; description: string } {
  const tag = option.accountTag?.trim() || null;
  const parts = [tag, ...option.details, time, option.unavailableReason].filter(
    (part): part is string => Boolean(part),
  );
  return { label: `${option.action} ${option.title}`, description: parts.join(", ") };
}
