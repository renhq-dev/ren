import type { RenArchiveWarning } from "@ren/client";
import type { ConnectionState } from "@ren/client/internal/daemon-client";
import { describe, expect, it, vi } from "vitest";
import type { ArchiveConfirmRequest } from "./archiveWarnings";
import { archiveWorktreeIfEmpty, type WorktreeArchiveClient } from "./worktreeArchive";

type Status = "idle" | "closed" | "error" | "running" | "initializing";

interface FakeThread {
  workspaceId: string;
  status: Status;
  background?: boolean;
}

const connectionLost = new Error("Transport closed");

function fakeClient(
  threads: FakeThread[],
  terminalWorkspaceIds: string[] = [],
  hasMore = false,
  warnings: RenArchiveWarning[] = [],
) {
  const archive = vi.fn(async (_workspaceId: string, _options?: { force?: boolean }) => ({
    archivedAt: "2026-12-21T10:00:00.000Z",
    error: null,
  }));
  const list = vi.fn(
    async (options: { filter: { workspaceId: string; includeBackground?: boolean } }) => ({
      entries: threads
        .filter((thread) => thread.workspaceId === options.filter.workspaceId)
        .filter((thread) => options.filter.includeBackground || !thread.background)
        .map((thread) => ({ agent: { status: thread.status, background: thread.background } })),
      pageInfo: { hasMore },
    }),
  );
  const client = {
    agents: { list },
    terminals: {
      list: async (options: { workspaceId: string }) => ({
        entries: terminalWorkspaceIds.filter((id) => id === options.workspaceId),
      }),
    },
    archive,
    inspect: async (ids: readonly string[]) => ({
      results: ids.map((workspaceId) => ({ workspaceId, warnings })),
    }),
    isActive: async () => true,
    isConnectionLost: (err: unknown) => err === connectionLost,
  } as unknown as WorktreeArchiveClient;
  return { client, archive };
}

const guard = { name: "tidy", confirm: vi.fn(async () => true) };

async function archived(threads: FakeThread[], terminalWorkspaceIds: string[] = []) {
  const { client, archive } = fakeClient(threads, terminalWorkspaceIds);
  await archiveWorktreeIfEmpty(client, "ws-a", guard);
  return archive.mock.calls.length > 0;
}

