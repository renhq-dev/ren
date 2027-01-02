import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHookAgent, PluginServerContext } from "@ren/plugin/server";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contributeSidebar } from "./contribute.js";
import { createSidebarDelegation } from "./delegation.js";
import { createSidebarStore } from "./store.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ren-sidebar-contribute-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

type ArchiveHook = (
  event: { agent: PluginHookAgent; archivedAt: string },
  context: { ren: unknown },
) => Promise<void>;

function mountSidebar(dir: string) {
  const file = join(dir, "sidebar.json");
  const store = createSidebarStore(file);
  const delegation = createSidebarDelegation(
    store,
    dir,
    vi.fn(async () => undefined),
  );
  const hooks = new Map<string, ArchiveHook>();
  const removeHook = vi.fn(() => {
    hooks.delete("agent.archive.after");
  });
  const server = {
    handle: vi.fn(),
    addHook: vi.fn((name: string, handler: ArchiveHook) => {
      hooks.set(name, handler);
      return removeHook;
    }),
  } as unknown as PluginServerContext;
  const dispose = contributeSidebar(store, delegation)(server);
  const fireArchive = (agentId: string) =>
    hooks.get("agent.archive.after")?.(
      {
        agent: {
          id: agentId,
          workspaceId: "w1",
          parentAgentId: null,
          provider: "codex",
          cwd: "/repo",
          title: "archived thread",
          background: false,
          metadata: {},
        },
        archivedAt: "2027-01-02T01:00:00.000Z",
      },
      { ren: {} },
    );
  return { file, store, fireArchive, dispose, removeHook };
}

describe("contributeSidebar archive pruning", () => {
  it("prunes archived local thread IDs from agentFolders, pinnedIds, and unreadIds without touching other entries", async () => {
    const dir = await makeTempDir();
    const { file, store, fireArchive, dispose, removeHook } = mountSidebar(dir);
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        rev: 3,
        folders: [{ id: "f1", name: "Work" }],
        agentFolders: {
          t1: "f1",
          t2: "f1",
          "srv_peer:t1": "f1",
        },
        pinnedIds: ["t1", "t2", "srv_peer:t1"],
        unreadIds: ["t1", "t2", "srv_peer:t1"],
      }),
      "utf8",
    );

    const seen: SidebarState[] = [];
    const unsubscribe = await store.subscribe((state) => seen.push(state));
    await fireArchive("t1");
    unsubscribe();

    expect(await store.read()).toMatchObject({
      rev: 4,
      folders: [{ id: "f1", name: "Work" }],
      agentFolders: {
        t2: "f1",
        "srv_peer:t1": "f1",
      },
      pinnedIds: ["t2", "srv_peer:t1"],
      unreadIds: ["t2", "srv_peer:t1"],
    });
    expect(seen.map((state) => state.rev)).toEqual([3, 4]);

    const rawBeforeNoop = await readFile(file, "utf8");
    await fireArchive("untracked-thread");
    expect(await readFile(file, "utf8")).toBe(rawBeforeNoop);
    expect((await store.read()).rev).toBe(4);

    dispose();
    expect(removeHook).toHaveBeenCalledTimes(1);
    await fireArchive("t2");
    expect((await store.read()).pinnedIds).toEqual(["t2", "srv_peer:t1"]);
  });
});
