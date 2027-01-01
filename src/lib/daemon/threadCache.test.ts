import { flush, createEffect, createRoot } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeThread } from "../../test/builders";
import { createThreadCache, threadCacheKey } from "./threadCache";

const row = makeThread("same");
const full = makeThread(row.id, {
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
    supportsRewindConversation: true,
    supportsRewindBoth: false,
    supportsRewindFiles: false,
  },
  currentModeId: "plan",
  availableModes: [{ id: "plan", label: "Plan" }],
  controls: [{ key: "fast", type: "toggle", label: "Fast" }],
  options: { fast: true },
  runtimeInfo: { provider: row.provider, sessionId: "one" },
});
const key = threadCacheKey("remote", row.id, row.provider);
const skills = [{ name: "commit", description: "Commit changes", argumentHint: "" }];
let stored: string;
beforeEach(() => {
  vi.useFakeTimers();
  stored = "";
  vi.stubGlobal("localStorage", {
    getItem: () => stored,
    setItem: vi.fn((_: string, item: string) => {
      stored = item;
    }),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hydrates compact rows by host and harness and replaces all settings on a fresh snapshot", () => {
  const cache = createThreadCache();
  cache.sync("remote", [full], row.id);
  cache.setSkills(key, skills);
  cache.flush();
  const reload = createThreadCache();
  expect(reload.hydrate("primary", row)).toBe(row);
  expect(reload.hydrate("remote", { ...row, provider: "codex" }).controls).toBeUndefined();
  const hydrated = reload.hydrate("remote", row);
  expect(hydrated).toEqual(full);
  expect(hydrated.capabilities.supportsRewindConversation).toBe(true);
  expect(reload.skills(key)).toEqual(skills);
  const next = {
    ...full,
    currentModeId: null,
    availableModes: [],
    controls: [],
    options: undefined,
    runtimeInfo: undefined,
  };
  expect(reload.hydrate("remote", next)).toBe(next);
  reload.sync("remote", [next], null);
  reload.flush();
  expect(createThreadCache().hydrate("remote", row)).toEqual(next);
});

it.each(
  [[{ ...full, provider: "codex" }], [{ ...full, archivedAt: full.updatedAt }], []].map(
    (threads) => ({ threads }),
  ),
)("drops settings and skills when switched, archived or removed ($#)", ({ threads }) => {
  const cache = createThreadCache();
  cache.sync("remote", [full], row.id);
  cache.setSkills(key, skills);
  cache.sync("remote", threads, row.id);
  cache.flush();
  const reload = createThreadCache();
  expect(reload.hydrate("remote", row)).toBe(row);
  expect(reload.skills(key)).toBeUndefined();
});

it("evicts the least recently visited thread across reloads", () => {
  const cache = createThreadCache();
  const threads = Array.from({ length: 33 }, (_, i) => ({ ...full, id: String(i) }));
  for (const thread of threads.slice(0, 32)) cache.sync("local", threads, thread.id);
  cache.sync("local", threads, "0");
  cache.flush();
  const reopened = createThreadCache();
  reopened.sync("local", threads, "32");
  reopened.flush();
  const reload = createThreadCache();
  expect(reload.hydrate("local", makeThread("0")).currentModeId).toBe("plan");
  expect(reload.hydrate("local", makeThread("1")).currentModeId).toBeUndefined();
});

it("ignores corrupt nested data and keeps working when storage is blocked", () => {
  stored = "{";
  const cache = createThreadCache();
  cache.sync("remote", [full], row.id);
  cache.setSkills(key, skills);
  cache.flush();
  const original = stored;
  stored = original.replace('"Fast"', "[]");
  expect(createThreadCache().hydrate("remote", row)).toBe(row);
  stored = original.replace('"commit"', "42");
  expect(createThreadCache().skills(key)).toBeUndefined();
  const blocked = () => {
    throw new Error("quota");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
  const memory = createThreadCache();
  memory.sync("remote", [full], row.id);
  memory.flush();
  expect(memory.hydrate("remote", row)).toEqual(full);
});

it("coalesces visits and settings without invalidating skills until they change or disappear", () => {
  const cache = createThreadCache();
  const other = { ...full, id: "other" };
  const threads = [full, other];
  const read = vi.fn();
  const dispose = createRoot((stop) => {
    createEffect(
      () => cache.skills(key),
      (skills) => {
        read(skills);
      },
    );
    return stop;
  });
  flush();
  cache.sync("remote", threads, row.id);
  cache.setSkills(key, skills);
  flush();
  cache.setSkills(key, [...skills]);
  flush();
  vi.advanceTimersByTime(200);
  cache.sync("remote", threads, other.id);
  cache.sync("remote", [{ ...full, currentModeId: "edit" }, other], row.id);
  expect(cache.hydrate("remote", row).currentModeId).toBe("edit");
  expect(read).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(249);
  expect(localStorage.setItem).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(localStorage.setItem).toHaveBeenCalledTimes(1);
  cache.sync("remote", [other], null);
  flush();
  expect(read).toHaveBeenLastCalledWith(undefined);
  dispose();
});

it("flushes pending writes once on hide and pagehide and ignores status-only updates", () => {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", new EventTarget());
  const cache = createThreadCache();
  cache.sync("remote", [full], row.id);
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(stored).toBe("");
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(createThreadCache().hydrate("remote", row)).toEqual(full);
  doc.hidden = false;
  cache.setSkills(key, skills);
  flush();
  window.dispatchEvent(new Event("pagehide"));
  expect(createThreadCache().skills(key)).toEqual(skills);
  cache.sync("remote", [{ ...full, title: "new title" }], row.id);
  vi.runAllTimers();
  expect(localStorage.setItem).toHaveBeenCalledTimes(2);
});

it("defers LRU-only order updates until hide and skips unchanged writes", () => {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", new EventTarget());
  const second = { ...full, id: "second" };
  const threads = [full, second];
  const cache = createThreadCache();
  cache.sync("remote", threads, row.id);
  cache.sync("remote", threads, second.id);
  vi.advanceTimersByTime(250);
  expect(localStorage.setItem).toHaveBeenCalledTimes(1);

  cache.sync("remote", threads, row.id);
  vi.advanceTimersByTime(10_000);
  expect(localStorage.setItem).toHaveBeenCalledTimes(1);

  cache.sync("remote", threads, second.id);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(localStorage.setItem).toHaveBeenCalledTimes(1);

  doc.hidden = false;
  cache.sync("remote", threads, row.id);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(localStorage.setItem).toHaveBeenCalledTimes(2);
});

it("deduplicates identical skill lists in v2 storage, preserves settings if skills corrupt, and reads legacy v1 arrays", () => {
  const second = { ...full, id: "second" };
  const secondKey = threadCacheKey("remote", second.id, second.provider);
  const cache = createThreadCache();
  cache.sync("remote", [full, second], row.id);
  cache.setSkills(key, skills);
  cache.sync("remote", [full, second], second.id);
  cache.setSkills(secondKey, [...skills]);
  cache.flush();

  const parsed = JSON.parse(stored) as {
    v: number;
    skills: unknown[];
    entries: Array<{ skillsIndex?: number }>;
  };
  expect(parsed.v).toBe(2);
  expect(parsed.skills).toHaveLength(1);
  expect(parsed.entries.map((entry) => entry.skillsIndex)).toEqual([0, 0]);

  const reloaded = createThreadCache();
  expect(reloaded.skills(key)).toEqual(skills);
  expect(reloaded.skills(secondKey)).toEqual(skills);

  stored = stored.replace('"commit"', "42");
  const partial = createThreadCache();
  expect(partial.skills(key)).toBeUndefined();
  expect(partial.hydrate("remote", row)).toEqual(full);

  stored = JSON.stringify([
    {
      hostId: "remote",
      threadId: row.id,
      harnessId: row.provider,
      settings: {
        capabilities: full.capabilities,
        availableModes: full.availableModes,
        currentModeId: full.currentModeId,
        controls: full.controls,
        options: full.options,
        runtimeInfo: full.runtimeInfo,
      },
      skills,
    },
  ]);
  const legacy = createThreadCache();
  expect(legacy.hydrate("remote", row)).toEqual(full);
  expect(legacy.skills(key)).toEqual(skills);
});
