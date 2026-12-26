import {
  instructionsEntry,
  resolveLayers,
  type AppliedOpen,
  type InstructionsFile,
  type InstructionsScope,
} from "@ren/protocol/ren/instructions";
import { familyLabel, modelFamily } from "@ren/protocol/ren/model-family";
import { groupCatalogByParent } from "../harnesses/harnessAccounts";
import {
  formatHarnessLabel,
  resolveModelBrand,
  resolveParentHarness,
  type HarnessCatalogEntry,
  type ModelBrand,
} from "../harnesses/models";
import { i18n, t } from "../i18n/runtime";

interface InstructionsTarget {
  scope: InstructionsScope | "thread";
  key: string;
}

export interface InstructionsRow extends InstructionsTarget {
  scope: InstructionsScope;
  label: string;
  text: string;
  harnesses: string[];
}

interface InstructionsLayerInfo {
  scope: InstructionsScope;
  key: string;
  label: string;
}

type LayerState = "live" | "after-reload";

export const parentHarnessOf = (harnessId: string) =>
  resolveParentHarness(harnessId) ?? harnessId.trim().toLowerCase();

const harnessGroups = (catalog: readonly HarnessCatalogEntry[]) =>
  groupCatalogByParent(catalog).map((group) => ({
    provider: group.parentHarnessId,
    label: group.label,
    models: group.accounts.flatMap((account) => account.entry.models),
  }));

export function previewInstructions(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  return line ?? null;
}

export function instructionsRowBrand(
  row: Pick<InstructionsRow, "scope" | "key" | "harnesses">,
): ModelBrand {
  return resolveModelBrand(row.key, row.scope === "model" ? row.harnesses[0] : null);
}

