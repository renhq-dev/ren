import { createEffect, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeWorktreeSetup } from "../daemon/clientSubscriptions";
import {
  cleanSetupLog,
  createWorktreeSetupStore,
  describeWorktreeSetup,
  FINISHED_LINGER_MS,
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

  it("stays silent for worktrees with nothing to report", () => {
    expect(describeWorktreeSetup(null, idle)).toBeNull();
    expect(describeWorktreeSetup(snap("completed"), idle)).toBeNull();
    expect(describeWorktreeSetup(snap("running", []), idle)).toBeNull();
  });

  it("names the command that is running or failed", () => {
    const commands = [command(1, "completed"), command(2, "running")];
    expect(describeWorktreeSetup(snap("running", commands), idle)).toMatchObject({
      detail: "step 2",
      badge: null,
      rerunLabel: null,
    });
    const failed = snap("failed", [command(1, "completed"), command(2, "failed")]);
    expect(describeWorktreeSetup(failed, idle)).toMatchObject({
      title: "Worktree setup failed",
      badge: "Exit 1",
      detail: "Stopped while running step 2.",
      rerunLabel: "Rerun setup",
    });
  });

  it("says whose code blocked setup with fork repo and PR number", () => {
    const blockedSource = {
      kind: "change_request",
      forge: "github",
      number: 3,
      headRepository: "fork/ren",
    } as const;
    expect(describeWorktreeSetup(snap("blocked", [], { blockedSource }), idle)).toMatchObject({
      title: "Setup didn't run",
      badge: "fork/ren #3",
      detail: "Automatic setup doesn't run on external forks until you confirm.",
      rerunLabel: "Run setup",
    });
  });
});

describe("cleanSetupLog", () => {
  it("keeps the last state of each progress line", () => {
    expect(cleanSetupLog("10%\r50%\r100%\r\ndone\n")).toBe("100%\ndone");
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

  it("drops the banner and its observation when the thread changes worktree", () => {
    emit("failed");
    ctx.store.setExpanded(true);
    expect(ctx.store.banner()?.status).toBe("failed");
    ctx.setWorkspaceId("w2");
    expect(ctx.store.banner()).toBeNull();
    expect(ctx.store.expanded()).toBe(false);
    expect([...ctx.observers.keys()]).toEqual(["w2"]);
  });

  it("keeps a dismissed failure hidden until setup runs again", () => {
    emit("failed");
    ctx.store.dismiss();
    expect(ctx.store.banner()).toBeNull();
    ctx.setWorkspaceId("w2");
    ctx.setWorkspaceId("w1");
    emit("failed");
    expect(ctx.store.banner()).toBeNull();
    emit("running");
    emit("failed");
    expect(ctx.store.banner()?.status).toBe("failed");
  });

  it("follows a rerun to the end, then leaves unless its log is open", async () => {
    emit("blocked", []);
    void ctx.store.rerun();
    expect(ctx.store.starting()).toBe(true);
    void ctx.store.rerun();
    expect(ctx.runs).toHaveLength(1);
    must(ctx.runs[0]).resolve();
    await settle();
    expect(ctx.store.starting()).toBe(false);
    emit("running", []);
    expect(ctx.store.banner()?.status).toBe("running");
    emit("completed");
    ctx.store.setExpanded(true);
    await vi.advanceTimersByTimeAsync(FINISHED_LINGER_MS * 2);
    expect(ctx.store.banner()?.status).toBe("completed");
    ctx.store.setExpanded(false);
    await vi.advanceTimersByTimeAsync(FINISHED_LINGER_MS);
    expect(ctx.store.banner()).toBeNull();
  });

  it("has no log to show once a rerun starts without commands", async () => {
    emit("failed");
    ctx.store.setExpanded(true);
    expect(ctx.store.expanded()).toBe(true);
    void ctx.store.rerun();
    must(ctx.runs[0]).resolve();
    await settle();
    emit("running", []);
    expect(ctx.store.expanded()).toBe(false);
    emit("running", [command(1, "running")]);
    expect(ctx.store.expanded()).toBe(false);
    emit("completed", []);
    await vi.advanceTimersByTimeAsync(FINISHED_LINGER_MS);
    expect(ctx.store.banner()).toBeNull();
  });

  it("never shows one worktree's setup on another, even within the same update", () => {
    const seen: (string | null)[] = [];
    createRoot(() =>
      createEffect(() => {
        const status = ctx.store.banner()?.status ?? null;
        seen.push(`${ctx.store.worktreeId()}:${status}`);
      }),
    );
    emit("failed");
    ctx.setWorkspaceId("w2");
    expect(seen).not.toContain("w2:failed");
  });

  it("keeps the failure beside the reason a rerun did not start", async () => {
    emit("failed");
    void ctx.store.rerun();
    must(ctx.runs[0]).reject(new Error("ren didn't start setup."));
    await settle();
    expect(ctx.store.rerunError()).toBe("ren didn't start setup.");
    expect(ctx.store.starting()).toBe(false);
    expect(ctx.store.banner()?.status).toBe("failed");
  });

  it("ignores a rerun that fails after the thread changed worktree", async () => {
    emit("failed");
    void ctx.store.rerun();
    ctx.setWorkspaceId("w2");
    must(ctx.runs[0]).reject(new Error("late"));
    await settle();
    expect(ctx.store.rerunError()).toBeNull();
    expect(ctx.store.starting()).toBe(false);
  });
});
