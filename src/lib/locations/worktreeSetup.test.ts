import { createEffect, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeWorktreeSetup } from "../daemon/clientSubscriptions";
import {
  cleanSetupLog,
  createWorktreeSetupStore,
  describeWorktreeSetup,
  type WorktreeSetupSnapshot,
} from "./worktreeSetup";
import { must } from "../../test/assert";

type Status = WorktreeSetupSnapshot["status"];
type CommandStatus = "running" | "completed" | "failed";

const command = (index: number, status: CommandStatus) => ({
  index,
  command: `step ${index}`,
  cwd: "/w",
  log: "",
  status,
  exitCode: status === "failed" ? 1 : null,
});

const snap = (
  status: Status,
  commands: ReturnType<typeof command>[] = [command(1, "completed")],
  extra: Partial<WorktreeSetupSnapshot> = {},
): WorktreeSetupSnapshot => ({
  status,
  detail: { type: "worktree_setup", worktreePath: "/w", branchName: "x", log: "", commands },
  error: null,
  ...extra,
});

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("describeWorktreeSetup", () => {
  const idle = { reran: false };

  it("stays silent for worktrees with nothing to report and persists completed setup with commands", () => {
    expect(describeWorktreeSetup(null, idle)).toBeNull();
    expect(describeWorktreeSetup(snap("completed", []), idle)).toBeNull();
    expect(describeWorktreeSetup(snap("running", []), idle)).toBeNull();
    expect(describeWorktreeSetup(snap("completed", [command(1, "completed")]), idle)).toMatchObject(
      {
        status: "completed",
        title: "Setup finished",
        canRun: false,
      },
    );
    expect(describeWorktreeSetup(snap("completed", [], { error: "warn" }), idle)).toMatchObject({
      status: "completed",
      error: "warn",
    });
  });

  it("names the command that is running or failed and only enables canRun for blocked", () => {
    const commands = [command(1, "completed"), command(2, "running")];
    expect(describeWorktreeSetup(snap("running", commands), idle)).toMatchObject({
      detail: "step 2",
      previewCommand: "step 2",
      badge: null,
      canRun: false,
    });
    const failed = snap("failed", [command(1, "completed"), command(2, "failed")]);
    expect(describeWorktreeSetup(failed, idle)).toMatchObject({
      title: "Worktree setup failed",
      badge: "Exit 1",
      compactBadge: "Exit 1",
      detail: "Stopped while running step 2.",
      previewCommand: "step 2",
      canRun: false,
    });
  });

  it("says whose code blocked setup with full fork repo + PR number and compact PR badge", () => {
    const blockedSource = {
      kind: "change_request",
      forge: "github",
      number: 3,
      headRepository: "fork/ren",
    } as const;
    expect(
      describeWorktreeSetup(snap("blocked", [command(1, "completed")], { blockedSource }), idle),
    ).toMatchObject({
      title: "Setup didn't run",
      badge: "fork/ren #3",
      compactBadge: "#3",
      detail: "Automatic setup doesn't run on external forks until you confirm.",
      previewCommand: "step 1",
      canRun: true,
    });
  });
});

describe("cleanSetupLog", () => {
  it("strips ANSI escape sequences and keeps the last state of each progress line", () => {
    expect(cleanSetupLog("\u001b[32m10%\r50%\r100%\u001b[0m\r\ndone\n")).toBe("100%\ndone");
    expect(cleanSetupLog(undefined)).toBe("");
  });
});

describe("observeWorktreeSetup", () => {
  type Daemon = Parameters<typeof observeWorktreeSetup>[0];
  const fakeDaemon = () => {
    let observer: {
      snapshot: (res: unknown) => void;
      update: (msg: unknown) => void;
      error?: (err: unknown) => void;
    } | null = null;
    const statusListeners = new Set<(state: { status: string }) => void>();
    const release = vi.fn(async () => {});
    const observe = vi.fn(() => ({
      subscribe: (next: typeof observer) => {
        observer = next;
        return () => {
          observer = null;
        };
      },
      release,
    }));
    const subscribeConnectionStatus = vi.fn((listener: (state: { status: string }) => void) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    });
    return {
      daemon: { observeWorkspaceSetup: observe, subscribeConnectionStatus } as unknown as Daemon,
      observe,
      release,
      send: () => observer,
      emitStatus: (status: string) => {
        for (const listener of statusListeners) listener({ status });
      },
    };
  };

  it("follows the snapshot with live progress for the same worktree only and renews after error without clearing state", () => {
    const fake = fakeDaemon();
    const seen: (Status | undefined)[] = [];
    const stop = observeWorktreeSetup(fake.daemon, "w1", (s) => seen.push(s?.status));
    fake.send()!.snapshot({ snapshot: null });
    const progress = (workspaceId: string, status: Status) =>
      fake.send()!.update({
        type: "workspace_setup_progress",
        payload: { workspaceId, ...snap(status) },
      });
    progress("w1", "running");
    progress("w2", "failed");
    progress("w1", "completed");
    expect(seen).toEqual([undefined, "running", "completed"]);
    expect(fake.observe).toHaveBeenCalledWith("w1");

    fake.send()!.error?.(new Error("dropped"));
    expect(seen).toEqual([undefined, "running", "completed"]);
    fake.emitStatus("connected");
    expect(fake.observe).toHaveBeenCalledTimes(2);
    fake.send()!.snapshot({ snapshot: snap("failed") });
    expect(seen).toEqual([undefined, "running", "completed", "failed"]);

    stop();
    expect(fake.release).toHaveBeenCalledTimes(2);
    expect(fake.send()).toBeNull();
  });
});