export function harnessRows(file: InstructionsFile, catalog: readonly HarnessCatalogEntry[]) {
  const groups = harnessGroups(catalog);
  const known = new Set(groups.map((group) => group.provider));
  const active: InstructionsRow[] = groups.map((group) => ({
    scope: "harness",
    key: group.provider,
    label: group.label,
    text: Object.hasOwn(file.harnesses, group.provider)
      ? (file.harnesses[group.provider]?.text ?? "")
      : "",
    harnesses: [group.provider],
  }));
  const missing: InstructionsRow[] = Object.entries(file.harnesses)
    .filter(([key, entry]) => !known.has(key) && entry.text.trim())
    .map(([key, entry]): InstructionsRow => ({
      scope: "harness",
      key,
      label: formatHarnessLabel(key),
      text: entry.text,
      harnesses: [],
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { active, missing };
}

function harnessesRunning(
  groups: ReturnType<typeof harnessGroups>,
  matches: (modelId: string) => boolean,
): string[] {
  return groups
    .filter((group) => group.models.some((model) => matches(model.id)))
    .map((group) => group.provider);
}

function catalogModelLabel(groups: ReturnType<typeof harnessGroups>, modelId: string): string {
  for (const group of groups) {
    const model = group.models.find((entry) => entry.id === modelId);
    if (model?.label) return model.label;
  }
  return modelId;
}

export function modelRows(
  file: InstructionsFile,
  catalog: readonly HarnessCatalogEntry[],
): InstructionsRow[] {
  const groups = harnessGroups(catalog);
  const families = Object.entries(file.families).map(([key, entry]): InstructionsRow => ({
    scope: "family",
    key,
    label: familyLabel(key),
    text: entry.text,
    harnesses: harnessesRunning(groups, (id) => modelFamily(id)?.key === key),
  }));
  const models = Object.entries(file.models)
    .filter(([key]) => !modelFamily(key))
    .map(([key, entry]): InstructionsRow => ({
      scope: "model",
      key,
      label: catalogModelLabel(groups, key),
      text: entry.text,
      harnesses: harnessesRunning(groups, (id) => id === key),
    }));
  return [...families, ...models].sort((a, b) => a.label.localeCompare(b.label));
}

export function addableModels(
  file: InstructionsFile,
  catalog: readonly HarnessCatalogEntry[],
): InstructionsRow[] {
  const groups = harnessGroups(catalog);
  const rows = new Map<string, InstructionsRow>();
  for (const group of groups) {
    for (const model of group.models) {
      const family = modelFamily(model.id);
      const scope: InstructionsScope = family ? "family" : "model";
      const key = family?.key ?? model.id;
      if (instructionsEntry(file, scope, key)) continue;
      const id = `${scope}:${key}`;
      const row = rows.get(id) ?? {
        scope,
        key,
        label: family?.label ?? (model.label || model.id),
        text: "",
        harnesses: [],
      };
      if (!row.harnesses.includes(group.provider)) row.harnesses.push(group.provider);
      rows.set(id, row);
    }
  }
  const all = [...rows.values()];
  return [
    ...all.filter((row) => row.scope === "family").sort((a, b) => a.label.localeCompare(b.label)),
    ...all.filter((row) => row.scope === "model").sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

export function instructionsLayers(
  file: InstructionsFile | null,
  harnessId: string | null | undefined,
  model: string | null | undefined,
  catalog: readonly HarnessCatalogEntry[] = [],
): InstructionsLayerInfo[] {
  if (!file || !harnessId) return [];
  const parent = parentHarnessOf(harnessId);
  return resolveLayers(file, parent, model ?? null, modelFamily).map((layer) => ({
    scope: layer.scope,
    key: layer.key,
    label:
      layer.scope === "harness"
        ? formatHarnessLabel(layer.key)
        : layer.scope === "family"
          ? familyLabel(layer.key)
          : catalogModelLabel(harnessGroups(catalog), layer.key),
  }));
}

export function instructionsChipLabel(layers: readonly InstructionsLayerInfo[]): string | null {
  return layers.length > 0
    ? t("settings.instructions.chipLabel", {
        layers: i18n().format.list(
          layers.map((layer) => layer.label),
          { type: "unit", style: "short" },
        ),
      })
    : null;
}

export function draftInstructionsChip(
  file: InstructionsFile | null,
  harnessId: string | null | undefined,
  modelId: string | null | undefined,
  catalog: readonly HarnessCatalogEntry[],
): { label: string; target: InstructionsLayerInfo } | null {
  if (!harnessId) return null;
  const model =
    modelId ??
    catalog.find((entry) => entry.provider === harnessId)?.models.find((entry) => entry.isDefault)
      ?.id;
  const layers = instructionsLayers(file, harnessId, model ?? null, catalog);
  const label = instructionsChipLabel(layers);
  const target = layers.at(0);
  return label && target ? { label, target } : null;
}

export function harnessInstructionsSummary(
  file: InstructionsFile | null,
  catalog: readonly HarnessCatalogEntry[],
  harnessId: string,
): { names: string[]; count: number } {
  const parent = parentHarnessOf(harnessId);
  const group = harnessGroups(catalog).find((entry) => entry.provider === parent);
  const names = [group?.label ?? formatHarnessLabel(parent)];
  let count = file?.harnesses[parent]?.text.trim() ? 1 : 0;
  const seen = new Set<string>();
  for (const model of group?.models ?? []) {
    const family = modelFamily(model.id);
    const scope: InstructionsScope = family ? "family" : "model";
    const key = family?.key ?? model.id;
    if (seen.has(`${scope}:${key}`)) continue;
    seen.add(`${scope}:${key}`);
    const entry = file ? instructionsEntry(file, scope, key) : null;
    if (!family && !entry) continue;
    names.push(family?.label ?? (model.label || model.id));
    if (entry?.text.trim()) count++;
  }
  return { names, count };
}

export function instructionsLayerStates(
  file: InstructionsFile | null,
  current: { provider: string; model: string | null },
  applied: AppliedOpen | null,
  catalog: readonly HarnessCatalogEntry[] = [],
): Array<InstructionsLayerInfo & { state: LayerState }> {
  const layers = instructionsLayers(file, current.provider, current.model, catalog);
  return layers.map((layer) => {
    const entry = file ? instructionsEntry(file, layer.scope, layer.key) : null;
    const live =
      !!applied &&
      !!entry &&
      entry.updatedAt <= applied.at &&
      parentHarnessOf(applied.provider) === parentHarnessOf(current.provider);
    return { ...layer, state: live ? "live" : "after-reload" };
  });
}
