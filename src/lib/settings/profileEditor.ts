import {
  formatHarnessLabel,
  pickDefaultModel,
  resolveModelReasoningOption,
  resolveParentHarness,
  type HarnessCatalogEntry,
  type ModelOption,
} from "../harnesses/models";
import type { ProfileInput } from "../daemon/daemon";
import type { Profile } from "../harnesses/profiles";

interface EditorSnapshot {
  name: string;
  provider: string;
  model: string;
  thinkingOptionId: string;
  permissionId: string;
  options: Record<string, unknown>;
  notes: string;
  systemPrompt: string;
}

export interface EditorDraft extends EditorSnapshot {
  original: Profile | null;
  initial: EditorSnapshot;
}

const FALLBACK_HARNESS = "antigravity";

export function profileHarnesses(
  catalog: readonly HarnessCatalogEntry[],
  harnessId: string | null,
): readonly HarnessCatalogEntry[] {
  if (!harnessId || catalog.some((entry) => entry.provider === harnessId)) return catalog;
  return [
    ...catalog,
    { provider: harnessId, label: formatHarnessLabel(harnessId), models: [], modes: [] },
  ];
}

export function draftModel(
  draft: Pick<EditorDraft, "model">,
  harness: HarnessCatalogEntry | null,
): ModelOption | null {
  if (!harness) return null;
  if (draft.model) return harness.models.find((m) => m.id === draft.model) ?? null;
  return pickDefaultModel(harness.models);
}

export function profileOptionsTarget(
  draft: EditorDraft,
  harness: HarnessCatalogEntry | null,
): string | null {
  const model = draft.model || pickDefaultModel(harness?.models ?? [])?.id || "";
  return model ? `${draft.provider}/${model}` : null;
}

export function withSelected<T extends { id: string }>(
  list: readonly T[],
  id: string,
  missing: (id: string) => T,
): readonly T[] {
  return id && !list.some((item) => item.id === id) ? [...list, missing(id)] : list;
}

function harnessDefaults(entry: HarnessCatalogEntry | null) {
  const model = entry ? pickDefaultModel(entry.models) : null;
  return {
    model: model?.id ?? "",
    thinkingOptionId: resolveModelReasoningOption(model, null) ?? "",
    permissionId: entry?.defaultModeId ?? entry?.modes[0]?.id ?? "",
  };
}

export function blankProfileDraft(catalog: readonly HarnessCatalogEntry[]): EditorDraft {
  const first = catalog.at(0) ?? null;
  const initial: EditorSnapshot = {
    name: "",
    provider: first?.provider ?? FALLBACK_HARNESS,
    ...harnessDefaults(first),
    options: {},
    notes: "",
    systemPrompt: "",
  };
  return { ...initial, options: {}, original: null, initial };
}

export function profileDraft(profile: Profile): EditorDraft {
  const initial: EditorSnapshot = {
    name: profile.name,
    provider: profile.provider,
    model: profile.model ?? "",
    thinkingOptionId: profile.thinkingOptionId ?? "",
    permissionId: profile.modeId ?? "",
    options: profile.options ? { ...profile.options } : {},
    notes: profile.notes ?? "",
    systemPrompt: profile.systemPrompt ?? "",
  };
  return {
    ...initial,
    options: profile.options ? { ...profile.options } : {},
    original: profile,
    initial,
  };
}

