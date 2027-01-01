import type { z } from "zod";
import type {
  HarnessDraftPrefSchema,
  NewThreadLocationSchema,
  ProjectDefaultSchema,
  SidebarFolderSchema,
  SidebarSaveResultSchema,
  SidebarSortModeSchema,
  SidebarStateSchema,
} from "./sidebar-schemas.js";
import { asRecord, isSafeRecordKey } from "./records.js";
import { MAX_FOLDER_ID_LEN, MAX_FOLDER_NAME_LEN } from "./plugin-rpc-values.js";

export { MAX_FOLDER_ID_LEN, MAX_FOLDER_NAME_LEN };

export const SIDEBAR_PLUGIN_ID = "ren-sidebar";

export function peerControlEnabled(
  status: { peerPolicies: Partial<Record<string, boolean>>; inboundControllerId: string | null },
  peerId: string,
): boolean {
  return Object.hasOwn(status.peerPolicies, peerId)
    ? status.peerPolicies[peerId] === true
    : status.inboundControllerId === null;
}

export type SidebarFolder = z.infer<typeof SidebarFolderSchema>;
export type SidebarSortMode = z.infer<typeof SidebarSortModeSchema>;
export type NewThreadLocation = z.infer<typeof NewThreadLocationSchema>;
export type HarnessDraftPref = z.infer<typeof HarnessDraftPrefSchema>;
export type ProjectDefault = z.infer<typeof ProjectDefaultSchema>;
export type SidebarState = z.infer<typeof SidebarStateSchema>;
export type ProjectLocationMode = NonNullable<SidebarState["projectLocationDefaults"]>[string];
export type SidebarSaveResult = z.infer<typeof SidebarSaveResultSchema>;

function isSidebarSortMode(value: unknown): value is SidebarSortMode {
  return value === "attention" || value === "recent" || value === "name";
}
const MAX_RECENT_LOCATIONS = 8;
const MAX_HARNESS_PREFS = 16;
const MAX_USAGE_KEYS = 64;
const MAX_PROJECT_DEFAULTS = 256;

function normalizeRev(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  const floored = Math.floor(value);
  return Number.isSafeInteger(floored) ? floored : 0;
}

function normalizeProjectDefault(raw: unknown): ProjectDefault | null {
  const rec = asRecord(raw);
  if (rec?.kind !== "profile") return null;
  const profileId = cleanStr(rec.profileId, 128);
  return profileId ? { kind: "profile", profileId } : null;
}

export function locationKey(location: NewThreadLocation): string {
  if (location.kind === "workspace") return `ws:${location.workspaceId}`;
  if (location.kind === "worktree") {
    return location.serverId
      ? `wt:${location.serverId}:${location.projectId}`
      : `wt:${location.projectId}`;
  }
  return location.serverId
    ? `dir:${location.serverId}:${location.directoryPath}`
    : `dir:${location.directoryPath}`;
}

function cleanStr(val: unknown, maxLen = 256): string | null {
  if (typeof val !== "string") return null;
  const text = val.trim();
  const end = (text.codePointAt(maxLen - 1) ?? 0) > 0xffff ? maxLen - 1 : maxLen;
  const trimmed = text.slice(0, end).trimEnd();
  return trimmed || null;
}

function normalizeKeyList(raw: unknown, keep: "first" | "last"): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const entry of raw) {
    const key = cleanStr(entry);
    if (key) seen.add(key);
  }
  const keys = [...seen];
  return keep === "first" ? keys.slice(0, MAX_USAGE_KEYS) : keys.slice(-MAX_USAGE_KEYS);
}

export function normalizeLocation(raw: unknown): NewThreadLocation | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const kind = rec.kind;
  const projectId = cleanStr(rec.projectId, 128);
  const label = cleanStr(rec.label, 96);
  const serverId = cleanStr(rec.serverId, 128);

  if (kind === "workspace") {
    const workspaceId = cleanStr(rec.workspaceId, 128);
    if (!workspaceId) return null;
    return {
      kind: "workspace",
      workspaceId,
      ...(projectId ? { projectId } : {}),
      ...(label ? { label } : {}),
    };
  }
  if (kind === "worktree") {
    if (!projectId) return null;
    return {
      kind: "worktree",
      projectId,
      ...(label ? { label } : {}),
      ...(serverId ? { serverId } : {}),
    };
  }
  if (kind === "directory") {
    const directoryPath = cleanStr(rec.directoryPath, 512);
    if (!directoryPath) return null;
    return {
      kind: "directory",
      directoryPath,
      ...(projectId ? { projectId } : {}),
      ...(label ? { label } : {}),
      ...(serverId ? { serverId } : {}),
    };
  }
  return null;
}

function arrayOf(raw: unknown): readonly unknown[] {
  return Array.isArray(raw) ? raw : [];
}

