import { batch, createRenderEffect, createRoot, createSignal } from "solid-js";
import type { RenProject, RenWorkspace } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessSubagentInfo, RenDaemonClient } from "../daemon/daemon";
import type { PeerChannel } from "../daemon/hostPool";
import { createThreadDialogs } from "./threadDialogs";
import { stubFrames } from "../../test/domStubs";
import { fakeDaemon, fakeHostPool } from "../../test/fakeDaemon";

const mkSub = (id: string, title = id): HarnessSubagentInfo => ({
  id,
  provider: "claude",
  model: null,
  title,
  subtitle: null,
  status: "running",
  cwd: null,
  createdAt: "2026-12-14T10:00:00.000Z",
});

describe("createThreadDialogs", () => {
  let frames: ReturnType<typeof stubFrames>;
  beforeEach(() => {
    frames = stubFrames();
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("document", { activeElement: null });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("latches subagent across 2 frames on thread change, cancels on return/manual close, and closes immediately on same-thread vanish", () => {
    const ctx = createRoot((dispose) => {
      const [readyThreadId, setReadyThreadId] = createSignal<string | undefined>("t1");
      const [subagents, setSubagents] = createSignal<readonly HarnessSubagentInfo[]>([mkSub("s1")]);
      const threadDialogs = createThreadDialogs({
        daemon: fakeDaemon({ connState: () => "connecting" }),
        newThread: {
          newThreadOpen: () => false,
          location: () => null,
          catalog: () => ({}) as never,
        },
        readyThread: () => null,
        readyThreadId,
        threadLocation: () => null,
        harnessSubagents: subagents,
      });
      return { threadDialogs, setReadyThreadId, setSubagents, dispose };
    });
    ctx.threadDialogs.openSubagent("s1");
    batch(() => {
      ctx.setReadyThreadId("t2");
      ctx.setSubagents([]);
    });
    frames.flush();
    expect([
      ctx.threadDialogs.selectedSubagent()?.id,
      ctx.threadDialogs.subagentParentThreadId(),
    ]).toEqual(["s1", "t1"]);
    frames.flush();
    expect([
      ctx.threadDialogs.selectedSubagent(),
      ctx.threadDialogs.subagentRestoreFocus(),
    ]).toEqual([null, false]);

    ctx.setSubagents([mkSub("s2")]);
    ctx.threadDialogs.openSubagent("s2");
    ctx.setSubagents([]);
    expect([ctx.threadDialogs.selectedSubagent(), frames.pending()]).toEqual([null, 0]);
    ctx.dispose();
  });

  it("hands off pending sign-in session back to verify callback when terminal closes", () => {
    const onVerifySignIn = vi.fn();
    const ctx = createRoot((dispose) => {
      const threadDialogs = createThreadDialogs({
        daemon: fakeDaemon({ connState: () => "connecting" }),
        newThread: {
          newThreadOpen: () => false,
          location: () => null,
          catalog: () => ({}) as never,
        },
        readyThread: () => null,
        readyThreadId: () => undefined,
        threadLocation: () => null,
        harnessSubagents: () => [],
        onVerifySignIn,
      });
      return { threadDialogs, dispose };
    });
    ctx.threadDialogs.startSignIn(
      {
        parentHarnessId: "claude",
        accountId: "claude-alt",
        label: "Alt",
        command: "claude login",
        homeDir: null,
      },
      null,
    );
    expect(ctx.threadDialogs.pendingSignIn()?.accountId).toBe("claude-alt");
    expect(ctx.threadDialogs.terminals.actionError()).toBe("Not connected");
    ctx.threadDialogs.terminals.clearError();
    expect(ctx.threadDialogs.terminals.actionError()).toBeNull();
    ctx.threadDialogs.retrySignIn();
    expect(ctx.threadDialogs.terminals.actionError()).toBe("Not connected");
    ctx.threadDialogs.closeTerminal();
    expect(ctx.threadDialogs.pendingSignIn()).toBeNull();
    expect(onVerifySignIn).toHaveBeenCalledWith(
      {
        harnessId: "claude",
        verifyAccountId: "claude-alt",
      },
      null,
    );
    ctx.dispose();
  });

  it("tracks zero-motion terminal opens on keyboard shortcut and preserves it across close", () => {
    const ctx = createRoot((dispose) => {
      const threadDialogs = createThreadDialogs({
        daemon: fakeDaemon({ connState: () => "connecting" }),
        newThread: {
          newThreadOpen: () => false,
          location: () => null,
          catalog: () => ({}) as never,
        },
        readyThread: () => null,
        readyThreadId: () => undefined,
        threadLocation: () => null,
        harnessSubagents: () => [],
      });
      return { threadDialogs, dispose };
    });

    ctx.threadDialogs.openTerminal(null, null, true);
    expect(ctx.threadDialogs.terminalMotion()).toBe("none");
    ctx.threadDialogs.closeTerminal();
    expect(ctx.threadDialogs.terminalMotion()).toBe("none");

    ctx.threadDialogs.openTerminal(null, null, false);
    expect(ctx.threadDialogs.terminalMotion()).toBeUndefined();
    ctx.dispose();
  });

  it("does not rebuild terminals or re-subscribe remote hosts when locations or projects change", () => {
    const observePrimary = vi.fn(() => ({
      subscribe: () => () => {},
      release: async () => {},
    }));
    const observePeer = vi.fn(() => ({
      subscribe: () => () => {},
      release: async () => {},
    }));
    const primaryClient = {
      admin: { getLastServerInfoMessage: () => ({ homeDir: "/home/me" }) },
      observeTerminals: observePrimary,
    } as unknown as RenDaemonClient;
    const peerClient = {
      admin: { getLastServerInfoMessage: () => ({ homeDir: "/srv/me" }) },
      observeTerminals: observePeer,
    } as unknown as RenDaemonClient;

    const ctx = createRoot((dispose) => {
      const [locations, setLocations] = createSignal<RenWorkspace[]>([]);
      const [projects, setProjects] = createSignal<RenProject[]>([]);
      const peerChannel = {
        hostId: "srv_gpu",
        client: peerClient,
        projects,
      } as unknown as PeerChannel;
      const daemon = fakeDaemon({
        connState: () => "connected",
        locations,
        getClientForHost: (hostId) => (hostId === "srv_gpu" ? peerClient : primaryClient),
        hostPool: fakeHostPool({
          connectedChannels: () => [peerChannel],
          hostLabelFor: (id) => (id === "srv_gpu" ? "GPU Box" : "Mac"),
          multiHost: () => true,
        }),
      });
      const threadDialogs = createThreadDialogs({
        daemon,
        newThread: {
          newThreadOpen: () => false,
          location: () => null,
          catalog: () => ({}) as never,
        },
        readyThread: () => null,
        readyThreadId: () => undefined,
        threadLocation: () => null,
        harnessSubagents: () => [],
      });
      let listRuns = 0;
      createRenderEffect(() => {
        threadDialogs.terminals.list();
        listRuns++;
      });
      return {
        threadDialogs,
        setLocations,
        setProjects,
        listRuns: () => listRuns,
        dispose,
      };
    });

    expect([observePeer.mock.calls.length, ctx.listRuns()]).toEqual([1, 1]);
    ctx.setLocations([
      {
        id: "srv_gpu:wks_1",
        projectId: "app",
        projectDisplayName: "app",
        workspaceKind: "worktree",
        workspaceDirectory: "/srv/me/app-wt",
        worktreeSlug: "gpu-wt",
        branch: "gpu-wt",
        gitRuntime: null,
        archivingAt: null,
        activityAt: null,
      } as unknown as RenWorkspace,
    ]);
    ctx.setProjects([
      {
        projectId: "app",
        projectKind: "git",
        projectRootPath: "/srv/me/app",
        projectDisplayName: "app",
      } as unknown as RenProject,
    ]);
    expect([observePeer.mock.calls.length, ctx.listRuns()]).toEqual([1, 1]);
    expect(ctx.threadDialogs.terminals.locations("srv_gpu").worktrees.map((w) => w.label)).toEqual([
      "gpu-wt",
    ]);
    ctx.dispose();
  });
});
