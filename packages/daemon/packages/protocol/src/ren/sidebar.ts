import type { z } from "zod";
import type {
  HarnessDraftPrefSchema,
  NewThreadLocationSchema,
  ProjectDefaultSchema,
  SidebarFolderSchema,
  SidebarSaveResultSchema,
  SidebarSortModeSchema,
  SidebarStateSchema,
} from "./plugin-rpc-schemas.js";
import { asRecord, isRecord } from "./records.js";

export const SIDEBAR_PLUGIN_ID = "ren-sidebar";
export const MAX_FOLDER_ID_LEN = 64;
export const MAX_FOLDER_NAME_LEN = 48;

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

export const DEFAULT_SIDEBAR_STATE: SidebarState = {
  version: 1,
  rev: 0,
  folders: [],
  agentFolders: {},
  pinnedIds: [],
  unreadIds: [],
  sortMode: "attention",
  recentDestinations: [],
  lastProvider: null,
  providerPrefs: {},
};

function isSidebarSortMode(value: unknown): value is SidebarSortMode {
  return value === "attention" || value === "recent" || value === "name";
}
const MAX_RECENT_LOCATIONS = 8;
const MAX_HARNESS_PREFS = 16;
const MAX_USAGE_KEYS = 64;
const MAX_PROJECT_DEFAULTS = 256;
const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeRecordKey(key: string): boolean {
  return !FORBIDDEN_RECORD_KEYS.has(key);
}

function normalizeRev(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  const floored = Math.floor(value);
  return Number.isSafeInteger(floored) ? floored : 0;
}

