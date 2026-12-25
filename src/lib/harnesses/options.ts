import { hasOptions } from "../daemon/profileRecords";
import { readRecord } from "../records";

export type OptionValues = Record<string, unknown>;

interface OptionBase {
  key: string;
  label: string;
  description?: string | undefined;
  tooltip?: string | undefined;
  icon?: string | undefined;
}

export interface ToggleOption extends OptionBase {
  type: "toggle";
  defaultValue?: boolean | undefined;
}

interface OptionChoice {
  value: string;
  label: string;
  description?: string | undefined;
}

export interface SelectOption extends OptionBase {
  type: "select";
  defaultValue?: string | undefined;
  choices: OptionChoice[];
}

export type HarnessOption = ToggleOption | SelectOption;

type OptionSource = OptionValues | null | undefined;

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseChoice(raw: unknown): OptionChoice | null {
  const choice = readRecord(raw);
  const value = choice?.value;
  if (!choice || typeof value !== "string") return null;
  const label = readString(choice.label) ?? readString(value);
  if (!label) return null;
  return {
    value,
    label,
    description: readString(choice.description),
  };
}

function parseOption(raw: unknown): HarnessOption | null {
  const option = readRecord(raw);
  const key = readString(option?.key);
  if (!option || !key) return null;
  const base: OptionBase = {
    key,
    label: readString(option.label) ?? key,
    description: readString(option.description),
    tooltip: readString(option.tooltip),
    icon: readString(option.icon),
  };
  if (option.type === "toggle") {
    const { defaultValue } = option;
    return {
      ...base,
      type: "toggle",
      defaultValue: typeof defaultValue === "boolean" ? defaultValue : undefined,
    };
  }
  if (option.type !== "select" || !Array.isArray(option.choices)) return null;
  const choices = option.choices.map(parseChoice).filter((c) => c !== null);
  if (choices.length === 0) return null;
  const { defaultValue } = option;
  return {
    ...base,
    type: "select",
    defaultValue: typeof defaultValue === "string" ? defaultValue : undefined,
    choices,
  };
}

export function parseHarnessOptions(raw: unknown): HarnessOption[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, HarnessOption>();
  for (const item of raw) {
    const option = parseOption(item);
    if (option && !byKey.has(option.key)) byKey.set(option.key, option);
  }
  return [...byKey.values()];
}

function optionDefault(option: HarnessOption): boolean | string | null {
  if (option.type === "toggle") return option.defaultValue ?? false;
  return option.defaultValue ?? option.choices.at(0)?.value ?? null;
}

function acceptsValue(option: HarnessOption, value: unknown): value is boolean | string {
  return option.type === "toggle"
    ? typeof value === "boolean"
    : option.choices.some((choice) => choice.value === value);
}

export function resolveOptionValue(
  option: HarnessOption,
  values: OptionSource,
  defaults?: OptionSource,
): boolean | string | null {
  for (const source of [values, defaults]) {
    const value = source?.[option.key];
    if (acceptsValue(option, value)) return value;
  }
  return optionDefault(option);
}

export function isOptionNonDefault(
  option: HarnessOption,
  values: OptionSource,
  defaults?: OptionSource,
): boolean {
  return resolveOptionValue(option, values, defaults) !== optionDefault(option);
}

const MAX_TOOLBAR_OPTIONS = 3;

export function toolbarOptions(options: readonly HarnessOption[]): readonly HarnessOption[] | null {
  return options.length > 0 && options.length <= MAX_TOOLBAR_OPTIONS ? options : null;
}

const TOOLBAR_OPTION_MAX_WIDTHS = [574, 614, 639];

type OptionsToolbarMode = "toolbar" | "overflow" | null;

export function optionsToolbarMode(
  count: number,
  width: number | null,
  reserved = 0,
): OptionsToolbarMode {
  if (count <= 0) return null;
  if (count > MAX_TOOLBAR_OPTIONS) return "overflow";
  if (width === null) return "toolbar";
  const threshold = TOOLBAR_OPTION_MAX_WIDTHS[count - 1];
  return threshold !== undefined && width - reserved <= threshold ? "overflow" : "toolbar";
}

export function closesOptionsMenu(
  menu: string | null,
  from: OptionsToolbarMode,
  to: OptionsToolbarMode,
): boolean {
  if (from === to || !menu) return false;
  return menu === "options" || menu.startsWith("option:");
}

export function activeChoiceLabel(
  option: SelectOption,
  values: OptionSource,
  defaults?: OptionSource,
): string | null {
  if (!isOptionNonDefault(option, values, defaults)) return null;
  const value = resolveOptionValue(option, values, defaults);
  return option.choices.find((choice) => choice.value === value)?.label ?? null;
}

export function countActiveOptions(
  options: readonly HarnessOption[],
  values: OptionSource,
  defaults?: OptionSource,
): number {
  return options.filter((option) => isOptionNonDefault(option, values, defaults)).length;
}

export function mergeOptionValues(base: OptionSource, patch: OptionSource): OptionValues | null {
  const kept = Object.entries({ ...base, ...patch }).filter(
    ([, value]) => value !== null && value !== undefined,
  );
  return kept.length > 0 ? Object.fromEntries(kept) : null;
}

export function reconcileOptionValues(
  values: OptionSource,
  options: readonly HarnessOption[],
): OptionValues | null {
  const kept = options
    .filter((option) => acceptsValue(option, values?.[option.key]))
    .map(({ key }): [string, unknown] => [key, values?.[key]]);
  return kept.length > 0 ? Object.fromEntries(kept) : null;
}

export function verifiedOptions(selection: {
  providerOptions?: OptionValues | null;
  carriesOptions?: boolean;
}): OptionValues | null {
  return selection.carriesOptions ? null : (selection.providerOptions ?? null);
}

export function optionsAreLive(
  live: OptionSource,
  wanted: OptionSource,
  options: readonly HarnessOption[],
): boolean {
  return Object.entries(wanted ?? {}).every(([key, value]) => {
    if (hasOptions(live, { [key]: value })) return true;
    const option = options.find((c) => c.key === key);
    return Boolean(
      option && acceptsValue(option, value) && resolveOptionValue(option, live) === value,
    );
  });
}
