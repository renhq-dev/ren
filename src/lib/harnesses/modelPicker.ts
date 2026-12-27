import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatHarnessLabel, type HarnessCatalogEntry, type ModelOption } from "./models";

export const MODEL_SEARCH_THRESHOLD = 10;

const normalize = (text: string) => text.toLocaleLowerCase().normalize("NFKD");

export function filterModelOptions(models: readonly ModelOption[], query: string): ModelOption[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...models];
  return models.filter((model) => {
    const haystack = normalize([model.label, model.id, model.description ?? ""].join(" "));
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
  provider: string;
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
  const byHarnessId = new Map(entries.map((entry) => [entry.provider, entry]));

  for (const pick of saved) {
    if (!pick?.provider) continue;
    const cleanHarnessId = pick.provider.trim().toLowerCase();
    const modelId = pick.model ?? "";
    const existing = byHarnessId.get(pick.provider);
    if (existing) {
      if (!existing.models.some((model) => model.id === modelId)) {
        existing.models.push({
          id: modelId,
          label: modelId || translator.t("locations.harnesses.model.default"),
          thinkingOptions: [],
        });
      }
      continue;
    }
    if (disabledHarnessIds?.has(cleanHarnessId)) continue;
    const created: HarnessCatalogEntry = {
      provider: pick.provider,
      label: formatHarnessLabel(pick.provider, undefined, undefined, translator),
      models: [
        {
          id: modelId,
          label: modelId || translator.t("locations.harnesses.model.default"),
          thinkingOptions: [],
        },
      ],
      modes: [],
    };
    entries.push(created);
    byHarnessId.set(pick.provider, created);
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
      provider: harnessId,
      label: formatHarnessLabel(harnessId),
      models: cleanId ? [{ id: cleanId, label: cleanId, thinkingOptions: [] }] : [],
      modes: [],
    };
  }
  if (!cleanId || entry.models.some((model) => model.id === cleanId)) return entry;
  return {
    ...entry,
    models: [...entry.models, { id: cleanId, label: cleanId, thinkingOptions: [] }],
  };
}