describe("createWorktreeSetupStore", () => {
  const setup = () =>
    createRoot((dispose) => {
      const [workspaceId, setWorkspaceId] = createSignal<string | null>("w1");
      const [epoch, setEpoch] = createSignal(1);
      const observers = new Map<string, (s: WorktreeSetupSnapshot | null) => void>();
      const runs: { resolve: () => void; reject: (err: Error) => void }[] = [];
      const client = {
        observeWorkspaceSetup: (id: string, next: (s: WorktreeSetupSnapshot | null) => void) => {
          observers.set(id, next);
          return () => void observers.delete(id);
        },
        runWorkspaceSetup: () =>
          new Promise<void>((resolve, reject) => runs.push({ resolve, reject })),
      };
      const store = createWorktreeSetupStore({
        client: () => client,
        clientEpoch: epoch,
        worktreeId: workspaceId,
      });
      return { store, observers, runs, setWorkspaceId, setEpoch, dispose };
    });
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });
  afterEach(() => ctx.dispose());
  const emit = (status: Status, commands?: ReturnType<typeof command>[]) =>
    ctx.observers.get("w1")!(snap(status, commands));

  it("drops the setup state and its observation when the thread changes worktree", () => {
    emit("failed");
    expect(ctx.store.state()?.status).toBe("failed");
    ctx.setWorkspaceId("w2");
    expect(ctx.store.state()).toBeNull();
    expect(ctx.store.folded()).toBe(false);
    expect([...ctx.observers.keys()]).toEqual(["w2"]);
  });

  it("folds a dismissed failure into a persistent row until setup runs again", () => {
    emit("failed");
    expect(ctx.store.folded()).toBe(false);
    ctx.store.dismiss();
    expect(ctx.store.state()?.status).toBe("failed");
    expect(ctx.store.folded()).toBe(true);

    ctx.setWorkspaceId("w2");
    ctx.setWorkspaceId("w1");
    emit("failed");
    expect(ctx.store.state()?.status).toBe("failed");
    expect(ctx.store.folded()).toBe(true);

    emit("running");
    expect(ctx.store.folded()).toBe(false);
    emit("failed");
    expect(ctx.store.state()?.status).toBe("failed");
    expect(ctx.store.folded()).toBe(false);
  });

  it("follows a blocked rerun through running to persistent completed state with commands, and hides empty completed", async () => {
    emit("blocked", []);
    ctx.store.dismiss();
    expect(ctx.store.folded()).toBe(true);

    void ctx.store.rerun();
    expect(ctx.store.starting()).toBe(true);
    expect(ctx.store.folded()).toBe(false);
    void ctx.store.rerun();
    expect(ctx.runs).toHaveLength(1);
    must(ctx.runs[0]).resolve();
    await settle();
    expect(ctx.store.starting()).toBe(false);

    emit("running", []);
    expect(ctx.store.state()?.status).toBe("running");

    emit("completed", [command(1, "completed")]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ctx.store.state()?.status).toBe("completed");

    emit("completed", []);
    expect(ctx.store.state()).toBeNull();
  });

  it("never shows one worktree's setup on another, even within the same update", () => {
    const seen: (string | null)[] = [];
    createRoot(() =>
      createEffect(() => {
        const status = ctx.store.state()?.status ?? null;
        seen.push(`${ctx.store.worktreeId()}:${status}`);
      }),
    );
    emit("failed");
    ctx.setWorkspaceId("w2");
    expect(seen).not.toContain("w2:failed");
  });

  it("keeps the blocked state beside the reason a run did not start", async () => {
    emit("blocked", []);
    void ctx.store.rerun();
    must(ctx.runs[0]).reject(new Error("ren didn't start setup."));
    await settle();
    expect(ctx.store.rerunError()).toBe("ren didn't start setup.");
    expect(ctx.store.starting()).toBe(false);
    expect(ctx.store.state()?.status).toBe("blocked");
  });

  it("ignores a rerun that fails after the thread changed worktree", async () => {
    emit("blocked", []);
    void ctx.store.rerun();
    ctx.setWorkspaceId("w2");
    must(ctx.runs[0]).reject(new Error("late"));
    await settle();
    expect(ctx.store.rerunError()).toBeNull();
    expect(ctx.store.starting()).toBe(false);
  });
});
