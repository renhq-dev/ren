import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import {
  addSidebarFolder,
  moveAndUnpinThread,
  setThreadPinned,
  landDetachedThread,
  setThreadUnread,
} from "../sidebar/sidebar";
import { createThreadActionHandlers } from "./threadActionHandlers";
import { createThreadActionState } from "./threadActions";

function setup(
  pending: string[] = [],
  folders: SidebarState["folders"] = [],
  initial: Partial<SidebarState> = {},
) {
  let state: SidebarState = { ...DEFAULT_SIDEBAR_STATE, folders, ...initial };
  let pendingFolders: Record<string, string> = {};
  const events: string[] = [];
  const spies = {
    movePendingToFolder: vi.fn(),
    dismissFailed: vi.fn(),
    expandFolder: vi.fn((id: string) => void events.push(`expand ${id}`)),
    expandSection: vi.fn((section: string) => void events.push(`open ${section}`)),
    clearThreadAttention: vi.fn(async () => {}),
    detachThread: vi.fn(async () => {}),
    archiveThread: vi.fn(async () => {}),
    forkThread: vi.fn(async () => {}),
    reloadThread: vi.fn(async () => {}),
  };
  const actions = createThreadActionHandlers({
    daemon: { ...spies, renameThread: async () => {}, connState: () => "connected" },
    sidebar: {
      state: () => state,
      createFolder: (name, options) => {
        const trimmed = name.trim().slice(0, 48);
        if (!trimmed) return null;
        const id = options?.id ?? crypto.randomUUID().slice(0, 8);
        const { state: next, folder } = addSidebarFolder(state, trimmed, id);
        state =
          folder && options?.moveThreadId
            ? moveAndUnpinThread(next, options.moveThreadId, folder.id)
            : next;
        events.push("mutate");
        return id;
      },
      moveAndUnpinThread: (threadId, folderId) => {
        state = moveAndUnpinThread(state, threadId, folderId);
        events.push("mutate");
      },
      landDetachedThread: (threadId) => {
        state = landDetachedThread(state, threadId);
        events.push("mutate");
      },
      setThreadPinned: (threadId, pinned) => {
        state = setThreadPinned(state, threadId, pinned);
        events.push("mutate");
      },
      setThreadUnread: (threadId, unread) => {
        state = setThreadUnread(state, threadId, unread);
        events.push("mutate");
      },
      expandFolder: spies.expandFolder,
      expandSection: spies.expandSection,
    },
    newThread: {
      ...spies,
      pendingThreadIds: () => new Set(pending),
      effectiveSidebarState: () => ({
        ...state,
        agentFolders: { ...state.agentFolders, ...pendingFolders },
      }),
    },
    actionState: createThreadActionState(),
    forkThread: spies.forkThread,
    reloadThread: spies.reloadThread,
  });
  return {
    ...spies,
    ...actions,
    events,
    state: () => state,
    setPendingFolders: (next: Record<string, string>) => {
      pendingFolders = next;
    },
  };
}

