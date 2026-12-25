import {
  formatBaseHarnessLabel,
  formatHarnessLabel,
  formatReasoningLabel,
  pickDefaultModel,
  resolveModelReasoningOption,
  shouldShowHarnessPrefix,
  type HarnessCatalogEntry,
} from "./models";
import { isRecord, readRecord } from "../records";

export interface Profile {
  id: string;
  name: string;
  provider: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
  options?: Record<string, unknown>;
  systemPrompt?: string;
  notes?: string;
  icon?: string;
  color?: string;
  extra?: Record<string, unknown>;
}

interface ProfileSelectionState {
  provider: string | null;
  modelId: string | null;
  thinkingOptionId: string | null;
  permissionId: string | null;
  options?: Record<string, unknown> | null;
  systemPrompt?: string | null;
  checkSystemPrompt?: boolean;
  preferredId?: string | null;
}

interface ResolvedProfileApplication {
  provider: string;
  modelId: string | null;
  thinkingOptionId: string | null;
  permissionId: string | null;
  options: Record<string, unknown> | null;
  systemPrompt: string | null;
}

const KNOWN_KEYS = new Set([
  "id",
  "name",
  "provider",
  "model",
  "modeId",
  "thinkingOptionId",
  "options",
  "systemPrompt",
  "notes",
  "icon",
  "color",
]);

function trimOptional(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeRecord(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function shallowValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function normalizeProfile(raw: unknown): Profile | null {
  const rec = readRecord(raw);
  if (!rec) return null;
  const id = trimOptional(rec.id);
  const name = trimOptional(rec.name);
  const harnessId = trimOptional(rec.provider);
  if (!id || !name || !harnessId) return null;

  const extraEntries = Object.entries(rec).filter(
    ([key, val]) => !KNOWN_KEYS.has(key) && val !== undefined,
  );
  const extra = extraEntries.length > 0 ? Object.fromEntries(extraEntries) : undefined;

  return {
    id,
    name,
    provider: harnessId,
    model: trimOptional(rec.model),
    modeId: trimOptional(rec.modeId),
    thinkingOptionId: trimOptional(rec.thinkingOptionId),
    options: normalizeRecord(rec.options),
    systemPrompt: trimOptional(rec.systemPrompt),
    notes: trimOptional(rec.notes),
    icon: trimOptional(rec.icon),
    color: trimOptional(rec.color),
    extra,
  };
}

export function normalizeProfiles(raw: unknown): Profile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Profile[] = [];
  for (const item of raw) {
    const profile = normalizeProfile(item);
    if (!profile || seen.has(profile.id)) continue;
    seen.add(profile.id);
    out.push(profile);
  }
  return out;
}

export function serializeProfile(
  profile: Profile,
  previous?: Profile | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...profile.extra,
    id: profile.id.trim(),
    name: profile.name.trim(),
    provider: profile.provider.trim(),
  };

  if (profile.icon?.trim()) out.icon = profile.icon.trim();
  if (profile.color?.trim()) out.color = profile.color.trim();
  if (profile.model?.trim()) out.model = profile.model.trim();
  if (profile.modeId?.trim()) out.modeId = profile.modeId.trim();
  if (profile.thinkingOptionId?.trim()) out.thinkingOptionId = profile.thinkingOptionId.trim();

  const cleanedOptions = profile.options
    ? Object.entries(profile.options).filter(([, v]) => v !== undefined && v !== null)
    : [];
  if (cleanedOptions.length > 0) {
    out.options = Object.fromEntries(cleanedOptions);
  } else if (previous?.options && Object.keys(previous.options).length > 0) {
    out.options = {};
  }

  if (profile.systemPrompt?.trim()) {
    out.systemPrompt = profile.systemPrompt.trim();
  } else if (previous?.systemPrompt?.trim()) {
    out.systemPrompt = "";
  }

  if (profile.notes?.trim()) out.notes = profile.notes.trim();

  return out;
}

export function generateProfileId(name: string, existingIds: readonly string[]): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "profile";
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function upsertProfile(profiles: readonly Profile[], profile: Profile): Profile[] {
  const idx = profiles.findIndex((p) => p.id === profile.id);
  if (idx === -1) return [...profiles, profile];
  return profiles.map((p, i) => (i === idx ? profile : p));
}

