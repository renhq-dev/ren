import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenToolContext } from "../tools.js";
import { createSidebarDelegation } from "./delegation.js";
import { createSidebarStore } from "./store.js";
import { createSidebarTools } from "./tools.js";

const tempDirs: string[] = [];

async function setup(initial?: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "ren-sidebar-tools-"));
  tempDirs.push(dir);
  const file = join(dir, "sidebar.json");
  if (initial !== undefined) {
    await writeFile(file, JSON.stringify(initial, null, 2), "utf8");
  }
  const store = createSidebarStore(file);
  const detach = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const delegation = createSidebarDelegation(store, dir, detach);
  const [getSidebar, organizeThread, manageFolder] = createSidebarTools(delegation.run);
  if (!getSidebar || !organizeThread || !manageFolder) throw new Error("Missing sidebar tools");
  const context: RenToolContext = {
    agentId: "self-thread",
    signal: new AbortController().signal,
  };
  const readRaw = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  return {
    file,
    delegation,
    store,
    getSidebar,
    organizeThread,
    manageFolder,
    context,
    detach,
    readRaw,
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const UI_EXTRAS = {
  sortMode: "recent",
  recentDestinations: [{ kind: "worktree", projectId: "p1", label: "ren" }],
  providerPrefs: { claude: { modelId: "opus" } },
  usagePins: ["claude"],
  usageUnpinned: ["openai"],
  usageOrder: ["claude", "openai"],
  usageHidden: ["gemini"],
  projectDefaults: { p1: { kind: "profile", profileId: "fast" } },
};

describe("ren-sidebar tools", () => {
  it("get_sidebar returns compact organization state without noisy UI prefs", async () => {
    const { getSidebar, context } = await setup({
      version: 1,
      rev: 3,
      folders: [{ id: "f1", name: "Active" }],
      agentFolders: { t1: "f1" },
      pinnedIds: ["t1"],
      unreadIds: ["t2"],
      ...UI_EXTRAS,
    });
    const res = await getSidebar.execute({}, context);
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual({
      rev: 3,
      folders: [{ id: "f1", name: "Active" }],
      agentFolders: { t1: "f1" },
      pinnedIds: ["t1"],
      unreadIds: ["t2"],
    });
    expect(res.text).not.toContain("recentDestinations");
    expect(res.text).not.toContain("providerPrefs");
  });

  it("manage_folder creates idempotently, renames with collision guard, deletes cascadingly, and preserves UI extras", async () => {
    const { manageFolder, context, readRaw } = await setup({
      version: 1,
      rev: 1,
      folders: [{ id: "f1", name: "Work" }],
      agentFolders: { t1: "f1" },
      pinnedIds: [],
      unreadIds: [],
      ...UI_EXTRAS,
    });

    const dup = await manageFolder.execute({ action: "create", name: "  work  " }, context);
    expect(dup.isError).toBeUndefined();
    expect(dup.structuredContent).toEqual({
      folder: { id: "f1", name: "Work" },
      created: false,
      rev: 1,
    });

    const created = await manageFolder.execute({ action: "create", name: "Acme" }, context);
    const acmeFolder = (created.structuredContent as { folder: { id: string; name: string } })
      .folder;
    expect(acmeFolder.id).toMatch(/^[0-9a-f-]{8}$/);
    expect(created.structuredContent).toEqual({ folder: acmeFolder, created: true, rev: 2 });

    const collision = await manageFolder.execute(
      { action: "rename", folder: "acme", name: "WORK" },
      context,
    );
    expect(collision.isError).toBe(true);
    expect(collision.text).toContain("already uses that name");

    const renamed = await manageFolder.execute(
      { action: "rename", folder: acmeFolder.id, name: "Infra" },
      context,
    );
    expect(renamed.structuredContent).toEqual({
      folder: { id: acmeFolder.id, name: "Infra" },
      renamed: true,
      rev: 3,
    });

    const tooLong = await manageFolder.execute({ action: "create", name: "x".repeat(49) }, context);
    expect(tooLong.isError).toBe(true);

    const deleted = await manageFolder.execute({ action: "delete", folder: "work" }, context);
    expect(deleted.structuredContent).toEqual({
      deleted: { id: "f1", name: "Work" },
      removedThreads: 1,
      rev: 4,
    });

    const raw = await readRaw();
    expect(raw.agentFolders).toEqual({});
    expect(raw.usageUnpinned).toEqual(UI_EXTRAS.usageUnpinned);
    expect(raw.providerPrefs).toEqual(UI_EXTRAS.providerPrefs);
    expect(raw.recentDestinations).toEqual(UI_EXTRAS.recentDestinations);
    expect(raw.sortMode).toBe(UI_EXTRAS.sortMode);
  });

  it("reports missing and ambiguous folder matches with available folder names and IDs", async () => {
    const { organizeThread, context } = await setup({
      version: 1,
      rev: 1,
      folders: [
        { id: "a", name: "Ops" },
        { id: "b", name: "ops" },
        { id: "c", name: "Design" },
      ],
      agentFolders: {},
      pinnedIds: [],
      unreadIds: [],
    });

    const ambiguous = await organizeThread.execute({ folder: "Ops" }, context);
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toContain("ambiguous");
    expect(ambiguous.text).toContain("Ops (a)");
    expect(ambiguous.text).toContain("ops (b)");
    expect(ambiguous.text).toContain("Design (c)");

    const missing = await organizeThread.execute({ folder: "Nope" }, context);
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("not found");
    expect(missing.text).toContain("Design (c)");
  });

  it("organize_thread defaults to agent.id, updates folder/pin/unread, avoids bumping rev on no-op, and accepts composite remote IDs", async () => {
    const { organizeThread, context, readRaw } = await setup({
      version: 1,
      rev: 2,
      folders: [{ id: "f1", name: "Focus" }],
      agentFolders: {},
      pinnedIds: [],
      unreadIds: [],
      ...UI_EXTRAS,
    });

    const empty = await organizeThread.execute({}, context);
    expect(empty.isError).toBe(true);

    const moved = await organizeThread.execute(
      { folder: "focus", pinned: true, unread: true },
      context,
    );
    expect(moved.structuredContent).toEqual({
      threadId: "self-thread",
      folder: { id: "f1", name: "Focus" },
      pinned: true,
      unread: true,
      detached: false,
      rev: 3,
    });

    const noop = await organizeThread.execute(
      { folder: "f1", pinned: true, unread: true },
      context,
    );
    expect(noop.structuredContent).toMatchObject({ rev: 3 });

    const remote = await organizeThread.execute(
      { threadId: "peer-1:abc", folder: "Focus", pinned: true },
      context,
    );
    expect(remote.structuredContent).toMatchObject({
      threadId: "peer-1:abc",
      folder: { id: "f1", name: "Focus" },
      pinned: true,
      rev: 4,
    });

    const inboxNull = await organizeThread.execute({ folder: null, unread: false }, context);
    expect(inboxNull.structuredContent).toEqual({
      threadId: "self-thread",
      folder: null,
      pinned: false,
      unread: false,
      detached: false,
      rev: 5,
    });

    const inboxEmpty = await organizeThread.execute(
      { threadId: "peer-1:abc", folder: "  ", pinned: false },
      context,
    );
    expect(inboxEmpty.structuredContent).toEqual({
      threadId: "peer-1:abc",
      folder: null,
      pinned: false,
      unread: false,
      detached: false,
      rev: 6,
    });

    const raw = await readRaw();
    expect(raw.usageUnpinned).toEqual(UI_EXTRAS.usageUnpinned);
    expect(raw.sortMode).toBe("recent");
  });

  it("organize_thread unpins a moved thread unless pinned is passed, and leaves the pin alone without a folder", async () => {
    const { organizeThread, context, store } = await setup({
      version: 1,
      rev: 1,
      folders: [{ id: "f1", name: "Focus" }],
      agentFolders: { home: "f1" },
      pinnedIds: ["home", "kept", "unread", "failed"],
      unreadIds: [],
    });

    const home = await organizeThread.execute({ threadId: "home", folder: "Focus" }, context);
    expect(home.structuredContent).toMatchObject({ folder: { id: "f1" }, pinned: false, rev: 2 });
    const kept = await organizeThread.execute(
      { threadId: "kept", folder: "Focus", pinned: true },
      context,
    );
    expect(kept.structuredContent).toMatchObject({ folder: { id: "f1" }, pinned: true, rev: 3 });
    const unread = await organizeThread.execute({ threadId: "unread", unread: true }, context);
    expect(unread.structuredContent).toMatchObject({ pinned: true, unread: true, rev: 4 });
    const failed = await organizeThread.execute({ threadId: "failed", folder: "Missing" }, context);
    expect(failed.isError).toBe(true);

    expect(await store.read()).toMatchObject({
      agentFolders: { home: "f1", kept: "f1" },
      pinnedIds: ["kept", "unread", "failed"],
    });
  });

  it("get_sidebar reports an error instead of empty state when sidebar.json is malformed", async () => {
    const { file, getSidebar, context } = await setup();
    await writeFile(file, "{ malformed", "utf8");
    const res = await getSidebar.execute({}, context);
    expect(res.isError).toBe(true);
    expect(res.text).toBeTruthy();
  });

  it("detach unpins by default for Inbox and folder targets, preserves explicit pinned: true, and rejects false and remote IDs", async () => {
    const { organizeThread, context, detach, store } = await setup({
      version: 1,
      rev: 1,
      folders: [
        { id: "f1", name: "ChildFolder" },
        { id: "f2", name: "Target" },
      ],
      agentFolders: { child1: "f1", child2: "f1", child3: "f1" },
      pinnedIds: ["child1", "child2", "child3"],
      unreadIds: [],
    });

    const falseDetach = await organizeThread.execute({ detach: false }, context);
    expect(falseDetach.isError).toBe(true);
    expect(detach).not.toHaveBeenCalled();

    const remoteDetach = await organizeThread.execute(
      { threadId: "peer:child1", detach: true },
      context,
    );
    expect(remoteDetach.isError).toBe(true);
    expect(remoteDetach.text).toBe("Cannot detach a remote thread from this host.");
    expect(detach).not.toHaveBeenCalled();

    const badFolderDetach = await organizeThread.execute(
      { threadId: "child1", detach: true, folder: "Missing" },
      context,
    );
    expect(badFolderDetach.isError).toBe(true);
    expect(detach).not.toHaveBeenCalled();

    const toInbox = await organizeThread.execute({ threadId: "child1", detach: true }, context);
    expect(detach).toHaveBeenCalledWith("child1");
    expect(detach).toHaveBeenCalledOnce();
    expect(toInbox.structuredContent).toEqual({
      threadId: "child1",
      folder: null,
      pinned: false,
      unread: false,
      detached: true,
      rev: 2,
    });

    const toFolder = await organizeThread.execute(
      { threadId: "child2", detach: true, folder: "Target" },
      context,
    );
    expect(toFolder.structuredContent).toEqual({
      threadId: "child2",
      folder: { id: "f2", name: "Target" },
      pinned: false,
      unread: false,
      detached: true,
      rev: 3,
    });

    const keepPinned = await organizeThread.execute(
      { threadId: "child3", detach: true, folder: "Target", pinned: true },
      context,
    );
    expect(keepPinned.structuredContent).toEqual({
      threadId: "child3",
      folder: { id: "f2", name: "Target" },
      pinned: true,
      unread: false,
      detached: true,
      rev: 4,
    });

    expect(await store.read()).toMatchObject({
      agentFolders: { child2: "f2", child3: "f2" },
      pinnedIds: ["child3"],
    });
  });

  it("checks the primary folder and detaches locally before sending a delegated move", async () => {
    const { delegation, organizeThread, context, detach } = await setup();
    const move = { threadId: "child", folder: "Work", detach: true };
    const folder = { id: "work", name: "Work" };
    const view = { rev: 1, folders: [folder], pinnedIds: [], unreadIds: [], agentFolders: {} };
    const caller = {};
    const changes: unknown[] = [];
    await delegation.attach("primary", {
      caller,
      signal: new AbortController().signal,
      async push({ requestId, operation }) {
        if (operation) changes.push(operation);
        const result = operation ? { error: "write failed" } : view;
        delegation.reply({ requestId, result }, caller);
      },
    });
    expect((await organizeThread.execute({ ...move, folder: "Missing" }, context)).isError).toBe(
      true,
    );
    expect(detach).not.toHaveBeenCalled();
    detach.mockRejectedValueOnce(new Error("missing child"));
    const refused = await organizeThread.execute(move, context);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("missing child");
    expect(changes).toEqual([]);
    const partial = await organizeThread.execute(move, context);
    expect(partial.isError).toBe(true);
    expect(partial.text).toMatch(/detached.*primary sidebar.*write failed/i);
    expect(changes).toEqual([expect.objectContaining({ threadId: "child", folder: "work" })]);
  });

  it("keeps the folder selected before detach when its name becomes ambiguous", async () => {
    const { organizeThread, context, detach, store } = await setup({
      folders: [{ id: "original", name: "Work" }],
    });
    detach.mockImplementationOnce(async () => {
      const state = await store.read();
      state.folders.push({ id: "other", name: "Work" });
      await store.save(state);
    });
    const result = await organizeThread.execute({ detach: true, folder: "Work" }, context);
    expect(result.structuredContent).toMatchObject({ detached: true, folder: { id: "original" } });
  });

  it("detach validates malformed sidebar.json before daemon calls, leaves sidebar.json alone on detach error, and reports partial success on persist failure", async () => {
    const { file, organizeThread, context, detach, store } = await setup({
      version: 1,
      rev: 1,
      folders: [],
      agentFolders: {},
      pinnedIds: [],
      unreadIds: [],
    });

    await writeFile(file, "{ broken", "utf8");
    const malformed = await organizeThread.execute({ threadId: "child1", detach: true }, context);
    expect(malformed.isError).toBe(true);
    expect(detach).not.toHaveBeenCalled();

    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        rev: 1,
        folders: [],
        agentFolders: {},
        pinnedIds: ["child1"],
        unreadIds: [],
      }),
      "utf8",
    );

    detach.mockRejectedValueOnce(new Error("daemon boom"));
    const refused = await organizeThread.execute({ threadId: "child1", detach: true }, context);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("daemon boom");
    expect(await store.read()).toMatchObject({ rev: 1, pinnedIds: ["child1"] });

    detach.mockImplementationOnce(async () => {
      await writeFile(file, "{ corrupted during detach", "utf8");
    });
    const partial = await organizeThread.execute({ threadId: "child1", detach: true }, context);
    expect(partial.isError).toBe(true);
    expect(partial.text).toContain("detached on the daemon");
    expect(partial.text).toContain("updating sidebar.json failed");
  });
});
