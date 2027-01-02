import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import {
  formatHarnessLabel,
  resolveParentHarness,
  type HarnessCatalogEntry,
  type ModelOption,
} from "./models";
import { buildParentHarnessByAccountId } from "./accountRegistry";
import {
  getAccountHarnessSpec,
  groupCatalogByParent,
  type AlternateAccount,
  type GroupedHarnessParent,
} from "./harnessAccounts";

export const MODEL_SEARCH_THRESHOLD = 10;

export function canOpenModelPicker(
  profileCount: number,
  catalog: readonly HarnessCatalogEntry[],
  entry: HarnessCatalogEntry | null,
  pending: boolean,
): boolean {
  return Boolean(profileCount || catalog.length || entry?.models.length || pending);
}

export function modelPickerCatalog(
  entries: readonly HarnessCatalogEntry[],
  accounts?: readonly AlternateAccount[],
  parents: ReadonlyMap<string, string> | undefined = accounts
    ? buildParentHarnessByAccountId(accounts)
    : undefined,
) {
  const groups = groupCatalogByParent(entries, parents, accounts);
  const byId = new Map(entries.map((entry) => [entry.harnessId, entry]));
  const parentFor = (id: string | null, shown: readonly GroupedHarnessParent[] = groups) => {
    if (!id) return null;
    const clean = id.trim().toLowerCase();
    const group = shown.findLast((group) =>
      group.accounts.some((account) => account.harnessId.trim().toLowerCase() === clean),
    );
    if (group) return group.parentHarnessId;
    const candidate =
      byId.get(id)?.parentHarnessId?.trim().toLowerCase() ?? resolveParentHarness(clean, parents);
    return candidate && getAccountHarnessSpec(candidate) ? candidate : clean || null;
  };
  const showTabs = (parent: string | null) =>
    groups.length > 1 ||
    Boolean(groups.length === 1 && parent && groups[0]?.parentHarnessId !== parent);
  return { entries, groups, byId, parents, parentFor, showTabs };
}

const normalize = (text: string) => text.toLocaleLowerCase().normalize("NFKD");

interface IndexedModelOption {
  labelRaw: string;
  idRaw: string;
  descRaw: string | null | undefined;
  haystack: string;
}

const indexedModelCache = new WeakMap<ModelOption, IndexedModelOption>();

function getIndexedModel(model: ModelOption): IndexedModelOption {
  const cached = indexedModelCache.get(model);
  if (
    cached &&
    cached.labelRaw === model.label &&
    cached.idRaw === model.id &&
    cached.descRaw === model.description
  ) {
    return cached;
  }
  const indexed: IndexedModelOption = {
    labelRaw: model.label,
    idRaw: model.id,
    descRaw: model.description,
    haystack: normalize(`${model.label} ${model.id} ${model.description ?? ""}`),
  };
  indexedModelCache.set(model, indexed);
  return indexed;
}

export function filterModelOptions(models: readonly ModelOption[], query: string): ModelOption[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...models];
  return models.filter((model) => {
    const { haystack } = getIndexedModel(model);
    return terms.every((term) => haystack.includes(term));
  });
}

export function matchesSpecialOption(
  label: string,
  detail: string | undefined,
  query: string,
): boolean {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = normalize([label, detail ?? ""].join(" "));
  return terms.every((term) => haystack.includes(term));
}

export interface SavedModelRef {
  harnessId: string;
  model?: string | null;
}

export function mergeSavedModelsIntoCatalog(
  catalog: readonly HarnessCatalogEntry[],
  saved: ReadonlyArray<SavedModelRef | null | undefined>,
  disabledHarnessIds?: ReadonlySet<string>,
  translator: Translator = i18n(),
): HarnessCatalogEntry[] {
  const entries: HarnessCatalogEntry[] = catalog.map((entry) => ({
    ...entry,
    models: [...entry.models],
  }));
  const byHarnessId = new Map(entries.map((entry) => [entry.harnessId, entry]));

  for (const pick of saved) {
    if (!pick?.harnessId) continue;
    const cleanHarnessId = pick.harnessId.trim().toLowerCase();
    const modelId = pick.model ?? "";
    const existing = byHarnessId.get(pick.harnessId);
    if (existing) {
      if (!existing.models.some((model) => model.id === modelId)) {
        existing.models.push({
          id: modelId,
          label: modelId || translator.t("locations.harnesses.model.default"),
          reasoningOptions: [],
        });
      }
      continue;
    }
    if (disabledHarnessIds?.has(cleanHarnessId)) continue;
    const created: HarnessCatalogEntry = {
      harnessId: pick.harnessId,
      label: formatHarnessLabel(pick.harnessId, undefined, undefined, translator),
      models: [
        {
          id: modelId,
          label: modelId || translator.t("locations.harnesses.model.default"),
          reasoningOptions: [],
        },
      ],
      permissions: [],
    };
    entries.push(created);
    byHarnessId.set(pick.harnessId, created);
  }

  return entries;
}

export function includeCurrentModel(
  entry: HarnessCatalogEntry | null,
  harnessId: string,
  modelId: string,
): HarnessCatalogEntry {
  const cleanId = modelId.trim();
  if (!entry) {
    return {
      harnessId,
      label: formatHarnessLabel(harnessId),
      models: cleanId ? [{ id: cleanId, label: cleanId, reasoningOptions: [] }] : [],
      permissions: [],
    };
  }
  if (!cleanId || entry.models.some((model) => model.id === cleanId)) return entry;
  return {
    ...entry,
    models: [...entry.models, { id: cleanId, label: cleanId, reasoningOptions: [] }],
  };
}
