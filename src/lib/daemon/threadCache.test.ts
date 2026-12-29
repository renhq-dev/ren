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
  stored = "";
  vi.stubGlobal("localStorage", {
    getItem: () => stored,
    setItem: (_: string, item: string) => {
      stored = item;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("hydrates compact rows by host and harness and replaces all settings on a fresh snapshot", () => {
  const cache = createThreadCache();
  cache.sync("remote", [full], row.id);
  cache.setSkills(key, skills);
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
  const reload = createThreadCache();
  expect(reload.hydrate("remote", row)).toBe(row);
  expect(reload.skills(key)).toBeUndefined();
});

it("evicts the least recently visited thread across reloads", () => {
  const cache = createThreadCache();
  const threads = Array.from({ length: 33 }, (_, i) => ({ ...full, id: String(i) }));
  for (const thread of threads.slice(0, 32)) cache.sync("local", threads, thread.id);
  cache.sync("local", threads, "0");
  createThreadCache().sync("local", threads, "32");
  const reload = createThreadCache();
  expect(reload.hydrate("local", makeThread("0")).currentModeId).toBe("plan");
  expect(reload.hydrate("local", makeThread("1")).currentModeId).toBeUndefined();
});

it("ignores corrupt nested data and keeps working when storage is blocked", () => {
  stored = "{";
  const cache = createThreadCache();
  cache.sync("remote", [full], row.id);
  cache.setSkills(key, skills);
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
  expect(memory.hydrate("remote", row)).toEqual(full);
});
