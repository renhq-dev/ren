import { createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { isRecord } from "@ren/protocol/ren/records";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import { onVisibilityChange } from "../platform/wake";
import { sameValue } from "../sameValue";
import type { SkillEntry } from "./client";

const STORAGE_KEY = "ren.threadSettings.v1";
const LIMIT = 32;
const STORAGE_VERSION = 2;

type Settings = Pick<
  RenAgent,
  "capabilities" | "availableModes" | "currentModeId" | "controls" | "options" | "runtimeInfo"
>;

interface Entry {
  hostId: string;
  threadId: string;
  harnessId: string;
  settings?: Settings;
  skills?: readonly SkillEntry[];
}

interface StoredEntryV2 {
  hostId: string;
  threadId: string;
  harnessId: string;
  settings?: Settings;
  skillsIndex?: number;
}

interface StoredCacheV2 {
  v: typeof STORAGE_VERSION;
  skills: readonly (readonly SkillEntry[])[];
  entries: readonly StoredEntryV2[];
}

type DirtyKind = "none" | "order" | "data";

function hasText(
  value: unknown,
  required: string[],
  optional: string[] = [],
): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    required.every((k) => typeof value[k] === "string") &&
    optional.every((k) => value[k] === undefined || typeof value[k] === "string")
  );
}

function validControl(value: unknown) {
  if (!hasText(value, ["key", "label"], ["description", "tooltip", "icon"])) return false;
  if (value.type === "toggle")
    return value.defaultValue === undefined || typeof value.defaultValue === "boolean";
  return (
    value.type === "select" &&
    (value.defaultValue === undefined || typeof value.defaultValue === "string") &&
    (value.desktopTrigger === undefined ||
      value.desktopTrigger === "icon" ||
      value.desktopTrigger === "label") &&
    Array.isArray(value.choices) &&
    value.choices.every((c) => hasText(c, ["value", "label"], ["description"]))
  );
}

function validSettings(value: unknown): value is Settings {
  if (!isRecord(value)) return false;
  const { capabilities, availableModes, currentModeId, controls, options, runtimeInfo } = value;
  return (
    isRecord(capabilities) &&
    [
      "supportsStreaming",
      "supportsSessionPersistence",
      "supportsDynamicModes",
      "supportsMcpServers",
      "supportsReasoningStream",
      "supportsToolInvocations",
    ].every((k) => k in capabilities) &&
    Object.values(capabilities).every((flag) => typeof flag === "boolean") &&
    Array.isArray(availableModes) &&
    availableModes.every(
      (mode) =>
        hasText(mode, ["id", "label"], ["description", "icon", "colorTier", "permissionTier"]) &&
        (mode.isUnattended === undefined || typeof mode.isUnattended === "boolean"),
    ) &&
    (currentModeId === null || typeof currentModeId === "string") &&
    (controls === undefined || (Array.isArray(controls) && controls.every(validControl))) &&
    (options === undefined || isRecord(options)) &&
    (runtimeInfo === undefined ||
      (isRecord(runtimeInfo) &&
        typeof runtimeInfo.provider === "string" &&
        (runtimeInfo.sessionId === null || typeof runtimeInfo.sessionId === "string") &&
        [runtimeInfo.model, runtimeInfo.modeId, runtimeInfo.thinkingOptionId].every(
          (v) => v == null || typeof v === "string",
        ) &&
        (runtimeInfo.extra === undefined || isRecord(runtimeInfo.extra))))
  );
}

function validSkillList(value: unknown): value is readonly SkillEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (skill) =>
        hasText(skill, ["name", "description", "argumentHint"]) &&
        (skill.kind === undefined || skill.kind === "skill" || skill.kind === "command"),
    )
  );
}

function validEntry(value: unknown): value is Entry {
  return (
    hasText(value, ["hostId", "threadId", "harnessId"]) &&
    (value.settings === undefined || validSettings(value.settings)) &&
    (value.skills === undefined || validSkillList(value.skills))
  );
}

