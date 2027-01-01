import type { AgentProfile } from "@ren/protocol/agent-profile";
import { isRecord, asRecord } from "@ren/protocol/ren/records";

const PROFILE_KEYS = [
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
] as const;
const KNOWN_KEYS = new Set<string>(PROFILE_KEYS);

export interface Profile {
  id: string;
  name: string;
  harnessId: string;
  model?: string;
  permissionId?: string;
  reasoningId?: string;
  options?: Record<string, unknown>;
  instructions?: string;
  notes?: string;
  icon?: string;
  color?: string;
  extra?: Record<string, unknown>;
}

function trimOptional(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function mergeOptionValues(
  base: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const kept = Object.entries({ ...base, ...patch }).filter(
    ([, value]) => value !== null && value !== undefined,
  );
  return kept.length > 0 ? Object.fromEntries(kept) : null;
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
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = trimOptional(rec.id);
  const name = trimOptional(rec.name);
  const harnessId = trimOptional(rec.provider);
  if (!id || !name || !harnessId) return null;

  const extraEntries = Object.entries(rec).filter(
    ([key, val]) => !KNOWN_KEYS.has(key) && val !== undefined,
  );
  const extra = extraEntries.length > 0 ? Object.fromEntries(extraEntries) : undefined;

  const model = trimOptional(rec.model);
  const permissionId = trimOptional(rec.modeId);
  const reasoningId = trimOptional(rec.thinkingOptionId);
  const options = normalizeRecord(rec.options);
  const instructions = trimOptional(rec.systemPrompt);
  const notes = trimOptional(rec.notes);
  const icon = trimOptional(rec.icon);
  const color = trimOptional(rec.color);

  return {
    id,
    name,
    harnessId,
    ...(model !== undefined ? { model } : {}),
    ...(permissionId !== undefined ? { permissionId } : {}),
    ...(reasoningId !== undefined ? { reasoningId } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(instructions !== undefined ? { instructions } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(color !== undefined ? { color } : {}),
    ...(extra !== undefined ? { extra } : {}),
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

export function serializeProfile(profile: Profile, previous?: Profile | null): AgentProfile {
  const out: AgentProfile = {
    ...profile.extra,
    id: profile.id.trim(),
    name: profile.name.trim(),
    provider: profile.harnessId.trim(),
  };

  if (profile.icon?.trim()) out.icon = profile.icon.trim();
  if (profile.color?.trim()) out.color = profile.color.trim();
  if (profile.model?.trim()) out.model = profile.model.trim();
  if (profile.permissionId?.trim()) out.modeId = profile.permissionId.trim();
  if (profile.reasoningId?.trim()) out.thinkingOptionId = profile.reasoningId.trim();

  const cleanedOptions = profile.options
    ? Object.entries(profile.options).filter(([, v]) => v !== undefined && v !== null)
    : [];
  if (cleanedOptions.length > 0) {
    out.options = Object.fromEntries(cleanedOptions);
  } else if (previous?.options && Object.keys(previous.options).length > 0) {
    out.options = {};
  }

  if (profile.instructions?.trim()) {
    out.systemPrompt = profile.instructions.trim();
  } else if (previous?.instructions?.trim()) {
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
  const pickRequired = (key: "name" | "harnessId"): string => {
    const editedVal = edited[key];
    if (!base) return editedVal;
    return editedVal === base[key] ? remote[key] : editedVal;
  };
  const pickOptional = (
    key: "model" | "permissionId" | "reasoningId" | "notes" | "instructions",
  ): string | undefined => {
    const editedVal = edited[key];
    if (!base) return editedVal;
    return editedVal === base[key] ? remote[key] : editedVal;
  };

  const editedHarness = pickRequired("harnessId");
  let mergedOptions: Record<string, unknown> | undefined;
  if (!base || editedHarness !== remote.harnessId) {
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

  const model = pickOptional("model");
  const permissionId = pickOptional("permissionId");
  const reasoningId = pickOptional("reasoningId");
  const notes = pickOptional("notes");
  const instructions = pickOptional("instructions");

  return {
    ...(remote.icon ? { icon: remote.icon } : {}),
    ...(remote.color ? { color: remote.color } : {}),
    ...(remote.extra ? { extra: remote.extra } : {}),
    id: remote.id,
    name: pickRequired("name"),
    harnessId: editedHarness,
    ...(model !== undefined ? { model } : {}),
    ...(permissionId !== undefined ? { permissionId } : {}),
    ...(reasoningId !== undefined ? { reasoningId } : {}),
    ...(mergedOptions !== undefined ? { options: mergedOptions } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(instructions !== undefined ? { instructions } : {}),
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
  if (!moved) return [...profiles];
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