function normalizedIds(raw: unknown): string[] {
  const ids = new Set<string>();
  for (const id of arrayOf(raw)) if (typeof id === "string" && id.trim()) ids.add(id);
  return [...ids];
}

function cleanKey(raw: unknown, limit: number) {
  const id = cleanStr(raw, limit);
  return id && isSafeRecordKey(id) ? id : null;
}

function normalizeFolders(obj: Record<string, unknown>) {
  const folders = new Map<string, SidebarFolder>();
  for (const entry of arrayOf(obj.folders)) {
    const rec = asRecord(entry);
    const id = cleanKey(rec?.id, MAX_FOLDER_ID_LEN);
    const name = cleanStr(rec?.name, MAX_FOLDER_NAME_LEN);
    if (id && name && !folders.has(id)) folders.set(id, { id, name });
  }
  const agentFolders: Record<string, string> = {};
  for (const [thread, id] of Object.entries(asRecord(obj.agentFolders) ?? {})) {
    if (isSafeRecordKey(thread) && typeof id === "string" && folders.has(id))
      agentFolders[thread] = id;
  }
  return { folders: [...folders.values()], agentFolders };
}

function recentDestinations(raw: unknown) {
  const recent = new Map<string, NewThreadLocation>();
  for (const entry of arrayOf(raw)) {
    const location = normalizeLocation(entry);
    if (!location) continue;
    const key = locationKey(location);
    if (!recent.has(key)) recent.set(key, location);
    if (recent.size === MAX_RECENT_LOCATIONS) break;
  }
  return [...recent.values()];
}

function normalizeHarnessPref(raw: unknown): HarnessDraftPref | null {
  const pref = asRecord(raw);
  if (!pref) return null;
  const modelId = cleanStr(pref.modelId, 160);
  const thinkingOptionId = cleanStr(pref.thinkingOptionId, 128);
  const modeId = cleanStr(pref.modeId);
  const next: HarnessDraftPref = {};
  if (modelId) next.modelId = modelId;
  if (thinkingOptionId || pref.thinkingOptionId === null) next.thinkingOptionId = thinkingOptionId;
  if (modeId || pref.modeId === null) next.modeId = modeId;
  return Object.keys(next).length ? next : null;
}

function normalizePrefs<T>(
  raw: unknown,
  keyLength: number,
  limit: number,
  parse: (value: unknown) => T | null,
): Record<string, T> | undefined {
  const prefs = new Map<string, T>();
  for (const [key, entry] of Object.entries(asRecord(raw) ?? {})) {
    const id = cleanKey(key, keyLength);
    if (!id) continue;
    const value = parse(entry);
    if (value === null) continue;
    if (prefs.size === limit && !prefs.has(id)) break;
    prefs.set(id, value);
  }
  return prefs.size ? Object.fromEntries(prefs) : undefined;
}

export function normalizeSidebarState(raw: unknown, revOverride?: number): SidebarState {
  const obj = asRecord(raw) ?? {};
  const usagePins = normalizeKeyList(obj.usagePins, "last");
  const usageUnpinned = normalizeKeyList(obj.usageUnpinned, "last");
  const usageOrder = normalizeKeyList(obj.usageOrder, "first");
  const usageHidden = normalizeKeyList(obj.usageHidden, "first");
  const defaultProjectId = cleanKey(obj.defaultProjectId, 128);
  const projectLocationDefaults = normalizePrefs<ProjectLocationMode>(
    obj.projectLocationDefaults,
    128,
    MAX_PROJECT_DEFAULTS,
    (mode) => (mode === "main" ? mode : null),
  );
  const projectDefaults = normalizePrefs(
    obj.projectDefaults,
    128,
    MAX_PROJECT_DEFAULTS,
    normalizeProjectDefault,
  );
  return {
    version: 1,
    rev: normalizeRev(revOverride === undefined ? obj.rev : revOverride),
    ...normalizeFolders(obj),
    pinnedIds: normalizedIds(obj.pinnedIds),
    unreadIds: normalizedIds(obj.unreadIds),
    sortMode: isSidebarSortMode(obj.sortMode) ? obj.sortMode : "attention",
    recentDestinations: recentDestinations(obj.recentDestinations),
    lastProvider: cleanStr(obj.lastProvider, 64),
    providerPrefs:
      normalizePrefs(obj.providerPrefs, 64, MAX_HARNESS_PREFS, normalizeHarnessPref) ?? {},
    ...(usagePins ? { usagePins } : {}),
    ...(usageUnpinned?.length ? { usageUnpinned } : {}),
    ...(usageOrder ? { usageOrder } : {}),
    ...(usageHidden ? { usageHidden } : {}),
    ...(defaultProjectId ? { defaultProjectId } : {}),
    ...(projectLocationDefaults ? { projectLocationDefaults } : {}),
    ...(projectDefaults ? { projectDefaults } : {}),
  };
}

export const DEFAULT_SIDEBAR_STATE: SidebarState = normalizeSidebarState(null);