function parseEntryV2(
  value: unknown,
  skillLists: readonly (readonly SkillEntry[] | null)[],
): Entry | null {
  if (
    !isRecord(value) ||
    typeof value.hostId !== "string" ||
    typeof value.threadId !== "string" ||
    typeof value.harnessId !== "string"
  ) {
    return null;
  }
  if (value.settings !== undefined && !validSettings(value.settings)) return null;
  let skills: readonly SkillEntry[] | undefined;
  if (
    typeof value.skillsIndex === "number" &&
    Number.isInteger(value.skillsIndex) &&
    value.skillsIndex >= 0 &&
    value.skillsIndex < skillLists.length
  ) {
    skills = skillLists[value.skillsIndex] ?? undefined;
  }
  return {
    hostId: value.hostId,
    threadId: value.threadId,
    harnessId: value.harnessId,
    ...(value.settings !== undefined ? { settings: value.settings } : {}),
    ...(skills !== undefined ? { skills } : {}),
  };
}

function readCachedEntries(stored: unknown): Entry[] {
  if (Array.isArray(stored)) {
    return stored.slice(-LIMIT).filter(validEntry);
  }
  if (
    !isRecord(stored) ||
    stored.v !== STORAGE_VERSION ||
    !Array.isArray(stored.skills) ||
    !Array.isArray(stored.entries)
  ) {
    return [];
  }
  const skillLists = stored.skills.map((list) => (validSkillList(list) ? list : null));
  const parsed: Entry[] = [];
  for (const item of stored.entries.slice(-LIMIT)) {
    const entry = parseEntryV2(item, skillLists);
    if (entry) parsed.push(entry);
  }
  return parsed;
}

function encodeCacheV2(entries: Iterable<Entry>): StoredCacheV2 {
  const skills: (readonly SkillEntry[])[] = [];
  const indexByJson = new Map<string, number>();
  const encodedEntries: StoredEntryV2[] = [];
  for (const entry of entries) {
    let skillsIndex: number | undefined;
    if (entry.skills !== undefined) {
      const serialized = JSON.stringify(entry.skills);
      const existing = indexByJson.get(serialized);
      if (existing !== undefined) {
        skillsIndex = existing;
      } else {
        skillsIndex = skills.length;
        indexByJson.set(serialized, skillsIndex);
        skills.push(entry.skills);
      }
    }
    encodedEntries.push({
      hostId: entry.hostId,
      threadId: entry.threadId,
      harnessId: entry.harnessId,
      ...(entry.settings !== undefined ? { settings: entry.settings } : {}),
      ...(skillsIndex !== undefined ? { skillsIndex } : {}),
    });
  }
  return { v: STORAGE_VERSION, skills, entries: encodedEntries };
}

function hasSettings(thread: Partial<Settings>): boolean {
  return (
    thread.capabilities !== undefined &&
    thread.availableModes !== undefined &&
    thread.currentModeId !== undefined
  );
}

function settingsOf({
  capabilities,
  availableModes,
  currentModeId,
  controls,
  options,
  runtimeInfo,
}: Settings): Settings {
  return { capabilities, availableModes, currentModeId, controls, options, runtimeInfo };
}

export function threadCacheKey(hostId: string | null, threadId: string, harnessId: string) {
  return JSON.stringify([hostId, harnessId, threadId]);
}

