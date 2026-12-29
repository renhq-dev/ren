import { createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { isRecord } from "@ren/protocol/ren/records";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import { onVisibilityChange } from "../platform/wake";
import { sameValue } from "../sameValue";
import type { SkillEntry } from "./client";

const STORAGE_KEY = "ren.threadSettings.v1";
const LIMIT = 32;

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

function validEntry(value: unknown): value is Entry {
  return (
    hasText(value, ["hostId", "threadId", "harnessId"]) &&
    (value.settings === undefined || validSettings(value.settings)) &&
    (value.skills === undefined ||
      (Array.isArray(value.skills) &&
        value.skills.every(
          (skill) =>
            hasText(skill, ["name", "description", "argumentHint"]) &&
            (skill.kind === undefined || skill.kind === "skill" || skill.kind === "command"),
        )))
  );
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
  if (Array.isArray(stored)) {
    for (const entry of stored.slice(-LIMIT).filter(validEntry)) {
      entries.set(threadCacheKey(entry.hostId, entry.threadId, entry.harnessId), entry);
      newest = entry;
    }
  }
  const page = typeof document === "undefined" ? null : window;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopVisibility: (() => void) | undefined;
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    stopVisibility?.();
    stopVisibility = undefined;
    page?.removeEventListener("pagehide", flush);
    writeStoredJson(STORAGE_KEY, [...entries.values()]);
  };
  const save = () => {
    if (timer === undefined) {
      stopVisibility = onVisibilityChange((hidden) => {
        if (hidden) flush();
      });
      page?.addEventListener("pagehide", flush);
    } else clearTimeout(timer);
    timer = setTimeout(flush, 250);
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
    let changed = false;
    const remove = (key: string, entry: Entry) => {
      entries.delete(key);
      if (newest === entry) newest = undefined;
      if (entry.skills) setRevision((n) => n + 1);
      changed = true;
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
        if (!sameValue(prev, next)) changed = true;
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
      newest = entries.get(key) ?? {
        hostId,
        threadId: selected.id,
        harnessId: selected.provider,
        ...(hasSettings(selected) && { settings: settingsOf(selected) }),
      };
      entries.delete(key);
      entries.set(key, newest);
      if (entries.size > LIMIT) {
        const oldest = entries.entries().next().value;
        if (oldest) remove(...oldest);
      }
      changed = true;
    }
    if (changed) save();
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
      save();
      return true;
    },
  };
}
