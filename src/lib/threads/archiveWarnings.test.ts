import { ProjectRemoveBlockedError } from "@ren/client/internal/daemon-client";
import type { RenArchiveWarning } from "@ren/client";
import { describe, expect, it, vi } from "vitest";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import {
  archiveWorktreeSafely,
  removeProjectSafely,
  runningThreadArchiveRequest,
  toArchiveWarningLines,
  type ArchiveConfirmRequest,
  type ArchiveWarningRequest,
  type SafeArchiveClient,
  type SafeArchiveResult,
} from "./archiveWarnings";
import { must } from "../../test/assert";

const DIRTY: RenArchiveWarning = {
  code: "worktree.uncommitted_changes",
  message: "3 files have uncommitted changes that will be deleted.",
  params: { files: 3, additions: 48, deletions: 12 },
};
const RUNNING: RenArchiveWarning = {
  code: "agents.running",
  message: "2 agents are still running and will be stopped.",
  params: { count: 2 },
};

const archived = (overrides: Partial<SafeArchiveResult> = {}): SafeArchiveResult => ({
  archivedAt: "2026-12-21T10:00:00.000Z",
  error: null,
  ...overrides,
});

function fakeClient(options: {
  inspect?: readonly RenArchiveWarning[] | Error;
  archive?: SafeArchiveResult[];
}) {
  const results = [...(options.archive ?? [])];
  const inspect = vi.fn<SafeArchiveClient["inspect"]>(async (ids) => {
    if (options.inspect instanceof Error) throw options.inspect;
    return {
      results: ids.map((workspaceId) => ({
        workspaceId,
        warnings: [...((options.inspect as RenArchiveWarning[] | undefined) ?? [])],
      })),
    };
  });
  const archive = vi.fn<SafeArchiveClient["archive"]>(async () => results.shift() ?? archived());
  return { client: { inspect, archive }, inspect, archive };
}

function warningRequest(request: ArchiveConfirmRequest | undefined): ArchiveWarningRequest {
  if (!request || !("proceed" in request)) throw new Error("Expected a warning request");
  return request;
}

const accept = vi.fn(
  async (request: ArchiveConfirmRequest) =>
    (await warningRequest(request).proceed()).status === "archived",
);

describe("archiveWorktreeSafely", () => {
  it("archives a clean worktree right away without asking", async () => {
    const { client, archive } = fakeClient({});
    const confirm = vi.fn(accept);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "tidy", confirm }),
    ).resolves.toBe("archived");
    expect(confirm).not.toHaveBeenCalled();
    expect(archive.mock.calls).toEqual([["ws-a"]]);
  });

  it("asks with the inspected warnings and archives only with force once confirmed", async () => {
    const { client, archive } = fakeClient({ inspect: [DIRTY, RUNNING] });
    const confirm = vi.fn(accept);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "retune", confirm }),
    ).resolves.toBe("archived");
    expect(confirm).toHaveBeenCalledOnce();
    const request = warningRequest(must(confirm.mock.calls[0])[0]);
    expect(request).toMatchObject({ action: "archive", name: "retune" });
    expect(request.groups.flatMap((g) => g.lines.map((l) => l.text))).toEqual([
      "3 files have uncommitted changes that will be deleted.",
      "2 threads are still running and will be stopped.",
    ]);
    expect(archive.mock.calls).toEqual([["ws-a", { force: true }]]);
  });

  it("keeps the worktree untouched when the warning is canceled", async () => {
    const { client, archive } = fakeClient({ inspect: [DIRTY] });
    const confirm = vi.fn(async () => false);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "retune", confirm }),
    ).resolves.toBe("kept");
    expect(archive).not.toHaveBeenCalled();
  });

  it("surfaces warnings the archive itself reports after a clean inspect", async () => {
    const { client, archive } = fakeClient({
      archive: [archived({ archivedAt: null, error: "1 file", warnings: [DIRTY] })],
    });
    const confirm = vi.fn(accept);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "retune", confirm }),
    ).resolves.toBe("archived");
    expect(must(warningRequest(must(confirm.mock.calls[0])[0]).groups[0]).lines[0]).toMatchObject({
      additions: 48,
      deletions: 12,
    });
    expect(archive.mock.calls).toEqual([["ws-a"], ["ws-a", { force: true }]]);
  });

  it("falls back to the archive's own checks when the host can't inspect", async () => {
    const { client, archive } = fakeClient({
      inspect: new Error("Update the host to inspect workspace archive warnings"),
    });
    const confirm = vi.fn(accept);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "tidy", confirm }),
    ).resolves.toBe("archived");
    expect(confirm).not.toHaveBeenCalled();
    expect(archive.mock.calls).toEqual([["ws-a"]]);
  });

  it("rejects the confirmed action when the forced archive fails, so the dialog can show it", async () => {
    const { client } = fakeClient({
      inspect: [DIRTY],
      archive: [archived({ archivedAt: null, error: "Teardown failed" })],
    });
    const confirm = vi.fn(async (request: ArchiveConfirmRequest) => {
      await expect(warningRequest(request).proceed()).rejects.toThrow("Teardown failed");
      return false;
    });
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "retune", confirm }),
    ).resolves.toBe("kept");
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("reports a directory the forced archive left behind instead of hiding it", async () => {
    const leftBehind = {
      path: "/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/retune",
      reason: "EBUSY",
    };
    const { client } = fakeClient({
      inspect: [DIRTY],
      archive: [archived({ directoryLeftBehind: leftBehind })],
    });
    const results: unknown[] = [];
    const confirm = vi.fn(async (request: ArchiveConfirmRequest) => {
      results.push(await warningRequest(request).proceed());
      return true;
    });
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "retune", confirm }),
    ).resolves.toBe("archived");
    expect(results).toEqual([{ status: "archived", leftBehind }]);
  });

  it("shows the directory a clean archive left behind without asking to confirm", async () => {
    const leftBehind = {
      path: "/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/tidy",
      reason: "EBUSY",
    };
    const { client, archive } = fakeClient({
      archive: [archived({ directoryLeftBehind: leftBehind })],
    });
    const confirm = vi.fn(async (_request: ArchiveConfirmRequest) => true);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "tidy", confirm }),
    ).resolves.toBe("archived");
    expect(confirm.mock.calls).toEqual([[{ action: "archive", name: "tidy", leftBehind }]]);
    expect(archive.mock.calls).toEqual([["ws-a"]]);
  });

  it("skips the forced archive when the recheck finds the worktree in use again", async () => {
    const { client, archive } = fakeClient({ inspect: [DIRTY] });
    const results: unknown[] = [];
    const confirm = vi.fn(async (request: ArchiveConfirmRequest) => {
      const result = await warningRequest(request).proceed();
      results.push(result);
      return result.status === "archived";
    });
    const canArchive = vi.fn(async () => false).mockResolvedValueOnce(true);
    await expect(
      archiveWorktreeSafely({ client, worktreeId: "ws-a", name: "retune", confirm, canArchive }),
    ).resolves.toBe("kept");
    expect(canArchive).toHaveBeenCalledTimes(2);
    expect(results).toEqual([{ status: "kept" }]);
    expect(archive).not.toHaveBeenCalled();
  });
});