function normalizeProjectDefault(raw: unknown): ProjectDefault | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (rec.kind === "harness") {
    const harnessId = cleanStr(rec.provider, 64);
    return harnessId ? { kind: "harness", provider: harnessId } : null;
  }
  if (rec.kind === "profile") {
    const profileId = cleanStr(rec.profileId, 128);
    return profileId ? { kind: "profile", profileId } : null;
  }
  return null;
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
  const keys: string[] = [];
  for (const entry of raw) {
    const key = cleanStr(entry, 256);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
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

export function normalizeSidebarState(raw: unknown, revOverride?: number): SidebarState {
  const obj = asRecord(raw);
  if (!obj) {
    return {
      version: 1,
      rev: revOverride !== undefined ? normalizeRev(revOverride) : 0,
      folders: [],
      agentFolders: {},
      pinnedIds: [],
      unreadIds: [],
      sortMode: "attention",
      recentDestinations: [],
      lastProvider: null,
      providerPrefs: {},
    };
  }

  const rev = revOverride !== undefined ? normalizeRev(revOverride) : normalizeRev(obj.rev);

  const seenFolderIds = new Set<string>();
  const folders: SidebarFolder[] = [];
  if (Array.isArray(obj.folders)) {
    for (const entry of obj.folders) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const id = cleanStr(rec.id, MAX_FOLDER_ID_LEN) ?? "";
      const name = cleanStr(rec.name, MAX_FOLDER_NAME_LEN) ?? "";
      if (!id || !name || !isSafeRecordKey(id) || seenFolderIds.has(id)) continue;
      seenFolderIds.add(id);
      folders.push({ id, name });
    }
  }

  const threadFolders: Record<string, string> = {};
  if (isRecord(obj.agentFolders)) {
    for (const [threadId, folderId] of Object.entries(obj.agentFolders)) {
      if (
        typeof threadId === "string" &&
        threadId.trim().length > 0 &&
        isSafeRecordKey(threadId) &&
        typeof folderId === "string" &&
        seenFolderIds.has(folderId)
      ) {
        threadFolders[threadId] = folderId;
      }
    }
  }

  const seenPinned = new Set<string>();
  const pinnedIds: string[] = [];
  if (Array.isArray(obj.pinnedIds)) {
    for (const id of obj.pinnedIds) {
      if (typeof id === "string" && id.trim() && !seenPinned.has(id)) {
        seenPinned.add(id);
        pinnedIds.push(id);
      }
    }
  }

  const seenUnread = new Set<string>();
  const unreadIds: string[] = [];
  if (Array.isArray(obj.unreadIds)) {
    for (const id of obj.unreadIds) {
      if (typeof id === "string" && id.trim() && !seenUnread.has(id)) {
        seenUnread.add(id);
        unreadIds.push(id);
      }
    }
  }

  const sortMode: SidebarSortMode = isSidebarSortMode(obj.sortMode) ? obj.sortMode : "attention";

  const seenDestKeys = new Set<string>();
  const recentLocations: NewThreadLocation[] = [];
  if (Array.isArray(obj.recentDestinations)) {
    for (const entry of obj.recentDestinations) {
      const normalized = normalizeLocation(entry);
      if (!normalized) continue;
      const key = locationKey(normalized);
      if (seenDestKeys.has(key)) continue;
      seenDestKeys.add(key);
      recentLocations.push(normalized);
      if (recentLocations.length >= MAX_RECENT_LOCATIONS) break;
    }
  }

  const lastHarnessId = cleanStr(obj.lastProvider, 64);

  const harnessPrefs: Record<string, HarnessDraftPref> = {};
  if (isRecord(obj.providerPrefs)) {
    let count = 0;
    for (const [harnessId, rawPref] of Object.entries(obj.providerPrefs)) {
      const cleanHarnessId = cleanStr(harnessId, 64);
      const p = asRecord(rawPref);
      if (!cleanHarnessId || !isSafeRecordKey(cleanHarnessId) || !p) continue;
      const modelId = cleanStr(p.modelId, 160);
      const hasReasoning =
        p.thinkingOptionId === null || cleanStr(p.thinkingOptionId, 128) !== null;
      const hasPermissions = p.modeId === null || cleanStr(p.modeId, 256) !== null;
      const reasoningId = p.thinkingOptionId === null ? null : cleanStr(p.thinkingOptionId, 128);
      const permissionId = p.modeId === null ? null : cleanStr(p.modeId, 256);
      if (!modelId && !hasReasoning && !hasPermissions) continue;
      const isNew = !Object.hasOwn(harnessPrefs, cleanHarnessId);
      if (isNew && count >= MAX_HARNESS_PREFS) break;
      harnessPrefs[cleanHarnessId] = {
        ...(modelId ? { modelId } : {}),
        ...(hasReasoning ? { thinkingOptionId: reasoningId } : {}),
        ...(hasPermissions ? { modeId: permissionId } : {}),
      };
      if (isNew) count++;
    }
  }

  const defaultProjectId = cleanStr(obj.defaultProjectId, 128);
  const projectLocationDefaults: Record<string, ProjectLocationMode> = {};
  let locationCount = 0;
  if (isRecord(obj.projectLocationDefaults)) {
    for (const [key, mode] of Object.entries(obj.projectLocationDefaults)) {
      const id = cleanStr(key, 128);
      if (!id || !isSafeRecordKey(id) || mode !== "main") continue;
      if (!Object.hasOwn(projectLocationDefaults, id)) locationCount++;
      projectLocationDefaults[id] = mode;
      if (locationCount >= MAX_PROJECT_DEFAULTS) break;
    }
  }

  const projectDefaults: Record<string, ProjectDefault> = {};
  if (isRecord(obj.projectDefaults)) {
    let count = 0;
    for (const [projectId, rawDefault] of Object.entries(obj.projectDefaults)) {
      const id = cleanStr(projectId, 128);
      const parsed = normalizeProjectDefault(rawDefault);
      if (!id || !isSafeRecordKey(id) || !parsed) continue;
      const isNew = !Object.hasOwn(projectDefaults, id);
      if (isNew && count >= MAX_PROJECT_DEFAULTS) break;
      projectDefaults[id] = parsed;
      if (isNew) count++;
    }
  }

  const usagePins = normalizeKeyList(obj.usagePins, "last");
  const rawUsageUnpinned = normalizeKeyList(obj.usageUnpinned, "last");
  const usageUnpinned =
    rawUsageUnpinned && rawUsageUnpinned.length > 0 ? rawUsageUnpinned : undefined;
  const usageOrder = normalizeKeyList(obj.usageOrder, "first");
  const usageHidden = normalizeKeyList(obj.usageHidden, "first");

  return {
    version: 1,
    rev,
    folders,
    agentFolders: threadFolders,
    pinnedIds,
    unreadIds,
    sortMode,
    recentDestinations: recentLocations,
    lastProvider: lastHarnessId,
    providerPrefs: harnessPrefs,
    ...(usagePins ? { usagePins } : {}),
    ...(usageUnpinned ? { usageUnpinned } : {}),
    ...(usageOrder ? { usageOrder } : {}),
    ...(usageHidden ? { usageHidden } : {}),
    ...(defaultProjectId && isSafeRecordKey(defaultProjectId) ? { defaultProjectId } : {}),
    ...(locationCount ? { projectLocationDefaults } : {}),
    ...(Object.keys(projectDefaults).length > 0 ? { projectDefaults } : {}),
  };
}
