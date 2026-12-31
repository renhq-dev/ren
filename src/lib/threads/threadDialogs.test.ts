import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
import type { RenProject, RenWorkspace } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../daemon/daemon";
import type { PeerChannel } from "../daemon/hostPool";
import { createThreadDialogs } from "./threadDialogs";
import { fakeDaemon, fakeHostPool } from "../../test/fakeDaemon";

describe("createThreadDialogs", () => {
  beforeEach(() => {
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("document", { activeElement: null });
  });
  afterEach(() => vi.unstubAllGlobals());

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
        onVerifySignIn,
      });
      return { threadDialogs, dispose };
    });
    flush();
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
    flush();
    expect(ctx.threadDialogs.pendingSignIn()?.accountId).toBe("claude-alt");
    expect(ctx.threadDialogs.terminals.actionError()).toBe("Not connected");
    ctx.threadDialogs.terminals.clearError();
    flush();
    expect(ctx.threadDialogs.terminals.actionError()).toBeNull();
    ctx.threadDialogs.retrySignIn();
    flush();
    expect(ctx.threadDialogs.terminals.actionError()).toBe("Not connected");
    ctx.threadDialogs.closeTerminal();
    flush();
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
      });
      return { threadDialogs, dispose };
    });
    flush();

    ctx.threadDialogs.openTerminal(null, null, true);
    flush();
    expect(ctx.threadDialogs.terminalMotion()).toBe("none");
    ctx.threadDialogs.closeTerminal();
    flush();
    expect(ctx.threadDialogs.terminalMotion()).toBe("none");

    ctx.threadDialogs.openTerminal(null, null, false);
    flush();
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
      admin: {
        getLastServerInfoMessage: () => ({ homeDir: "/srv/me" }),
        subscribeConnectionStatus: () => () => {},
      },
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
          multiHostActive: () => true,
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
      });
      let listRuns = 0;
      createRenderEffect(threadDialogs.terminals.list, () => {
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
    flush();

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
    flush();
    ctx.setProjects([
      {
        projectId: "app",
        projectKind: "git",
        projectRootPath: "/srv/me/app",
        projectDisplayName: "app",
      } as unknown as RenProject,
    ]);
    flush();
    expect([observePeer.mock.calls.length, ctx.listRuns()]).toEqual([1, 1]);
    expect(ctx.threadDialogs.terminals.locations("srv_gpu").worktrees.map((w) => w.label)).toEqual([
      "gpu-wt",
    ]);
    ctx.dispose();
  });
});