describe("createThreadActionHandlers", () => {
  beforeEach(() => vi.stubGlobal("crypto", { randomUUID: () => "folder01-0000" }));
  afterEach(() => vi.unstubAllGlobals());

  it("runs list changes inside the registered flip and still works without one", () => {
    const ctx = setup();
    ctx.registerSidebarFlip((mutate) => {
      ctx.events.push("capture");
      const result = mutate();
      ctx.events.push("play");
      return result;
    });
    ctx.handlers.togglePin("a");
    expect([ctx.state().pinnedIds, ctx.events]).toEqual([
      ["a"],
      ["capture", "mutate", "open pinned", "play"],
    ]);
    ctx.registerSidebarFlip(null);
    ctx.handlers.togglePin("a");
    expect([ctx.state().pinnedIds, ctx.events.slice(4)]).toEqual([[], ["mutate", "open inbox"]]);
  });

  it("moves listed threads in the sidebar and pending ones through the draft store", () => {
    const ctx = setup(["draft"], [{ id: "f1", name: "Work" }]);
    ctx.handlers.moveToFolder("a", "f1");
    expect(ctx.state().agentFolders).toEqual({ a: "f1" });
    ctx.handlers.moveToFolder("draft", "f1");
    ctx.handlers.moveToFolder("a", null);
    expect(ctx.state().agentFolders).toEqual({});
    expect(ctx.movePendingToFolder.mock.calls).toEqual([["draft", "f1"]]);
    expect(ctx.expandFolder.mock.calls).toEqual([["f1"], ["f1"]]);
  });

  it.each([
    ["another folder", "f2", { a: "f2" }],
    ["its remembered folder", "f1", { a: "f1" }],
    ["Inbox", null, {}],
  ])("unpins a pinned thread moved to %s inside one flip", (_target, folderId, agentFolders) => {
    const ctx = setup(
      [],
      [
        { id: "f1", name: "Work" },
        { id: "f2", name: "Personal" },
      ],
      {
        pinnedIds: ["a", "b"],
        agentFolders: { a: "f1" },
      },
    );
    ctx.registerSidebarFlip((mutate) => {
      ctx.events.push("capture");
      const result = mutate();
      ctx.events.push("play");
      return result;
    });
    ctx.handlers.moveToFolder("a", folderId);
    expect([ctx.state().pinnedIds, ctx.state().agentFolders]).toEqual([["b"], agentFolders]);
    expect(ctx.events).toEqual([
      "capture",
      "mutate",
      folderId ? `expand ${folderId}` : "open inbox",
      "play",
    ]);
  });

  it("unpins a pinned thread moved to a new folder, and a pending one moved anywhere", () => {
    const ctx = setup(["draft"], [], { pinnedIds: ["a", "draft"] });
    ctx.handlers.createFolder("Work", "a");
    expect([ctx.state().pinnedIds, ctx.state().agentFolders]).toEqual([
      ["draft"],
      { a: "folder01" },
    ]);
    ctx.handlers.moveToFolder("draft", null);
    expect(ctx.state().pinnedIds).toEqual([]);
    expect(ctx.movePendingToFolder.mock.calls).toEqual([["draft", null]]);
    expect(ctx.events.at(-1)).toBe("open inbox");
  });

  it("keeps the folder while pinned and expands it inside the flip on unpin", () => {
    const ctx = setup(["draft"], [{ id: "f1", name: "Work" }], { agentFolders: { a: "f1" } });
    ctx.registerSidebarFlip((mutate) => {
      const result = mutate();
      ctx.events.push("play");
      return result;
    });
    ctx.handlers.togglePin("a");
    expect([ctx.state().pinnedIds, ctx.state().agentFolders, ctx.events]).toEqual([
      ["a"],
      { a: "f1" },
      ["mutate", "open pinned", "play"],
    ]);
    ctx.handlers.togglePin("a");
    expect([ctx.state().pinnedIds, ctx.state().agentFolders]).toEqual([[], { a: "f1" }]);
    expect(ctx.events.slice(3)).toEqual(["mutate", "expand f1", "play"]);

    ctx.setPendingFolders({ draft: "f1" });
    ctx.handlers.togglePin("draft");
    ctx.handlers.togglePin("draft");
    expect(ctx.expandFolder.mock.calls).toEqual([["f1"], ["f1"]]);
  });

  it("creates a folder around a listed thread, a pending thread, or nothing", () => {
    const listed = setup();
    listed.handlers.createFolder("Work", "a");
    expect([listed.state().folders, listed.state().agentFolders]).toEqual([
      [{ id: "folder01", name: "Work" }],
      { a: "folder01" },
    ]);

    const pending = setup(["draft"]);
    pending.handlers.createFolder("Work", "draft");
    expect(pending.state().agentFolders).toEqual({});
    expect(pending.movePendingToFolder.mock.calls).toEqual([["draft", "folder01"]]);
    expect(pending.expandFolder).toHaveBeenCalledTimes(1);

    const empty = setup();
    empty.registerSidebarFlip(() => {
      throw new Error("no rows move");
    });
    empty.handlers.createFolder("Work");
    expect(empty.events).toEqual(["mutate", "expand folder01"]);
  });

  it("clears attention only when marking read", () => {
    const ctx = setup();
    ctx.handlers.setUnread("a", true);
    expect([ctx.state().unreadIds, ctx.clearThreadAttention.mock.calls]).toEqual([["a"], []]);
    ctx.handlers.setUnread("a", false);
    expect([ctx.state().unreadIds, ctx.clearThreadAttention.mock.calls]).toEqual([[], [["a"]]]);
  });

  it("dismisses a pending thread instead of archiving it, and lands a detached one at the root", async () => {
    const ctx = setup(["draft"], [{ id: "f1", name: "Work" }]);
    await ctx.handlers.runPower("draft", "archive");
    await ctx.handlers.runPower("a", "archive");
    expect([ctx.dismissFailed.mock.calls, ctx.archiveThread.mock.calls]).toEqual([
      [["draft"]],
      [["a"]],
    ]);
    ctx.archiveThread.mockRejectedValueOnce(new Error("offline"));
    expect(await ctx.handlers.runPower("b", "archive")).toBe(false);

    ctx.handlers.moveToFolder("a", "f1");
    ctx.handlers.togglePin("a");
    expect([ctx.state().pinnedIds, ctx.state().agentFolders]).toEqual([["a"], { a: "f1" }]);
    await ctx.handlers.runPower("a", "detach");
    expect([ctx.state().pinnedIds, ctx.state().agentFolders, ctx.events.at(-1)]).toEqual([
      [],
      {},
      "open inbox",
    ]);

    ctx.detachThread.mockRejectedValueOnce(new Error("offline"));
    ctx.handlers.togglePin("a");
    expect(await ctx.handlers.runPower("a", "detach")).toBe(false);
    expect(ctx.state().pinnedIds).toEqual(["a"]);
  });
});
