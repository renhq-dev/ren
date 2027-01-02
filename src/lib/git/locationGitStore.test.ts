import { asHostId } from "../daemon/hostRef";
import type { HostSummary, Thread, Location } from "../daemon/domain";
import {
  flush as flushSync,
  createEffect,
  createRenderEffect,
  createRoot,
  createSignal,
} from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveThreadLocation } from "../locations/location";
import {
  clearLocationDiffCache,
  createLocationDiffStore,
  formatFileCount,
  type DiffSource,
  type LocationDiffFile,
} from "./locationDiff";
import {
  createRightSidebarView,
  createLocationGitStore,
  describeChanges,
  type ChangesLine,
  type GitSummary,
} from "./locationGitStore";
import type { RenDaemonClient } from "../daemon/daemon";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { AMBIENT_LOADING_DELAY_MS } from "../pending";
import type * as NewThreadSidebarModule from "../locations/newThreadSidebar";
import { must } from "../../test/assert";

vi.mock("../locations/newThreadSidebar", async (importOriginal) => ({
  ...(await importOriginal<typeof NewThreadSidebarModule>()),
  resolveDraftSidebarInfo: (location: { path: string } | null) =>
    location
      ? {
          location: { rawCwd: location.path, isGit: false, branch: null },
          workspace: null,
          projectId: "p1",
          projectLabel: "ren",
          worktreeBase: null,
        }
      : null,
}));

const MAIN = "refs/remotes/origin/main";
const file = (path: string, additions = 1, deletions = 0) =>
  ({ path, additions, deletions, hunks: [] }) as unknown as LocationDiffFile;
const ws = (projectKind: string) => ({ projectKind }) as Location;
const summary = (
  state: GitSummary["state"],
  files = 0,
  additions = 0,
  deletions = 0,
): GitSummary => ({
  state,
  files,
  additions,
  deletions,
  error: state === "error" ? "Couldn't load changes" : null,
});

function comparison(initial: DiffSource, files: readonly LocationDiffFile[]) {
  const [source, setSource] = createSignal<DiffSource>(initial);
  const [shown, setFiles] = createSignal<readonly LocationDiffFile[]>(files);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [settled, setSettled] = createSignal(true);
  const retry = vi.fn();
  return {
    store: { files: shown, offline: () => false, loading, settled, source, error, retry },
    load: (next: DiffSource = source()) => {
      setSource(next);
      setFiles([]);
      setError(null);
      setLoading(true);
      setSettled(false);
      flushSync();
    },
    settle: (...next: LocationDiffFile[]) => {
      setFiles(next);
      setLoading(false);
      setSettled(true);
      flushSync();
    },
    fail: (msg: string) => {
      setError(msg);
      setLoading(false);
      setSettled(false);
      flushSync();
    },
    retry,
  };
}

