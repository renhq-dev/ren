import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_STATE, normalizeSidebarState } from "@ren/protocol/ren/sidebar";
import { createSidebarStore } from "./store.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ren-sidebar-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("createSidebarStore", () => {
  it("starts from a valid empty skeleton when sidebar.json is missing or empty", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const store = createSidebarStore(file);
    expect(await store.read()).toEqual(DEFAULT_SIDEBAR_STATE);
    await writeFile(file, "   \n", "utf8");
    expect(await store.read()).toEqual(DEFAULT_SIDEBAR_STATE);
  });

  it("keeps the app's own fields, bumps rev, and writes atomically with 0600", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const extras = {
      sortMode: "recent",
      lastProvider: "claude",
      recentDestinations: [{ kind: "workspace", workspaceId: "ws-1", label: "ren" }],
      providerPrefs: { claude: { modelId: "opus", thinkingOptionId: "high" } },
      usagePins: ["claude"],
      usageUnpinned: ["codex"],
      usageOrder: ["claude", "codex"],
      usageHidden: ["gemini"],
      projectDefaults: { p1: { kind: "profile", profileId: "fast" } },
    };
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        rev: 4,
        folders: [{ id: "f1", name: "Work" }],
        agentFolders: { a1: "f1", orphan: "missing" },
        pinnedIds: ["a1", "a1", ""],
        unreadIds: ["a2", "a2"],
        ...extras,
        projectDefaults: { ...extras.projectDefaults, p2: { kind: "harness", provider: "claude" } },
      }),
      "utf8",
    );

    const store = createSidebarStore(file);
    await store.mutate((s) => {
      s.pinnedIds.push("a2");
      return { changed: true, result: undefined };
    });

    const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(written).toEqual({
      version: 1,
      rev: 5,
      folders: [{ id: "f1", name: "Work" }],
      agentFolders: { a1: "f1" },
      pinnedIds: ["a1", "a2"],
      unreadIds: ["a2"],
      ...extras,
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("skips writing and keeps rev unchanged when changed is false", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const raw = JSON.stringify({ version: 1, rev: 7, folders: [], sortMode: "name" });
    await writeFile(file, raw, "utf8");

    const store = createSidebarStore(file);
    const out = await store.mutate(() => ({ changed: false, result: "ok" }));
    expect(out).toBe("ok");
    expect(await readFile(file, "utf8")).toBe(raw);
  });

  it("ignores obsolete receipts and drops them on save", async () => {
    const file = join(await makeTempDir(), "sidebar.json");
    const store = createSidebarStore(file);
    const sidebarReceipts = { peer: { streamId: randomUUID(), seq: 2 } };
    await writeFile(file, JSON.stringify({ rev: 7, pinnedIds: ["thread"], sidebarReceipts }));
    const state = await store.read();
    expect(state).toMatchObject({ rev: 7, pinnedIds: ["thread"] });
    expect(state).not.toHaveProperty("sidebarReceipts");
    await store.save(state);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...state, rev: 8 });
  });

  it.each(["{", "null", "[]"])("does not overwrite malformed sidebar data %s", async (raw) => {
    const file = join(await makeTempDir(), "sidebar.json");
    const store = createSidebarStore(file);
    await writeFile(file, raw);
    await expect(store.save({ rev: 0 })).rejects.toThrow(/JSON/i);
    await expect(store.mutate(() => ({ result: null, changed: true }))).rejects.toThrow(/JSON/i);
    expect(await readFile(file, "utf8")).toBe(raw);
  });

  it("serializes concurrent mutations through the in-process promise chain and survives errors", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const store = createSidebarStore(file);

    const results = await Promise.allSettled([
      store.mutate(async (s) => {
        await new Promise((r) => setTimeout(r, 20));
        s.pinnedIds.push("t1");
        return { changed: true, result: "one" };
      }),
      store.mutate(async () => {
        throw new Error("boom");
      }),
      store.mutate(async (s) => {
        s.pinnedIds.push("t2");
        return { changed: true, result: "three" };
      }),
    ]);

    expect(results[0]).toEqual({ status: "fulfilled", value: "one" });
    expect(results[1].status).toBe("rejected");
    expect(results[2]).toEqual({ status: "fulfilled", value: "three" });
    expect(await store.read()).toMatchObject({
      rev: 2,
      pinnedIds: ["t1", "t2"],
    });
  });

  it.each(["{ broken", "[]", "null", "42", '"text"', "true"])(
    "refuses to clobber corrupt or non-object JSON across read, mutate, and save without stray temp files: %s",
    async (payload) => {
      const dir = await makeTempDir();
      const file = join(dir, "sidebar.json");
      await writeFile(file, payload, "utf8");
      const store = createSidebarStore(file);
      await expect(store.read()).rejects.toThrow(/JSON|object|Unexpected|property/i);
      await expect(store.mutate(() => ({ changed: true, result: null }))).rejects.toThrow(
        /JSON|object|Unexpected|property/i,
      );
      await expect(store.save({ rev: 0 })).rejects.toThrow(/JSON|object|Unexpected|property/i);
      expect(await readFile(file, "utf8")).toBe(payload);
      expect(await readdir(dir)).toEqual(["sidebar.json"]);
    },
  );

  it("rejects both stale and future revisions without clobbering disk or regressing subscriber rev", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const store = createSidebarStore(file);
    const seen: number[] = [];
    const unsubscribe = await store.subscribe((state) => seen.push(state.rev));

    const outcomes = await Promise.all([
      store.save({ rev: 0, pinnedIds: ["a1"], sortMode: "name" } as { rev: number }),
      store.save({ rev: 0, pinnedIds: ["a2"] } as { rev: number }),
      store.mutate((s) => {
        s.unreadIds.push("t1");
        return { changed: true, result: null };
      }),
    ]);
    expect(outcomes[0]).toMatchObject({ saved: true, state: { rev: 1, pinnedIds: ["a1"] } });
    expect(outcomes[1]).toMatchObject({ saved: false, state: { rev: 1, pinnedIds: ["a1"] } });
    expect(await store.read()).toMatchObject({
      rev: 2,
      pinnedIds: ["a1"],
      unreadIds: ["t1"],
      sortMode: "name",
    });

    const beforeConflict = await readFile(file, "utf8");
    const stale = await store.save({ rev: 1, pinnedIds: ["stale"] } as { rev: number });
    const future = await store.save({ rev: 99, pinnedIds: ["future"] } as { rev: number });
    expect(stale).toMatchObject({ saved: false, state: { rev: 2 } });
    expect(future).toMatchObject({ saved: false, state: { rev: 2 } });
    expect(await readFile(file, "utf8")).toBe(beforeConflict);
    expect(await readdir(dir)).toEqual(["sidebar.json"]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    unsubscribe();
    await store.save({ rev: 2, pinnedIds: ["after-unsub"] } as { rev: number });
    expect(seen).toEqual([0, 1, 2]);
    expect(await store.read()).toMatchObject({
      rev: 3,
      pinnedIds: ["after-unsub"],
    });
  });

  it("normalizes oversized payloads, invalid fields, and prototype keys cleanly on save and read", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const store = createSidebarStore(file);
    const payload = JSON.parse(
      JSON.stringify({
        rev: 0,
        folders: [
          { id: "f1", name: "x".repeat(120) },
          { id: "__proto__", name: "bad" },
          { id: "f2", name: "   " },
        ],
        agentFolders: {
          a1: "f1",
          orphan: "missing",
          constructor: "f1",
        },
        pinnedIds: ["a1", "a1", "", "   "],
        sortMode: "bogus",
        recentDestinations: Array.from({ length: 20 }, (_, i) => ({
          kind: "workspace",
          workspaceId: `ws-${i}`,
          label: `WS ${i}`,
        })),
        providerPrefs: Object.fromEntries(
          Array.from({ length: 24 }, (_, i) => [`p-${i}`, { modelId: `m-${i}` }]),
        ),
        usagePins: Array.from({ length: 80 }, (_, i) => `u-${i}`),
      }),
    ) as { rev: number };

    const res = await store.save(payload);
    expect(res.saved).toBe(true);
    expect(res.state.rev).toBe(1);
    expect(res.state.sortMode).toBe("attention");
    expect(res.state.folders).toEqual([{ id: "f1", name: "x".repeat(48) }]);
    expect(res.state.agentFolders).toEqual({ a1: "f1" });
    expect(res.state.pinnedIds).toEqual(["a1"]);
    expect(res.state.recentDestinations).toHaveLength(8);
    expect(Object.keys(res.state.providerPrefs)).toHaveLength(16);
    expect(res.state.usagePins).toHaveLength(64);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);

    const diskNormalized = normalizeSidebarState(JSON.parse(await readFile(file, "utf8")));
    expect(diskNormalized).toEqual(await store.read());
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["sidebar.json"]);
  });

  it("sends a subscriber the current state, then every saved change until it unsubscribes", async () => {
    const store = createSidebarStore(join(await makeTempDir(), "sidebar.json"));
    const revs: number[] = [];
    const unsubscribe = await store.subscribe((state) => revs.push(state.rev));
    await store.save({ rev: 0 });
    await store.mutate(() => ({ changed: true, result: null }));
    await store.mutate(() => ({ changed: false, result: null }));
    await store.save({ rev: 0 });
    unsubscribe();
    await store.save({ rev: 2 });
    expect(revs).toEqual([0, 1, 2]);
  });
});