describe("archiveWorktreeIfEmpty", () => {
  it("archives a workspace with no threads or terminals left, ignoring other workspaces", async () => {
    const { client, archive } = fakeClient([{ workspaceId: "ws-b", status: "running" }], ["ws-b"]);
    await archiveWorktreeIfEmpty(client, "ws-a", guard);
    expect(archive.mock.calls).toEqual([["ws-a"]]);
    expect(guard.confirm).not.toHaveBeenCalled();
  });

  it.each<Status>(["idle", "closed", "running", "error"])(
    "keeps a workspace with a visible %s thread",
    async (status) => {
      expect(await archived([{ workspaceId: "ws-a", status }])).toBe(false);
    },
  );

  it.each<Status>(["running", "initializing"])(
    "keeps a workspace with a %s background thread",
    async (status) => {
      expect(await archived([{ workspaceId: "ws-a", status, background: true }])).toBe(false);
    },
  );

  it.each<Status>(["idle", "closed", "error"])(
    "archives a workspace whose only background thread is %s",
    async (status) => {
      expect(await archived([{ workspaceId: "ws-a", status, background: true }])).toBe(true);
    },
  );

  it("keeps a workspace with a visible thread next to a finished background thread", async () => {
    expect(
      await archived([
        { workspaceId: "ws-a", status: "idle", background: true },
        { workspaceId: "ws-a", status: "idle" },
      ]),
    ).toBe(false);
  });

  it("keeps a workspace with a finished background thread and a live terminal", async () => {
    expect(
      await archived([{ workspaceId: "ws-a", status: "closed", background: true }], ["ws-a"]),
    ).toBe(false);
  });

  it("keeps a workspace whose thread list continues past the first page", async () => {
    const { client, archive } = fakeClient(
      [{ workspaceId: "ws-a", status: "idle", background: true }],
      [],
      true,
    );
    await archiveWorktreeIfEmpty(client, "ws-a", guard);
    expect(archive).not.toHaveBeenCalled();
  });

  it("keeps a workspace whose terminals archiving would kill", async () => {
    expect(await archived([], ["ws-a"])).toBe(false);
  });

  it.each([
    [
      "a thread",
      (threads: FakeThread[]) => threads.push({ workspaceId: "ws-a", status: "idle" }),
      () => {},
    ],
    ["a terminal", () => {}, (terminals: string[]) => terminals.push("ws-a")],
  ])(
    "never forces the archive when %s opens while the warning is up",
    async (_, addThread, addTerminal) => {
      const threads: FakeThread[] = [];
      const terminals: string[] = [];
      const dirty: RenArchiveWarning = {
        code: "worktree.uncommitted_changes",
        message: "",
        params: { files: 1 },
      };
      const { client, archive } = fakeClient(threads, terminals, false, [dirty]);
      const confirm = vi.fn(async (request: ArchiveConfirmRequest) => {
        addThread(threads);
        addTerminal(terminals);
        return "proceed" in request && (await request.proceed()).status === "archived";
      });
      await archiveWorktreeIfEmpty(client, "ws-a", { name: "tidy", confirm });
      expect(confirm).toHaveBeenCalledOnce();
      expect(archive).not.toHaveBeenCalled();
    },
  );

  it("forces the archive once confirmed when the worktree is still empty", async () => {
    const dirty: RenArchiveWarning = {
      code: "worktree.uncommitted_changes",
      message: "",
      params: { files: 1 },
    };
    const { client, archive } = fakeClient([], [], false, [dirty]);
    const confirm = vi.fn(
      async (request: ArchiveConfirmRequest) =>
        "proceed" in request && (await request.proceed()).status === "archived",
    );
    await archiveWorktreeIfEmpty(client, "ws-a", { name: "tidy", confirm });
    expect(archive.mock.calls).toEqual([["ws-a", { force: true }]]);
  });

  it("keeps a clean worktree when a thread is restored during inspection", async () => {
    const threads: FakeThread[] = [];
    const { client, archive } = fakeClient(threads);
    client.inspect = async (ids) => {
      threads.push({ workspaceId: "ws-a", status: "idle" });
      return { results: ids.map((workspaceId) => ({ workspaceId, warnings: [] })) };
    };
    await archiveWorktreeIfEmpty(client, "ws-a", guard);
    expect(archive).not.toHaveBeenCalled();
  });

  it("skips inspecting warnings and archiving once aborted", async () => {
    const controller = new AbortController();
    const { client, archive } = fakeClient([]);
    const confirm = vi.fn(async () => true);
    client.inspect = async (ids) => {
      controller.abort();
      return { results: ids.map((workspaceId) => ({ workspaceId, warnings: [] })) };
    };
    await archiveWorktreeIfEmpty(client, "ws-a", {
      name: "tidy",
      confirm,
      signal: controller.signal,
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it("skips the warning dialog when aborted while archive returns warnings", async () => {
    const controller = new AbortController();
    const dirty: RenArchiveWarning = {
      code: "worktree.uncommitted_changes",
      message: "",
      params: { files: 1 },
    };
    const { client } = fakeClient([]);
    const confirm = vi.fn(async () => true);
    client.archive = vi.fn(async () => {
      controller.abort();
      return { archivedAt: null, error: null, warnings: [dirty] };
    });
    await archiveWorktreeIfEmpty(client, "ws-a", {
      name: "tidy",
      confirm,
      signal: controller.signal,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  describe("when the connection drops while the host archives", () => {
    function droppingClient(threads: FakeThread[] = []) {
      const { client, archive } = fakeClient(threads);
      const listeners = new Set<(state: ConnectionState) => void>();
      client.subscribeConnectionStatus = (listener) => {
        listeners.add(listener);
        listener({ status: "disconnected" });
        return () => listeners.delete(listener);
      };
      archive.mockRejectedValueOnce(connectionLost);
      const emit = (state: ConnectionState) => listeners.forEach((listener) => listener(state));
      return { client, archive, listeners, emit };
    }

    it("leaves a worktree the host already archived alone, even when it still looks empty", async () => {
      const { client, archive, listeners, emit } = droppingClient();
      client.isActive = async () => false;
      const done = archiveWorktreeIfEmpty(client, "ws-a", guard);
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      emit({ status: "connected" });
      await done;
      expect(archive).toHaveBeenCalledOnce();
    });

    it("leaves the worktree alone when the host archives it while the retry inspects warnings", async () => {
      const { client, archive, listeners, emit } = droppingClient();
      let active = true;
      client.isActive = async () => active;
      const done = archiveWorktreeIfEmpty(client, "ws-a", guard);
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      client.inspect = async () => {
        active = false;
        return { results: [] };
      };
      emit({ status: "connected" });
      await done;
      expect(archive).toHaveBeenCalledOnce();
    });

    it("asks again when the host never archived the worktree", async () => {
      const { client, archive, listeners, emit } = droppingClient();
      const done = archiveWorktreeIfEmpty(client, "ws-a", guard);
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      emit({ status: "connecting", attempt: 1 });
      expect(archive).toHaveBeenCalledOnce();
      emit({ status: "connected" });
      await done;
      expect(archive.mock.calls).toEqual([["ws-a"], ["ws-a"]]);
      expect(listeners.size).toBe(0);
    });

    it("keeps the worktree when a thread was restored before the reconnect", async () => {
      const threads: FakeThread[] = [];
      const { client, archive, listeners, emit } = droppingClient(threads);
      const done = archiveWorktreeIfEmpty(client, "ws-a", guard);
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      threads.push({ workspaceId: "ws-a", status: "idle" });
      emit({ status: "connected" });
      await done;
      expect(archive).toHaveBeenCalledOnce();
    });

    it("releases a cancelled cleanup without waiting for the host to reconnect", async () => {
      const { client, archive, listeners } = droppingClient();
      const controller = new AbortController();
      const done = archiveWorktreeIfEmpty(client, "ws-a", { ...guard, signal: controller.signal });
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      controller.abort();
      await vi.waitFor(() => expect(listeners.size).toBe(0));
      await done;
      expect(archive).toHaveBeenCalledOnce();
    });

    it("stops waiting when the connection is disposed", async () => {
      const { client, archive, listeners, emit } = droppingClient();
      const done = archiveWorktreeIfEmpty(client, "ws-a", guard);
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      emit({ status: "disposed" });
      await done;
      expect(archive).toHaveBeenCalledOnce();
    });
  });

  it("still fails when the host reports an error", async () => {
    const { client, archive } = fakeClient([]);
    archive.mockRejectedValueOnce(new Error("Workspace not found"));
    await expect(archiveWorktreeIfEmpty(client, "ws-a", guard)).rejects.toThrow(
      "Workspace not found",
    );
  });
});