export function mergeEditedProfile(
  remote: Profile,
  edited: Omit<Profile, "id" | "icon" | "color" | "extra">,
  base?: Profile | null,
): Profile {
  const pickRequired = (key: "name" | "provider"): string => {
    const editedVal = edited[key];
    if (!base) return editedVal;
    return editedVal === base[key] ? remote[key] : editedVal;
  };
  const pickOptional = (
    key: "model" | "modeId" | "thinkingOptionId" | "notes" | "systemPrompt",
  ): string | undefined => {
    const editedVal = edited[key];
    if (!base) return editedVal;
    return editedVal === base[key] ? remote[key] : editedVal;
  };

  const editedHarness = pickRequired("provider");
  let mergedOptions: Record<string, unknown> | undefined;
  if (!base || editedHarness !== remote.provider) {
    mergedOptions = edited.options;
  } else {
    const baseOpts = base.options ?? {};
    const editedOpts = edited.options ?? {};
    const remoteOpts = remote.options ?? {};
    const out: Record<string, unknown> = { ...remoteOpts };
    const touchedKeys = new Set([...Object.keys(baseOpts), ...Object.keys(editedOpts)]);
    for (const key of touchedKeys) {
      const inBase = key in baseOpts;
      const inEdited = key in editedOpts;
      const changed =
        inBase !== inEdited ||
        (inBase && inEdited && !shallowValueEqual(baseOpts[key], editedOpts[key]));
      if (!changed) continue;
      if (inEdited) out[key] = editedOpts[key];
      else delete out[key];
    }
    mergedOptions = Object.keys(out).length > 0 ? out : undefined;
  }

  return {
    ...(remote.icon ? { icon: remote.icon } : {}),
    ...(remote.color ? { color: remote.color } : {}),
    ...(remote.extra ? { extra: remote.extra } : {}),
    id: remote.id,
    name: pickRequired("name"),
    provider: editedHarness,
    model: pickOptional("model"),
    modeId: pickOptional("modeId"),
    thinkingOptionId: pickOptional("thinkingOptionId"),
    options: mergedOptions,
    notes: pickOptional("notes"),
    systemPrompt: pickOptional("systemPrompt"),
  };
}

export function deleteProfile(profiles: readonly Profile[], profileId: string): Profile[] {
  return profiles.filter((p) => p.id !== profileId);
}