describe("removeProjectSafely", () => {
  const blockedError = () =>
    new ProjectRemoveBlockedError("Project removal blocked", {
      projectId: "ren",
      removedWorkspaceIds: [],
      blocked: [
        { workspaceId: "ws-a", warnings: [DIRTY] },
        {
          workspaceId: "ws-gone",
          warnings: [{ code: "directory.not_empty", message: "x", params: { entries: 1 } }],
        },
      ],
    });

  it("removes a project with nothing to lose in one call", async () => {
    const remove = vi.fn(async () => {});
    const confirm = vi.fn(accept);
    await expect(
      removeProjectSafely({ remove, name: "ren", worktreeName: () => null, confirm }),
    ).resolves.toBe("archived");
    expect(remove.mock.calls).toEqual([[{ force: false }]]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists blocked worktrees by name and forces removal once confirmed", async () => {
    const remove = vi.fn(async (options: { force: boolean }) => {
      if (!options.force) throw blockedError();
    });
    const confirm = vi.fn(accept);
    const workspaceName = (id: string) => (id === "ws-a" ? "retune" : null);
    const returnFocus = () => null;
    await expect(
      removeProjectSafely({
        remove,
        name: "ren",
        worktreeName: workspaceName,
        confirm,
        returnFocus,
      }),
    ).resolves.toBe("archived");
    const request = warningRequest(must(confirm.mock.calls[0])[0]);
    expect(request.action).toBe("remove");
    expect(request.returnFocus).toBe(returnFocus);
    expect(request.groups.map((g) => [g.title, g.lines.map((l) => l.text)])).toEqual([
      ["retune", ["3 files have uncommitted changes that will be deleted."]],
      [null, ["Its directory has 1 item that will be permanently deleted."]],
    ]);
    expect(remove.mock.calls).toEqual([[{ force: false }], [{ force: true }]]);
  });

  it("keeps the project when the warning is canceled and rethrows other failures", async () => {
    const remove = vi.fn(async (options: { force: boolean }) => {
      if (!options.force) throw blockedError();
    });
    await expect(
      removeProjectSafely({
        remove,
        name: "ren",
        worktreeName: () => null,
        confirm: async () => false,
      }),
    ).resolves.toBe("kept");
    expect(remove.mock.calls).toEqual([[{ force: false }]]);

    const failing = vi.fn(async () => {
      throw Object.assign(new Error("Host is offline."), { blocked: ["unrelated"] });
    });
    await expect(
      removeProjectSafely({
        remove: failing,
        name: "ren",
        worktreeName: () => null,
        confirm: accept,
      }),
    ).rejects.toThrow("Host is offline.");
  });
});

describe("toArchiveWarningLines", () => {
  it("words built-in warnings in ren's vocabulary and keeps plugin text with its source", () => {
    expect(
      toArchiveWarningLines([
        {
          code: "agents.running",
          message: "1 agent is still running and will be stopped.",
          params: { count: 1 },
        },
        { code: "directory.not_empty", message: "x", params: { entries: 4 } },
        { code: "agents.running", message: "Raw daemon text.", params: {} },
        { message: "  Open pull request.  ", plugin: { id: "pr", name: "PR guard" } },
        { message: "   " },
      ]).map(({ text, source }) => [text, source]),
    ).toEqual([
      ["1 thread is still running and will be stopped.", null],
      ["Its directory has 4 items that will be permanently deleted.", null],
      ["Raw daemon text.", null],
      ["Open pull request.", "PR guard"],
    ]);

    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    expect(
      toArchiveWarningLines(
        [
          { code: "agents.running", message: "x", params: { count: 0 } },
          { code: "worktree.uncommitted_changes", message: "x", params: { files: 1_000_000 } },
        ],
        pseudo,
      ).map((line) => line.text),
    ).toEqual([
      pseudo.t("threads.archiveWarning.threadsRunning", { count: 0 }),
      pseudo.t("threads.archiveWarning.uncommittedChanges", { count: 1_000_000 }),
    ]);
    expect(
      runningThreadArchiveRequest({
        name: "t1",
        archive: async () => true,
        translator: pseudo,
      }).groups[0]?.lines[0]?.text,
    ).toBe(pseudo.t("threads.archiveWarning.thisThreadRunning"));
  });
});