describe("locationGitStore & detailsView contract", () => {
  let dispose = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("document", { activeElement: null });
  });
  afterEach(() => {
    dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("holds counts on reload, never reads clean for another worktree, and retries only failed comparisons", () => {
    const [thread, setThread] = createSignal<{ cwd: string } | null>({ cwd: "/a" });
    const [current, setWorkspace] = createSignal<Location | null>(ws("git"));
    const [baseRef, setBaseRef] = createSignal<string | null>(MAIN);
    const uncommitted = comparison({ hostId: null, cwd: "/a", baseRef: null }, [
      file("a.ts", 3, 1),
      file("b.ts", 2, 4),
    ]);
    const branch = comparison({ hostId: null, cwd: "/a", baseRef: MAIN }, []);
    const view = createRoot((d) => {
      dispose = d;
      return createRightSidebarView({
        location: () => resolveThreadLocation(thread(), current()),
        diff: { hostId: () => null, baseRef, uncommitted: uncommitted.store, branch: branch.store },
      });
    });

    expect(view.isGit()).toBe(true);
    setWorkspace(ws("non_git"));
    flushSync();
    expect(view.isGit()).toBe(false);
    setWorkspace(ws("git"));
    flushSync();
    expect(view.uncommitted()).toMatchObject({
      state: "changed",
      files: 2,
      additions: 5,
      deletions: 5,
    });

    uncommitted.load();
    vi.advanceTimersByTime(AMBIENT_LOADING_DELAY_MS - 1);
    flushSync();
    expect(view.uncommitted().state).toBe("changed");
    vi.advanceTimersByTime(1);
    flushSync();
    expect(view.uncommitted().state).toBe("loading");
    uncommitted.load({ hostId: null, cwd: "/b", baseRef: null });
    uncommitted.settle();
    expect(view.uncommitted().state).toBe("pending");
    setThread({ cwd: "/b" });
    flushSync();
    expect(view.uncommitted().state).toBe("clean");

    branch.fail("stale revision");
    expect([view.changes().kind, view.error()]).toEqual(["pending", null]);
    view.retry();
    expect(branch.retry).not.toHaveBeenCalled();
    branch.load({ hostId: null, cwd: "/b", baseRef: MAIN });
    branch.fail("bad revision");
    expect([view.changes().kind, view.error()]).toEqual(["error", "bad revision"]);
    view.retry();
    flushSync();
    expect(branch.retry).toHaveBeenCalledOnce();
    expect(uncommitted.retry).not.toHaveBeenCalled();
    setBaseRef(null);
    flushSync();
    expect(
      describeChanges(summary("changed", 5, 42, 18), summary("changed", 5, 42, 18), MAIN),
    ).toEqual({ kind: "files", files: 5, additions: 42, deletions: 18 });
    expect(describeChanges(summary("changed", 1, 0, 0), summary("clean"), null)).toEqual({
      kind: "files",
      files: 1,
      additions: 0,
      deletions: 0,
    });
    expect(describeChanges(summary("clean"), summary("clean"), null)).toEqual({ kind: "clean" });
    expect(describeChanges(summary("clean"), summary("clean"), MAIN)).toEqual({ kind: "clean" });
    expect(describeChanges(summary("loading"), summary("clean"), MAIN)).toEqual({
      kind: "loading",
    });
    expect(
      describeChanges(summary("changed", 51, 10, 2), summary("changed", 57, 20, 4), MAIN),
    ).toEqual({
      kind: "summary",
      text: "51 uncommitted",
      secondary: "57 vs main",
      additions: 10,
      deletions: 2,
    });
    expect(
      describeChanges(summary("changed", 1_024, 0, 0), summary("changed", 2_048, 312, 48), MAIN),
    ).toEqual({
      kind: "summary",
      text: "1,024 uncommitted",
      secondary: "2,048 vs main",
      additions: 0,
      deletions: 0,
    });
    expect(describeChanges(summary("clean"), summary("changed", 1_057, 20, 4), MAIN)).toEqual({
      kind: "summary",
      text: "1,057 vs main",
      additions: 20,
      deletions: 4,
    });
    expect(describeChanges(summary("changed", 1_002, 1, 0), summary("clean"), MAIN)).toEqual({
      kind: "summary",
      text: "1,002 uncommitted",
      additions: 1,
      deletions: 0,
    });
    expect(describeChanges(summary("clean"), summary("pending"), MAIN)).toEqual({
      kind: "pending",
    });
    expect(describeChanges(summary("changed", 2), summary("error"), MAIN)).toEqual({
      kind: "error",
    });
    expect([formatFileCount(1), formatFileCount(0), formatFileCount(1_024)]).toEqual([
      "1 file",
      "0 files",
      "1,024 files",
    ]);
  });

  it("never flashes clean when opening an uncached or newly dirtied worktree", () => {
    clearLocationDiffCache();
    const observers: Array<{ snapshot: (s: unknown) => void }> = [];
    const observeDiff = vi.fn(() => ({
      subscriptionId: "sub-1",
      ready: new Promise<never>(() => {}),
      subscribe: (obs: { snapshot: (s: unknown) => void }) => {
        observers.push(obs);
        return () => {};
      },
      release: vi.fn().mockResolvedValue(undefined),
    })) as unknown as RenDaemonClient["observeDiff"];
    const states: GitSummary["state"][] = [];
    const { setEnabled, setIsClean } = createRoot((d) => {
      dispose = d;
      const [enabled, setEnabled] = createSignal(false);
      const [isClean, setIsClean] = createSignal(true);
      const diff = createLocationDiffStore({
        client: () => ({ observeDiff }),
        clientEpoch: () => 1,
        connState: () => "connected",
        cwd: () => "/dirty",
        enabled,
        includeBodies: () => false,
        isClean,
      });
      const view = createRightSidebarView({
        location: () => resolveThreadLocation({ cwd: "/dirty" }, ws("git")),
        diff,
      });
      createEffect(
        () => view.uncommitted().state,
        (value) => {
          states.push(value);
        },
      );
      return { setEnabled, setIsClean };
    });
    setIsClean(false);
    flushSync();
    setEnabled(true);
    flushSync();
    vi.advanceTimersByTime(AMBIENT_LOADING_DELAY_MS);
    flushSync();
    expect(states).not.toContain("clean");
    must(observers[0]).snapshot({
      phase: "ready",
      revision: 1,
      resolved: { baseSha: "", headSha: "", mergeBaseSha: "" },
      diffTooLarge: false,
      files: [file("dirty.ts", 2, 0)],
    });
    flushSync();
    expect(states).not.toContain("clean");
    expect(states.at(-1)).toBe("changed");
  });

  const HOST = { registrationId: "r1", serverId: "srv_gpu", enabled: true };
  type PeerStatus = Extract<HostSummary["status"], "online" | "connecting" | "offline">;

  function setupGit({ dirty, ...opts }: { baseBranch?: string; dirty?: boolean } = {}) {
    const [newThreadOpen, setDraftOpen] = createSignal(false);
    const [harnessBlocked, setHarnessBlocked] = createSignal(false);
    const [composerDraft, setComposerDraft] = createSignal<{
      harnessId: string | null;
      modelId: string | null;
    } | null>({ harnessId: "claude", modelId: "claude-opus-4-1" });
    const [pendings, setPendings] = createSignal<
      {
        threadId: string;
        phase: "worktree" | "failed";
        input: { sidebarInfo: unknown; harnessId?: string; modelId?: string };
      }[]
    >([]);
    const [selected, setSelected] = createSignal<string | null>(null);
    const [ready, setReady] = createSignal<Thread | null>(null);
    const [location, setLocation] = createSignal<Location | null>(null);
    const [multiHost, setMultiHost] = createSignal(true);
    const [peerStatus, setPeerStatus] = createSignal<PeerStatus>("online");
    const [peerOpen, setPeerOpen] = createSignal(false);
    const statuses: {
      cwd: string;
      resolve: (status: unknown) => void;
      reject: (err: Error) => void;
    }[] = [];
    const diffs: {
      ref: string;
      includeBodies?: boolean | undefined;
      settle: (files: LocationDiffFile[]) => void;
    }[] = [];
    const listCheckoutCommits = vi.fn(() => new Promise(() => {}));
    const client = {
      git: {
        getCheckoutStatus: (cwd: string) =>
          new Promise((resolve, reject) => statuses.push({ cwd, resolve, reject })),
        listCheckoutCommits,
      },
      observeDiff: (compare: { base: { rev: string }; includeBodies?: boolean }) => ({
        ready: new Promise(() => {}),
        subscribe: (obs: { snapshot: (state: unknown) => void }) => {
          diffs.push({
            ref: compare.base.rev,
            includeBodies: compare.includeBodies,
            settle: (files) => obs.snapshot({ phase: "ready", files }),
          });
          return () => {};
        },
        release: async () => {},
      }),
    } as unknown as RenDaemonClient;
    const git = createLocationGitStore({
      daemon: fakeDaemon({
        getClient: () => client,
        hostPool: fakeHostPool({
          multiHostActive: multiHost,
          hosts: () => [{ ...HOST, status: peerStatus() } as HostSummary],
          connectedChannels: () => (peerOpen() ? [fakePeer("srv_gpu", client)] : []),
        }),
      }),
      newThread: {
        newThreadOpen,
        newThreadHostId: () => (newThreadOpen() ? asHostId("srv_gpu") : null),
        selectedPending: (() => pendings().find((p) => p.threadId === selected()) ?? null) as never,
        location: () => (newThreadOpen() ? ({ path: "/repo" } as never) : null),
        catalog: () => ({}) as never,
        worktreeOptions: () => null,
        composerDraft: () => (newThreadOpen() ? composerDraft() : null),
      },
      harnessBlocked,
      readyThread: ready,
      readyThreadId: () => ready()?.id,
      currentLocation: location,
      rightSidebarVisible: () => true,
      rightSidebarSlot: () => true,
    });
    const view = createRightSidebarView({ location: git.location, diff: git.locationDiff });
    const open = (id: string, cwd: string, branch = "main") => {
      setReady({ id, cwd } as Thread);
      setLocation({
        ...ws("git"),
        id: cwd,
        workspaceDirectory: cwd,
        branch,
        gitRuntime: { currentBranch: branch, isDirty: dirty },
        ...opts,
      } as unknown as Location);
      flushSync();
    };
    return {
      git,
      view,
      open,
      statuses,
      diffs,
      listCheckoutCommits,
      setDraftOpen,
      setHarnessBlocked,
      setComposerDraft,
      setPendings,
      setSelected,
      setReady,
      setMultiHost,
      setPeerStatus,
      setPeerOpen,
    };
  }

  it("keeps a pending thread's location and host through navigation, suppresses draft details when harnesses are blocked, and drops failed pending", () => {
    const {
      git,
      open,
      setDraftOpen,
      setHarnessBlocked,
      setPendings,
      setSelected,
      setReady,
      setMultiHost,
    } = createRoot((d) => {
      dispose = d;
      return setupGit();
    });
    setHarnessBlocked(true);
    flushSync();
    setDraftOpen(true);
    flushSync();
    expect([git.draft(), git.location()]).toEqual([null, null]);
    setHarnessBlocked(false);
    flushSync();
    const sent = git.draft();
    expect([git.remote(), git.host()?.hostId, git.location()?.rawCwd, git.draftTarget()]).toEqual([
      true,
      "srv_gpu",
      "/repo",
      { harnessId: "claude", model: "claude-opus-4-1" },
    ]);
    const pending = {
      threadId: "srv_gpu:a",
      phase: "worktree" as const,
      input: { sidebarInfo: sent, harnessId: "codex", modelId: "gpt-5" },
    };
    const showPending = () => {
      setDraftOpen(false);
      setPendings([pending]);
      setSelected("srv_gpu:a");
      setReady(null);
      flushSync();
    };
    showPending();
    expect([git.draft() === sent, git.location()?.rawCwd, git.remote(), git.draftTarget()]).toEqual(
      [true, "/repo", true, { harnessId: "codex", model: "gpt-5" }],
    );

    open("other", "/other");
    expect([git.draft(), git.draftTarget(), git.location()?.rawCwd]).toEqual([
      null,
      null,
      "/other",
    ]);
    showPending();
    expect([git.draft() === sent, git.location()?.rawCwd, git.host()?.hostId]).toEqual([
      true,
      "/repo",
      "srv_gpu",
    ]);

    setMultiHost(false);
    flushSync();
    expect([git.host(), git.remote()]).toEqual([null, true]);
    setPendings([{ ...pending, phase: "failed" }]);
    flushSync();
    expect([git.draft(), git.draftTarget()]).toEqual([null, null]);
  });

  it("holds the settled changes line while a new branch's base resolves, and never across worktrees", async () => {
    clearLocationDiffCache();
    const { view, open, statuses, diffs } = createRoot((d) => {
      dispose = d;
      return setupGit();
    });
    const flush = () => vi.advanceTimersByTimeAsync(0);
    const settleAll = () =>
      diffs.forEach((diff) => diff.settle([file(diff.ref === MAIN ? "branch.ts" : "a.ts", 3, 1)]));
    open("a", "/a", "feat-1");
    await flush();
    statuses.at(-1)!.resolve({ baseRef: MAIN });
    await flush();
    settleAll();
    flushSync();
    const settled = view.changes();
    expect([settled.kind, view.baseRef()]).toEqual(["files", MAIN]);

    const seen: ChangesLine["kind"][] = [];
    createRoot((d) => {
      const stop = dispose;
      dispose = () => {
        d();
        stop();
      };
      createEffect(
        () => view.changes().kind,
        (value) => {
          seen.push(value);
        },
      );
    });
    open("a", "/a", "feat-2");
    await flush();
    expect([view.changes(), view.baseRef()]).toEqual([settled, MAIN]);
    statuses.at(-1)!.resolve({ baseRef: "refs/remotes/origin/next" });
    await flush();
    expect(view.changes()).toEqual(settled);
    settleAll();
    flushSync();
    expect([...new Set(seen)]).toEqual(["files"]);

    open("a", "/a", "feat-3");
    await flush();
    statuses.at(-1)!.reject(new Error("bad branch"));
    await flush();
    expect(view.baseRef()).toBeNull();

    open("b", "/b", "feat-1");
    await flush();
    expect(view.changes().kind).toBe("pending");
  });

  it("drops the offline comparison in the first render of the new checkout", () => {
    clearLocationDiffCache();
    const frames: unknown[] = [];
    const { open, setPeerStatus } = createRoot((d) => {
      dispose = d;
      const ctx = setupGit({ baseBranch: MAIN });
      createRenderEffect(
        () => [
          ctx.view.location()?.rawCwd,
          ctx.git.locationDiff.source().cwd,
          ctx.git.locationDiff.offline(),
          ctx.view.changes().kind,
          ctx.view.error(),
        ],
        (frame) => {
          frames.push(frame);
        },
      );
      return ctx;
    });
    setPeerStatus("offline");
    open("srv_gpu:a", "/peer");
    expect(frames.at(-1)).toEqual(["/peer", "/peer", true, "offline", null]);
    frames.length = 0;
    open("b", "/local");
    expect(frames).toEqual([["/local", "/local", false, "pending", null]]);
  });

  it("says an offline peer isn't connected, and stays calm while a reachable one reconnects", () => {
    clearLocationDiffCache();
    const { view, open, diffs, setPeerStatus, setPeerOpen } = createRoot((d) => {
      dispose = d;
      return setupGit({ baseBranch: MAIN });
    });
    open("srv_gpu:a", "/a");
    expect([view.changes().kind, view.error()]).toEqual(["pending", null]);
    setPeerStatus("offline");
    flushSync();
    expect([view.changes().kind, view.error()]).toEqual(["offline", null]);
    setPeerStatus("connecting");
    flushSync();
    expect([view.changes().kind, view.error()]).toEqual(["offline", null]);
    setPeerStatus("online");
    flushSync();
    expect([view.changes().kind, view.error()]).toEqual(["pending", null]);

    setPeerOpen(true);
    flushSync();
    diffs.forEach((diff) => diff.settle([file("a.ts", 3, 1)]));
    flushSync();
    const settled = view.changes();
    expect(settled.kind).toBe("files");

    setPeerOpen(false);
    setPeerStatus("offline");

    flushSync();
    expect([view.changes(), view.error()]).toEqual([settled, null]);
  });

  it("never shows one host's counts for another host's checkout at the same path", () => {
    clearLocationDiffCache();
    const { view, open, diffs } = createRoot((d) => {
      dispose = d;
      return setupGit({ baseBranch: MAIN });
    });
    open("a", "/repo");
    diffs.forEach((diff) => diff.settle([file("a.ts", 3, 1)]));
    flushSync();
    expect(view.changes().kind).toBe("files");
    const seen: ChangesLine["kind"][] = [];
    createRoot((d) => {
      const stop = dispose;
      dispose = () => {
        d();
        stop();
      };
      createEffect(
        () => view.changes().kind,
        (value) => {
          seen.push(value);
        },
      );
    });
    open("srv_gpu:a", "/repo");
    vi.advanceTimersByTime(AMBIENT_LOADING_DELAY_MS);
    flushSync();
    expect([seen.slice(1).includes("files"), view.uncommitted().files]).toEqual([false, 0]);
  });

  it("says an offline peer isn't connected when its last known checkout was clean", () => {
    clearLocationDiffCache();
    const { view, open, setPeerStatus } = createRoot((d) => {
      dispose = d;
      return setupGit({ dirty: false });
    });
    setPeerStatus("offline");
    flushSync();
    open("srv_gpu:a", "/a");
    expect([view.changes().kind, view.error()]).toEqual(["offline", null]);
  });

  it("drops a pending checkout's selection when its host changes without a ready thread", () => {
    const { git, setPendings, setSelected, diffs, setPeerOpen } = createRoot((d) => {
      dispose = d;
      return setupGit();
    });
    setPeerOpen(true);
    flushSync();
    setPendings(
      ["local", "srv_gpu:remote"].map((threadId) => ({
        threadId,
        phase: "worktree",
        input: { sidebarInfo: { location: { rawCwd: "/repo", isGit: true } } },
      })),
    );
    flushSync();
    setSelected("local");
    flushSync();
    git.openGit("commits", null);
    flushSync();
    git.setChangesView({ tab: "commits", sha: "abc", path: "local.ts" });
    flushSync();
    const previous = must(diffs.at(-1));
    setSelected("srv_gpu:remote");
    flushSync();
    expect(git.changesView()).toBeNull();
    expect(git.locationDiff.source().hostId).toBe("srv_gpu");
    previous.settle([file("local.ts")]);
    expect(git.locationDiff.files()).toEqual([]);
  });

  it.each([false, true])(
    "picks a late branch diff unless the user chose a mode (manual %s)",
    (manual) => {
      clearLocationDiffCache();
      const { git, open, diffs } = createRoot((d) => {
        dispose = d;
        return setupGit({ baseBranch: MAIN, dirty: false });
      });
      open("a", "/a", "feature");
      git.openGit("changes", null);
      flushSync();
      expect(git.locationDiff.mode()).toBe("uncommitted");
      if (manual) {
        git.locationDiff.setMode("branch");
        flushSync();
        git.locationDiff.setMode("uncommitted");
        flushSync();
      }
      for (const diff of diffs) diff.settle(diff.ref === MAIN ? [file("branch.ts", 3, 1)] : []);
      flushSync();
      expect(git.locationDiff.mode()).toBe(manual ? "uncommitted" : "branch");
    },
  );

  it("tracks zero-motion Git opens from keyboard and preserves pointer motion on pointer opens", () => {
    clearLocationDiffCache();
    const { git } = createRoot((d) => {
      dispose = d;
      return setupGit();
    });
    git.openGit("changes", null, true);
    flushSync();
    expect(git.changesMotion()).toBe("none");
    git.closeChanges();
    flushSync();
    expect(git.changesMotion()).toBe("none");
    git.openGit("changes", null, false);
    flushSync();
    expect(git.changesMotion()).toBeUndefined();
  });

  it("uses summary-only diff subscriptions and defers commits warming until GitDialog opens", () => {
    clearLocationDiffCache();
    const { git, view, open, diffs, listCheckoutCommits } = createRoot((d) => {
      dispose = d;
      return setupGit({ baseBranch: MAIN });
    });
    open("a", "/a", "feature");
    expect(listCheckoutCommits).not.toHaveBeenCalled();
    expect(diffs).toHaveLength(2);
    expect(diffs.every((d) => d.includeBodies === false)).toBe(true);
    for (const diff of diffs) diff.settle([file("a.ts", 4, 2)]);
    flushSync();
    expect(view.changes()).toEqual({ kind: "files", files: 1, additions: 4, deletions: 2 });

    git.openGit("changes", null);
    flushSync();
    expect(listCheckoutCommits).toHaveBeenCalledOnce();
    expect(diffs).toHaveLength(3);
    expect(diffs.at(-1)).toMatchObject({ ref: "HEAD", includeBodies: undefined });
    expect(git.locationDiff.uncommitted.includeBodies?.()).toBe(true);
    expect(git.locationDiff.branch.includeBodies?.()).toBe(false);
    expect(view.changes()).toEqual({ kind: "files", files: 1, additions: 4, deletions: 2 });

    vi.advanceTimersByTime(AMBIENT_LOADING_DELAY_MS + 100);
    flushSync();
    expect(git.locationDiff.loading()).toBe(true);
    expect(git.locationDiff.files()).toEqual([]);
    expect(view.changes()).toEqual({ kind: "files", files: 1, additions: 4, deletions: 2 });

    const countAfterOpen = diffs.length;
    git.setChangesView({ tab: "changes", path: "a.ts", sha: null });
    flushSync();
    git.setChangesView({ tab: "changes", path: "b.ts", sha: null });
    flushSync();
    git.setChangesView({ tab: "changes", path: "c.ts", sha: null });
    flushSync();
    expect(diffs).toHaveLength(countAfterOpen);

    git.setChangesView({ tab: "commits", path: null, sha: null });
    flushSync();
    expect(diffs).toHaveLength(countAfterOpen + 1);
    expect(diffs.at(-1)).toMatchObject({ ref: "HEAD", includeBodies: false });
    expect(git.locationDiff.uncommitted.includeBodies?.()).toBe(false);
    expect(git.locationDiff.branch.includeBodies?.()).toBe(false);

    git.closeChanges();
    flushSync();
    const countBeforeCommitsOpen = diffs.length;
    git.openGit("commits", null);
    flushSync();
    expect(diffs).toHaveLength(countBeforeCommitsOpen);
    expect(git.locationDiff.uncommitted.includeBodies?.()).toBe(false);
    expect(git.locationDiff.branch.includeBodies?.()).toBe(false);
  });
});
