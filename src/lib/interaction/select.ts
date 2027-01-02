import { moveListIndex } from "./listNav";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
  keywords?: string;
}

export interface SelectGroup {
  id: string;
  label: string;
}

interface SelectSection<O extends SelectOption> {
  group: SelectGroup | null;
  items: { option: O; index: number }[];
}

export type SelectMove = "next" | "previous" | "first" | "last" | "pageDown" | "pageUp";

const PAGE_STEP = 10;

const normalize = (text: string) => text.toLocaleLowerCase().normalize("NFKD");

interface IndexedSelectOption {
  labelRaw: string;
  valueRaw: string;
  keywordsRaw: string | undefined;
  base: string;
}

interface IndexedSelectGroup {
  labelRaw: string;
  label: string;
}

const indexedOptionCache = new WeakMap<SelectOption, IndexedSelectOption>();
const indexedGroupCache = new WeakMap<SelectGroup, IndexedSelectGroup>();

function getIndexedOption(option: SelectOption): IndexedSelectOption {
  const cached = indexedOptionCache.get(option);
  if (
    cached &&
    cached.labelRaw === option.label &&
    cached.valueRaw === option.value &&
    cached.keywordsRaw === option.keywords
  ) {
    return cached;
  }
  const indexed: IndexedSelectOption = {
    labelRaw: option.label,
    valueRaw: option.value,
    keywordsRaw: option.keywords,
    base: normalize([option.label, option.value, option.keywords].join(" ")),
  };
  indexedOptionCache.set(option, indexed);
  return indexed;
}

function getIndexedGroupLabel(group: SelectGroup): string {
  const cached = indexedGroupCache.get(group);
  if (cached && cached.labelRaw === group.label) return cached.label;
  const label = normalize(group.label);
  indexedGroupCache.set(group, { labelRaw: group.label, label });
  return label;
}

export function filterSelectOptions<O extends SelectOption>(
  options: readonly O[],
  query: string,
  groups: readonly SelectGroup[] = [],
): readonly O[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return options;
  const groupLabels =
    groups.length > 0
      ? new Map(groups.map((group) => [group.id, getIndexedGroupLabel(group)]))
      : null;
  return options.filter((option) => {
    const { base } = getIndexedOption(option);
    const groupLabel = option.group && groupLabels ? groupLabels.get(option.group) : undefined;
    return terms.every((term) => base.includes(term) || Boolean(groupLabel?.includes(term)));
  });
}

export function orderSelectOptions<O extends SelectOption>(
  options: readonly O[],
  groups: readonly SelectGroup[] = [],
): readonly O[] {
  if (groups.length === 0) return options;
  const rank = new Map(groups.map((group, index) => [group.id, index]));
  return options
    .map((option, index) => ({ option, index }))
    .sort(
      (a, b) =>
        (rank.get(a.option.group ?? "") ?? -1) - (rank.get(b.option.group ?? "") ?? -1) ||
        a.index - b.index,
    )
    .map((entry) => entry.option);
}

export function selectSections<O extends SelectOption>(
  options: readonly O[],
  groups: readonly SelectGroup[] = [],
): SelectSection<O>[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const sections: SelectSection<O>[] = [];
  options.forEach((option, index) => {
    const group = (option.group && byId.get(option.group)) || null;
    const last = sections.at(-1);
    if (last?.group === group) last.items.push({ option, index });
    else sections.push({ group, items: [{ option, index }] });
  });
  return sections;
}

export function selectSectionKey(section: SelectSection<SelectOption>): string {
  return section.group?.id ?? "";
}

export function moveSelectActive(
  options: readonly SelectOption[],
  from: number,
  move: SelectMove,
): number {
  const enabled = options.map((option) => !option.disabled);
  if (move !== "pageDown" && move !== "pageUp") return moveListIndex(enabled, from, move, false);
  if (from < 0) return moveListIndex(enabled, from, move === "pageUp" ? "previous" : "next", false);
  const target = move === "pageDown" ? from + PAGE_STEP : from - PAGE_STEP;
  const clamped = Math.max(0, Math.min(target, enabled.length - 1));
  if (enabled[clamped]) return clamped;
  return moveListIndex(enabled, clamped, move === "pageDown" ? "next" : "previous", false);
}

function selectIndexOf(options: readonly SelectOption[], value: string): number {
  return options.findIndex((option) => option.value === value);
}

export function initialSelectActive(options: readonly SelectOption[], value: string): number {
  const index = selectIndexOf(options, value);
  if (index >= 0 && !options[index]?.disabled) return index;
  return moveSelectActive(options, -1, "first");
}

export function selectPrintableKey(
  state: {
    open: boolean;
    searchable: boolean;
    fromSearch: boolean;
    query: string;
    typing: boolean;
  },
  key: string,
): "search" | "typeahead" | "choose" | null {
  if (!state.open) return key === " " ? null : state.searchable ? "search" : "typeahead";
  if (state.fromSearch) return null;
  if (key === " " && (state.searchable ? state.query === "" : !state.typing)) return "choose";
  return state.searchable ? "search" : "typeahead";
}