export function createThreadCache() {
  const entries = new Map<string, Entry>();
  const [revision, setRevision] = createSignal(0);
  let newest: Entry | undefined;
  const stored = readStoredJson(STORAGE_KEY);
  for (const entry of readCachedEntries(stored)) {
    entries.set(threadCacheKey(entry.hostId, entry.threadId, entry.harnessId), entry);
    newest = entry;
  }
  const page = typeof document === "undefined" ? null : window;
  let dirty: DirtyKind = "none";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopVisibility: (() => void) | undefined;
  let listenersBound = false;

  const unbindLifecycle = () => {
    if (!listenersBound) return;
    listenersBound = false;
    stopVisibility?.();
    stopVisibility = undefined;
    page?.removeEventListener("pagehide", flush);
  };

  const bindLifecycle = () => {
    if (listenersBound) return;
    listenersBound = true;
    stopVisibility = onVisibilityChange((hidden) => {
      if (hidden) flush();
    });
    page?.addEventListener("pagehide", flush);
  };

  const flush = () => {
    if (dirty === "none") return;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    unbindLifecycle();
    dirty = "none";
    writeStoredJson(STORAGE_KEY, encodeCacheV2(entries.values()));
  };

  const markDirty = (kind: Exclude<DirtyKind, "none">) => {
    bindLifecycle();
    if (kind === "data") {
      dirty = "data";
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(flush, 250);
      return;
    }
    if (dirty === "none") dirty = "order";
  };

  const hydrate = (hostId: string | null, thread: RenAgent) => {
    if (!hostId || thread.archivedAt || hasSettings(thread)) return thread;
    const entry = entries.get(threadCacheKey(hostId, thread.id, thread.provider));
    return entry?.settings ? { ...settingsOf(entry.settings), ...thread } : thread;
  };

  const sync = (hostId: string, threads: readonly RenAgent[], selectedId: string | null) => {
    const current = new Map<string, RenAgent | undefined>();
    for (const entry of entries.values()) {
      if (entry.hostId === hostId) current.set(entry.threadId, undefined);
    }
    if (selectedId) current.set(selectedId, undefined);
    if (!current.size) return;
    for (const thread of threads) {
      if (current.has(thread.id)) current.set(thread.id, thread);
    }
    let dataChanged = false;
    let orderChanged = false;
    const remove = (key: string, entry: Entry) => {
      entries.delete(key);
      if (newest === entry) newest = undefined;
      if (entry.skills) setRevision((n) => n + 1);
      dataChanged = true;
    };
    for (const [key, entry] of entries) {
      if (entry.hostId !== hostId) continue;
      const thread = current.get(entry.threadId);
      if (!thread || thread.archivedAt || thread.provider !== entry.harnessId) {
        remove(key, entry);
      } else if (hasSettings(thread)) {
        const prev = entry.settings;
        if (
          prev &&
          prev.capabilities === thread.capabilities &&
          prev.availableModes === thread.availableModes &&
          prev.currentModeId === thread.currentModeId &&
          prev.controls === thread.controls &&
          prev.options === thread.options &&
          prev.runtimeInfo === thread.runtimeInfo
        )
          continue;
        const next = settingsOf(thread);
        if (!sameValue(prev, next)) dataChanged = true;
        entry.settings = next;
      }
    }
    const selected = selectedId && current.get(selectedId);
    if (
      selected &&
      !selected.archivedAt &&
      (newest?.hostId !== hostId || newest.threadId !== selected.id)
    ) {
      const key = threadCacheKey(hostId, selected.id, selected.provider);
      const existing = entries.get(key);
      if (existing) {
        newest = existing;
        entries.delete(key);
        entries.set(key, existing);
        orderChanged = true;
      } else {
        newest = {
          hostId,
          threadId: selected.id,
          harnessId: selected.provider,
          ...(hasSettings(selected) && { settings: settingsOf(selected) }),
        };
        entries.set(key, newest);
        if (entries.size > LIMIT) {
          const oldest = entries.entries().next().value;
          if (oldest) remove(...oldest);
        }
        dataChanged = true;
      }
    }
    if (dataChanged) markDirty("data");
    else if (orderChanged) markDirty("order");
  };

  return {
    hydrate,
    flush,
    sync,
    skills(key: string) {
      revision();
      return entries.get(key)?.skills;
    },
    setSkills(key: string, skills: readonly SkillEntry[]) {
      const entry = entries.get(key);
      if (!entry) return false;
      if (sameValue(entry.skills, skills)) return true;
      entry.skills = skills;
      setRevision((n) => n + 1);
      markDirty("data");
      return true;
    },
  };
}