export function moveProfileToIndex(
  profiles: readonly Profile[],
  profileId: string,
  toIndex: number,
): Profile[] {
  const index = profiles.findIndex((p) => p.id === profileId);
  if (index < 0 || profiles.length < 2) {
    return [...profiles];
  }
  const target = Math.max(0, Math.min(profiles.length - 1, Math.trunc(toIndex)));
  if (target === index) {
    return [...profiles];
  }
  const next = [...profiles];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

export function moveProfileById(
  profiles: readonly Profile[],
  profileId: string,
  delta: -1 | 1,
): Profile[] {
  const index = profiles.findIndex((p) => p.id === profileId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= profiles.length) {
    return [...profiles];
  }
  return moveProfileToIndex(profiles, profileId, target);
}

export function hasOptions(
  current: Record<string, unknown> | null | undefined,
  wanted: Record<string, unknown> | null | undefined,
): boolean {
  return Object.entries(wanted ?? {}).every(
    ([k, v]) => k in (current ?? {}) && shallowValueEqual(current?.[k], v),
  );
}

export function matchProfile(
  profiles: readonly Profile[],
  selection: ProfileSelectionState,
): Profile | null {
  if (!selection.provider) return null;
  let best: Profile | null = null;
  let bestScore = -1;

  for (const profile of profiles) {
    if (profile.provider !== selection.provider) continue;
    if (profile.model && profile.model !== selection.modelId) continue;
    if (profile.thinkingOptionId && profile.thinkingOptionId !== selection.thinkingOptionId)
      continue;
    if (profile.modeId && profile.modeId !== selection.permissionId) continue;
    if (selection.checkSystemPrompt) {
      const profilePrompt = profile.systemPrompt ?? null;
      const selectedPrompt = selection.systemPrompt?.trim() || null;
      if (profilePrompt !== selectedPrompt) continue;
    }

    const profileOptionEntries = profile.options ? Object.entries(profile.options) : [];
    if (selection.options !== undefined) {
      if (!hasOptions(selection.options, profile.options)) continue;
    }

    let score = 0;
    if (profile.model) score += 4;
    if (profile.thinkingOptionId) score += 2;
    if (profile.modeId) score += 2;
    if (profileOptionEntries.length > 0) score += profileOptionEntries.length * 2;
    if (selection.checkSystemPrompt && profile.systemPrompt) score += 1;

    if (profile.id === selection.preferredId) return profile;
    if (score > bestScore) {
      best = profile;
      bestScore = score;
    }
  }

  return best;
}

export function resolveProfileApplication(
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
): ResolvedProfileApplication {
  const entry = catalog.find((c) => c.provider === profile.provider) ?? null;
  const resolvedModel =
    (profile.model ? entry?.models.find((m) => m.id === profile.model) : null) ??
    (profile.model ? null : pickDefaultModel(entry?.models ?? []));
  const modelId = profile.model ?? resolvedModel?.id ?? null;

  const reasoningId = resolvedModel
    ? resolveModelReasoningOption(resolvedModel, profile.thinkingOptionId)
    : (profile.thinkingOptionId ?? null);

  let permissionId: string | null = profile.modeId ?? null;
  if (!permissionId && entry) {
    permissionId = entry.defaultModeId ?? entry.modes.at(0)?.id ?? null;
  }

  const options =
    profile.options && Object.keys(profile.options).length > 0 ? { ...profile.options } : null;

  return {
    provider: profile.provider,
    modelId,
    thinkingOptionId: reasoningId,
    permissionId,
    options,
    systemPrompt: profile.systemPrompt ?? null,
  };
}

export function describeProfileChoices(
  profile: Pick<Profile, "provider" | "model" | "thinkingOptionId" | "modeId">,
  catalog: readonly HarnessCatalogEntry[],
  options?: { omitAccount?: boolean; parentHarnessByAccountId?: ReadonlyMap<string, string> },
): { harness: string; model?: string; reasoning?: string; permissions?: string } {
  const entry = catalog.find((c) => c.provider === profile.provider);
  const model = entry?.models.find((m) => m.id === profile.model);
  const { thinkingOptionId: reasoningId, modeId: permissionId } = profile;
  const rawReasoning =
    model?.thinkingOptions.find((t) => t.id === reasoningId)?.label ?? reasoningId;
  return {
    harness: options?.omitAccount
      ? formatBaseHarnessLabel(profile.provider, undefined, options.parentHarnessByAccountId)
      : (entry?.label ??
        formatHarnessLabel(profile.provider, undefined, options?.parentHarnessByAccountId)),
    model: model?.label ?? profile.model,
    reasoning: rawReasoning ? formatReasoningLabel(rawReasoning) || rawReasoning : undefined,
    permissions: entry?.modes.find((m) => m.id === permissionId)?.label ?? permissionId,
  };
}

export function formatProfileBundleSummary(
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
  options?: { omitAccount?: boolean; parentHarnessByAccountId?: ReadonlyMap<string, string> },
): string {
  const { harness, model, reasoning, permissions } = describeProfileChoices(
    profile,
    catalog,
    options,
  );
  return [model ? `${harness} / ${model}` : harness, reasoning, permissions]
    .filter(Boolean)
    .join(", ");
}

export function formatProfileTarget(
  profile: Pick<Profile, "provider" | "model">,
  catalog: readonly HarnessCatalogEntry[],
  options?: { omitAccount?: boolean; parentHarnessByAccountId?: ReadonlyMap<string, string> },
): string {
  const { provider: harnessId, model } = profile;
  const parentHarnessByAccountId = options?.parentHarnessByAccountId;
  const entry = catalog.find((c) => c.provider === harnessId);
  const modelLabel = entry?.models.find((m) => m.id === model)?.label ?? model;
  if (modelLabel && !shouldShowHarnessPrefix(model, harnessId, parentHarnessByAccountId, catalog))
    return modelLabel;
  const harness = options?.omitAccount
    ? formatBaseHarnessLabel(harnessId, undefined, parentHarnessByAccountId)
    : (entry?.label ?? formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId));
  return modelLabel ? `${harness} / ${modelLabel}` : harness;
}

export function formatProfileDetail(
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
): string {
  const { reasoning, permissions } = describeProfileChoices(profile, catalog);
  return [permissions, profile.notes || reasoning].filter(Boolean).join(", ");
}
