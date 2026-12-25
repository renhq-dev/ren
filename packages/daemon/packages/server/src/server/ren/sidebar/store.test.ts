import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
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
      projectDefaults: { p1: { kind: "harness", provider: "claude" } },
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

  it("refuses to clobber malformed non-empty JSON during mutate and throws on read", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    await writeFile(file, "{ broken", "utf8");
    const store = createSidebarStore(file);
    await expect(store.read()).rejects.toThrow(/JSON|property name|Unexpected/i);
    await expect(store.mutate(() => ({ changed: true, result: null }))).rejects.toThrow(
      /JSON|property name|Unexpected/i,
    );
    expect(await readFile(file, "utf8")).toBe("{ broken");
  });

  it("saves only a state that names the current revision, and hands back the newer one", async () => {
    const file = join(await makeTempDir(), "sidebar.json");
    const store = createSidebarStore(file);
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