export function optionsKey(options: Record<string, unknown> | null): string {
  const entries = Object.entries(options ?? {})
    .filter(([, v]) => v !== undefined && v !== null)
    .slice()
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

export function isDraftDirty(draft: EditorDraft | null): boolean {
  if (!draft) return false;
  const init = draft.initial;
  return (
    draft.name !== init.name ||
    draft.provider !== init.provider ||
    draft.model !== init.model ||
    draft.thinkingOptionId !== init.thinkingOptionId ||
    draft.permissionId !== init.permissionId ||
    draft.notes !== init.notes ||
    draft.systemPrompt !== init.systemPrompt ||
    optionsKey(draft.options) !== optionsKey(init.options)
  );
}

export function selectDraftHarness(
  draft: EditorDraft,
  harnessId: string,
  entry: HarnessCatalogEntry | null,
): EditorDraft {
  if (draft.provider === harnessId) return draft;
  const prevParent = resolveParentHarness(draft.provider) ?? draft.provider.trim().toLowerCase();
  const nextParent = resolveParentHarness(harnessId) ?? harnessId.trim().toLowerCase();
  if (prevParent && prevParent === nextParent) {
    const keptModel =
      !draft.model || !entry || entry.models.some((m) => m.id === draft.model)
        ? draft.model
        : (pickDefaultModel(entry.models)?.id ?? "");
    const resolvedModel = keptModel
      ? (entry?.models.find((m) => m.id === keptModel) ?? null)
      : pickDefaultModel(entry?.models ?? []);
    const keptReasoning = !draft.thinkingOptionId
      ? ""
      : !entry
        ? draft.thinkingOptionId
        : (resolveModelReasoningOption(resolvedModel, draft.thinkingOptionId) ?? "");
    const keptPermissions =
      !draft.permissionId || !entry || entry.modes.some((m) => m.id === draft.permissionId)
        ? draft.permissionId
        : (entry.defaultModeId ?? entry.modes.at(0)?.id ?? "");
    return {
      ...draft,
      provider: harnessId,
      model: keptModel,
      thinkingOptionId: keptReasoning,
      permissionId: keptPermissions,
      options: keptModel === draft.model ? { ...draft.options } : {},
    };
  }
  return { ...draft, provider: harnessId, ...harnessDefaults(entry), options: {} };
}

export function selectDraftModel(
  draft: EditorDraft,
  modelId: string,
  harness: HarnessCatalogEntry | null,
): EditorDraft {
  if (draft.model === modelId) return draft;
  const next = modelId
    ? (harness?.models.find((m) => m.id === modelId) ?? null)
    : pickDefaultModel(harness?.models ?? []);
  const reasoningId = draft.thinkingOptionId
    ? (resolveModelReasoningOption(next, draft.thinkingOptionId) ?? "")
    : "";
  return { ...draft, model: modelId, thinkingOptionId: reasoningId };
}

export function setDraftOption(draft: EditorDraft, key: string, value: unknown): EditorDraft {
  const options = { ...draft.options };
  if (value === "" || value === undefined) delete options[key];
  else options[key] = value;
  return { ...draft, options };
}

export function dropDraftOptions(draft: EditorDraft, keys: readonly string[]): EditorDraft {
  const present = keys.filter((key) => key in draft.options);
  if (present.length === 0) return draft;
  const options = { ...draft.options };
  for (const key of present) delete options[key];
  return { ...draft, options };
}

export function profileUpsertInput(draft: EditorDraft): ProfileInput | null {
  const name = draft.name.trim();
  if (!name) return null;
  const options = Object.entries(draft.options).filter(([, v]) => v !== undefined && v !== null);
  const trimmed = (value: string) => value.trim() || undefined;
  const model = trimmed(draft.model);
  const modeId = trimmed(draft.permissionId);
  const thinkingOptionId = trimmed(draft.thinkingOptionId);
  const notes = trimmed(draft.notes);
  const systemPrompt = trimmed(draft.systemPrompt);
  return {
    ...(draft.original ? { id: draft.original.id } : {}),
    name,
    provider: draft.provider,
    ...(model !== undefined ? { model } : {}),
    ...(modeId !== undefined ? { modeId } : {}),
    ...(thinkingOptionId !== undefined ? { thinkingOptionId } : {}),
    ...(options.length > 0 ? { options: Object.fromEntries(options) } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
  };
}

export function savedProfileId(
  draft: EditorDraft,
  input: ProfileInput,
  saved: readonly Profile[],
): string | null {
  return (
    draft.original?.id ??
    saved.find((p) => p.name === input.name && p.provider === input.provider)?.id ??
    null
  );
}
