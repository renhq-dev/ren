import { flush as flushSync, createEffect, createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import { shortRefName } from "../locations/location";
import {
  baseName,
  createCheckoutStatusStore,
  createGitHistoryStore,
  groupCommits,
  isRowVisibleInList,
  listKeyIndex,
  railKeyIntent,
  pickCommit,
  resolveCommitFileSelection,
  scrollRowIntoView,
  stepCommitFile,
  type GitCommit,
  type GitHistoryClient,
  type VerticalScrollHost,
} from "./gitHistory";
import { indexFilePaths } from "./fileTree";
import { setIgnoreWhitespace } from "./diffWhitespace";
import { must } from "../../test/assert";

type CommitsResult = Awaited<ReturnType<GitHistoryClient["listCheckoutCommits"]>>;
type FileResult = Awaited<ReturnType<GitHistoryClient["getCommitFileDiff"]>>;

const commit = (sha: string, isOnBase?: boolean): GitCommit => ({
  sha,
  shortSha: sha.slice(0, 7),
  subject: `Commit ${sha}`,
  authorName: "Ada",
  authorDate: "2026-12-01T00:00:00Z",
  isOnRemote: true,
  isOnBase,
  files: [],
});
const fileResult = (path: string): FileResult => ({
  file: { path, isNew: false, isDeleted: false, additions: 1, deletions: 0, hunks: [] },
});
const flush = () => new Promise((resolve) => setTimeout(resolve));

function setup() {
  const lists: PromiseWithResolvers<CommitsResult>[] = [];
  const files: PromiseWithResolvers<FileResult>[] = [];
  const client = {
    listCheckoutCommits: vi.fn<GitHistoryClient["listCheckoutCommits"]>(() => {
      const next = Promise.withResolvers<CommitsResult>();
      lists.push(next);
      return next.promise;
    }),
    getCommitFileDiff: vi.fn<GitHistoryClient["getCommitFileDiff"]>(() => {
      const next = Promise.withResolvers<FileResult>();
      files.push(next);
      return next.promise;
    }),
  };
  return createRoot((dispose) => {
    const [cwd, setCwd] = createSignal<string | null>("/repo/a");
    const [hostId, setHostId] = createSignal<string | null>(null);
    const [connected, setConnected] = createSignal(true);
    const history = createGitHistoryStore({ client: () => client, cwd, hostId, connected });
    return { history, client, lists, files, setCwd, setHostId, setConnected, dispose };
  });
}

describe("commit selection & labels", () => {
  it("groups own vs base commits, resolves desktop/phone selection, and steps files", () => {
    const { own, base } = groupCommits([commit("a", false), commit("b", true), commit("c")]);
    expect([own.map((c) => c.sha), base.map((c) => c.sha)]).toEqual([["a"], ["b", "c"]]);
    const file = (path: string) => ({
      path,
      additions: 1,
      deletions: 0,
      status: "modified" as const,
    });
    const many = { ...commit("many", false), files: [file("a.ts"), file("b.ts"), file("c.ts")] };
    const one = { ...commit("one", true), files: [file("solo.ts")] };

    expect(pickCommit([one, many], null, false)).toBe(many);
    expect(pickCommit([one, many], null, true)).toBeNull();
    expect(pickCommit([], null, false)).toBeNull();
    const solo = indexFilePaths(one.files);
    expect(resolveCommitFileSelection(solo, null, false)).toEqual({
      path: "solo.ts",
      single: true,
      index: 0,
      total: 1,
    });
    expect(resolveCommitFileSelection(solo, null, true).path).toBeNull();
    const picked = resolveCommitFileSelection(indexFilePaths(many.files), "b.ts", false);
    expect([
      stepCommitFile(many.files, picked.index, -1),
      stepCommitFile(many.files, picked.index, 1),
      stepCommitFile(many.files, 2, 1),
    ]).toEqual(["a.ts", "c.ts", null]);

    expect([
      shortRefName("refs/remotes/origin/feat/x"),
      baseName("refs/remotes/upstream/feat/x"),
    ]).toEqual(["origin/feat/x", "feat/x"]);
  });

  it("handles list and rail keyboard navigation without capturing modified keys", () => {
    expect([
      listKeyIndex("ArrowDown", 0, 3),
      listKeyIndex("Home", 2, 3),
      listKeyIndex("End", 0, 0),
    ]).toEqual([1, 0, null]);
    const k = (key: string, mods = {}) => ({
      key,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      ...mods,
    });
    const both = { drill: true, back: true };
    expect(railKeyIntent(k("ArrowRight"), 1, 3, both)).toEqual({ kind: "drill" });
    expect(railKeyIntent(k("ArrowRight"), -1, 3, both)).toBeNull();
    expect(railKeyIntent(k("Backspace"), 1, 3, both)).toEqual({ kind: "back" });
    expect(railKeyIntent(k("ArrowLeft", { metaKey: true }), 1, 3, both)).toBeNull();
    expect(railKeyIntent(k("ArrowRight"), 1, 3, { drill: false, back: false })).toBeNull();
  });
});

describe("createGitHistoryStore", () => {
  it("loads, fails, retries, clears on host change, and drops stale worktree responses", async () => {
    const { history, lists, setHostId, setCwd, dispose } = setup();
    flushSync();
    try {
      void history.load();
      must(lists[0]).reject(new Error("Not a git repository"));
      await flush();
      expect(history.error()).toBe("Not a git repository");

      void history.load();
      must(lists[1]).resolve({ baseRef: "refs/remotes/origin/main", commits: [commit("a")] });
      await flush();
      expect([history.commits()?.map((c) => c.sha), history.baseRef()]).toEqual([
        ["a"],
        "refs/remotes/origin/main",
      ]);

      setHostId("srv_gpu");
      flushSync();
      expect(history.commits()).toBeNull();
      history.warm();
      setCwd("/repo/b");
      flushSync();
      must(lists[2]).resolve({ baseRef: null, commits: [commit("stale")] });
      await flush();
      expect(history.commits()).toBeNull();
    } finally {
      dispose();
    }
  });

  it("retries failed commit and file loads once on reconnect", async () => {
    const { history, client, lists, files, setConnected, dispose } = setup();
    flushSync();
    try {
      void history.load();
      void history.openFile({ sha: "a", path: "src/a.ts" });
      setConnected(false);
      flushSync();
      must(lists[0]).reject(new Error("Not connected"));
      must(files[0]).reject(new Error("Not connected"));
      await flush();
      setConnected(true);
      flushSync();
      must(lists[1]).resolve({ baseRef: null, commits: [commit("a")] });
      must(files[1]).resolve(fileResult("src/a.ts"));
      await flush();
      expect([history.commits()?.map((c) => c.sha), history.file()?.path]).toEqual([
        ["a"],
        "src/a.ts",
      ]);
      setConnected(false);
      flushSync();
      setConnected(true);
      flushSync();
      expect([
        client.listCheckoutCommits.mock.calls.length,
        client.getCommitFileDiff.mock.calls.length,
      ]).toEqual([2, 2]);
    } finally {
      dispose();
    }
  });

  it("reloads the active commit file and caches even late results under the requested whitespace mode", async () => {
    const { history, client, files, dispose } = setup();
    flushSync();
    try {
      const ref = { sha: "a", path: "file.ts" };
      const exact = fileResult(ref.path);
      const filtered = { file: { ...must(exact.file ?? undefined), additions: 0 } };
      const request = history.openFile(ref);
      setIgnoreWhitespace(true);
      flushSync();
      must(files[0]).resolve(exact);
      await flush();
      expect(history.file()).toBeNull();
      expect(client.getCommitFileDiff).toHaveBeenLastCalledWith("/repo/a", ref.sha, ref.path, {
        ignoreWhitespace: true,
      });
      must(files[1]).resolve(filtered);
      await request;
      expect(history.file()).toBe(filtered.file);
      setIgnoreWhitespace(false);
      flushSync();
      expect(history.file()).toBe(exact.file);
      setIgnoreWhitespace(true);
      flushSync();
      expect(history.file()).toBe(filtered.file);
      expect(client.getCommitFileDiff).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
      setIgnoreWhitespace(false);
      flushSync();
    }
  });

  it("evicts older commit files by hunk bytes before reaching the file count limit", async () => {
    const { history, client, files, dispose } = setup();
    flushSync();
    try {
      const ref = (sha: string) => ({ sha, path: "large.ts" });
      for (const sha of ["a", "b", "c"]) {
        const request = history.openFile(ref(sha));
        const result = fileResult("large.ts");
        result.file!.hunks.push({
          oldStart: 1,
          oldCount: 0,
          newStart: 1,
          newCount: 1,
          lines: [{ type: "add", content: sha.repeat(1536 * 1024) }],
        });
        must(files.at(-1)).resolve(result);
        await request;
      }
      await history.openFile(ref("b"));
      expect(client.getCommitFileDiff).toHaveBeenCalledTimes(3);
      const reload = history.openFile(ref("a"));
      expect(client.getCommitFileDiff).toHaveBeenCalledTimes(4);
      must(files.at(-1)).resolve(fileResult("large.ts"));
      await reload;
    } finally {
      dispose();
    }
  });

  it("single-flights file diffs for the latest pick, caches per worktree, and ignores abandoned diffs", async () => {
    const { history, client, files, setCwd, dispose } = setup();
    flushSync();
    try {
      void history.openFile({ sha: "a", path: "one.ts" });
      void history.openFile({ sha: "a", path: "two.ts" });
      void history.openFile({ sha: "a", path: "three.ts" });
      expect(client.getCommitFileDiff).toHaveBeenCalledTimes(1);
      must(files[0]).resolve(fileResult("one.ts"));
      await flush();
      expect(client.getCommitFileDiff).toHaveBeenLastCalledWith("/repo/a", "a", "three.ts", {
        ignoreWhitespace: false,
      });
      must(files[1]).resolve(fileResult("three.ts"));
      await flush();
      expect([history.file()?.path, history.fileLoading()]).toEqual(["three.ts", false]);

      void history.openFile({ sha: "a", path: "one.ts" });
      flushSync();
      expect([history.file()?.path, client.getCommitFileDiff.mock.calls.length]).toEqual([
        "one.ts",
        2,
      ]);

      history.closeFile();
      flushSync();
      setCwd("/repo/b");
      flushSync();
      setCwd("/repo/a");
      flushSync();
      void history.openFile({ sha: "a", path: "one.ts" });
      expect(client.getCommitFileDiff).toHaveBeenCalledTimes(3);
      history.closeFile();
      flushSync();
      must(files[2]).reject(new Error("gone"));
      await flush();
      expect([history.selected(), history.fileError()]).toEqual([null, null]);
    } finally {
      dispose();
    }
  });

  it("keeps a cached selection when a superseded request fails and drops the queued pick", async () => {
    const { history, files, dispose } = setup();
    flushSync();
    try {
      const ref = { sha: "a", path: "cached.ts" };
      const first = history.openFile(ref);
      const cached = fileResult(ref.path);
      must(files[0]).resolve(cached);
      await first;
      const pending = history.openFile({ ...ref, path: "slow.ts" });
      void history.openFile({ ...ref, path: "queued.ts" });
      void history.openFile(ref);
      flushSync();
      expect([history.file(), history.fileLoading()]).toEqual([cached.file, false]);
      must(files[1]).reject(new Error("offline"));
      await pending;
      flushSync();
      expect(files).toHaveLength(2);
      expect([history.selected(), history.file(), history.fileError()]).toEqual([
        ref,
        cached.file,
        null,
      ]);
    } finally {
      dispose();
    }
  });

  it("starts a new checkout immediately and discards late diffs even after returning", async () => {
    const { history, files, setHostId, setCwd, dispose } = setup();
    flushSync();
    try {
      const ref = { sha: "a", path: '-日本語 #?"link"' };
      const local = history.openFile(ref);
      setHostId("srv_gpu");
      flushSync();
      const remote = history.openFile(ref);
      expect(files).toHaveLength(2);
      setHostId(null);
      flushSync();
      const current = history.openFile(ref);
      expect(files).toHaveLength(3);
      const fresh = fileResult(ref.path);
      must(files[2]).resolve(fresh);
      await current;
      must(files[0]).resolve(fileResult(ref.path));
      must(files[1]).reject(new Error("offline"));
      await Promise.all([local, remote]);
      expect(history.fileError()).toBeNull();
      await history.openFile(ref);
      expect(history.file()).toBe(fresh.file);

      setCwd("/repo/b");
      flushSync();
      const other = history.openFile(ref);
      setCwd("/repo/c");
      flushSync();
      const last = history.openFile(ref);
      expect(files).toHaveLength(5);
      must(files[3]).resolve(fileResult(ref.path));
      await other;
      expect(history.fileLoading()).toBe(true);
      expect(history.file()).toBeNull();
      must(files[4]).resolve({ file: null });
      await last;
      expect(history.fileLoading()).toBe(false);
    } finally {
      dispose();
    }
  });

  it("shares a warm load and retries once on explicit load while docked warming runs", async () => {
    const { history, client, lists, dispose } = setup();
    const stopWarm = createRoot(
      (stop) => (createEffect(() => [history.commits(), history.error()], history.warm), stop),
    );
    flushSync();
    flushSync();
    try {
      must(lists[0]).reject(new Error("Git failed"));
      await flush();
      void history.load();
      expect(client.listCheckoutCommits).toHaveBeenCalledTimes(2);
      must(lists[1]).resolve({ baseRef: null, commits: [commit("a")] });
      await flush();
      history.warm();
      expect([
        client.listCheckoutCommits.mock.calls.length,
        history.commits()?.map((c) => c.sha),
      ]).toEqual([2, ["a"]]);
    } finally {
      stopWarm();
      dispose();
    }
  });
});

describe("createCheckoutStatusStore & scrollRowIntoView", () => {
  it("scopes status and resolved state per worktree and branch", async () => {
    let fail = false;
    const getCheckoutStatus = vi.fn(async (cwd: string) => {
      if (fail || cwd === "/repo/broken") throw new Error("not a repo");
      return { cwd, isGit: true, currentBranch: "one" } as Awaited<
        ReturnType<GitHistoryClient["getCheckoutStatus"]>
      >;
    });
    const { store, setCwd, setBranch, dispose } = createRoot((dispose) => {
      const [cwd, setCwd] = createSignal<string | null>("/repo/a");
      const [branch, setBranch] = createSignal<string | null>("one");
      return {
        store: createCheckoutStatusStore({
          client: () => ({ getCheckoutStatus }),
          clientEpoch: () => 1,
          connState: () => "connected",
          cwd,
          branch,
          enabled: () => true,
        }),
        setCwd,
        setBranch,
        dispose,
      };
    });
    flushSync();
    try {
      expect(store.resolved()).toBe(false);
      await flush();
      expect([store.resolved(), store.status()?.cwd]).toEqual([true, "/repo/a"]);
      setCwd("/repo/broken");
      flushSync();
      expect([store.resolved(), store.status()]).toEqual([false, null]);
      await flush();
      expect([store.resolved(), store.status()]).toEqual([true, null]);
      setCwd("/repo/a");
      flushSync();
      expect(store.status()?.cwd).toBe("/repo/a");
      fail = true;
      setBranch("two");
      flushSync();
      expect([store.resolved(), store.status()]).toEqual([false, null]);
      await flush();
      expect([store.resolved(), store.status()]).toEqual([true, null]);
    } finally {
      dispose();
    }
  });

  it("reuses cached status across null -> currentBranch without refetching, but refetches on branch switch or epoch bump", async () => {
    let branchName = "one";
    const getCheckoutStatus = vi.fn(async (cwd: string) => {
      return { cwd, isGit: true, currentBranch: branchName } as Awaited<
        ReturnType<GitHistoryClient["getCheckoutStatus"]>
      >;
    });
    const { store, setBranch, setEpoch, dispose } = createRoot((dispose) => {
      const [branch, setBranch] = createSignal<string | null>(null);
      const [epoch, setEpoch] = createSignal(1);
      return {
        store: createCheckoutStatusStore({
          client: () => ({ getCheckoutStatus }),
          clientEpoch: epoch,
          connState: () => "connected",
          cwd: () => "/repo/a",
          branch,
          enabled: () => true,
        }),
        setBranch,
        setEpoch,
        dispose,
      };
    });
    flushSync();
    try {
      await flush();
      expect([
        store.resolved(),
        store.status()?.currentBranch,
        getCheckoutStatus.mock.calls.length,
      ]).toEqual([true, "one", 1]);

      setBranch("one");
      flushSync();
      expect([
        store.resolved(),
        store.status()?.currentBranch,
        getCheckoutStatus.mock.calls.length,
      ]).toEqual([true, "one", 1]);

      branchName = "two";
      setBranch("two");
      flushSync();
      expect(store.resolved()).toBe(false);
      await flush();
      expect([
        store.resolved(),
        store.status()?.currentBranch,
        getCheckoutStatus.mock.calls.length,
      ]).toEqual([true, "two", 2]);

      setBranch(null);
      flushSync();
      await flush();
      expect(getCheckoutStatus.mock.calls.length).toBe(3);

      setEpoch(2);
      setBranch("two");

      flushSync();
      await flush();
      expect(getCheckoutStatus.mock.calls.length).toBe(4);
    } finally {
      dispose();
    }
  });

  it("keeps cached checkout status across brief reconnects, avoids poisoning cache on offline failure, and refreshes on restore", async () => {
    let baseRef = "refs/remotes/origin/main";
    let pending: { reject: (err: Error) => void } | null = null;
    const getCheckoutStatus = vi.fn((cwd: string) => {
      if (cwd === "/repo/offline") {
        return new Promise<Awaited<ReturnType<GitHistoryClient["getCheckoutStatus"]>>>(
          (_resolve, reject) => {
            pending = { reject };
          },
        );
      }
      return Promise.resolve({
        cwd,
        isGit: true,
        currentBranch: "one",
        baseRef,
      } as Awaited<ReturnType<GitHistoryClient["getCheckoutStatus"]>>);
    });
    const { store, setConn, setCwd, dispose } = createRoot((dispose) => {
      const [conn, setConn] = createSignal<DaemonConnState>("connected");
      const [cwd, setCwd] = createSignal<string | null>("/repo/a");
      return {
        store: createCheckoutStatusStore({
          client: () => ({ getCheckoutStatus }),
          clientEpoch: () => 1,
          connState: conn,
          cwd,
          branch: () => "one",
          enabled: () => true,
        }),
        setConn,
        setCwd,
        dispose,
      };
    });
    flushSync();
    try {
      await flush();
      expect([store.resolved(), store.status()?.baseRef]).toEqual([
        true,
        "refs/remotes/origin/main",
      ]);

      setConn("reconnecting");
      flushSync();
      expect([store.resolved(), store.status()?.baseRef]).toEqual([
        true,
        "refs/remotes/origin/main",
      ]);
      expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

      baseRef = "refs/remotes/origin/next";
      setConn("connected");
      flushSync();
      await flush();
      expect([store.resolved(), store.status()?.baseRef]).toEqual([
        true,
        "refs/remotes/origin/next",
      ]);
      expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

      setCwd("/repo/offline");
      flushSync();
      expect(store.resolved()).toBe(false);
      setConn("reconnecting");
      flushSync();
      pending!.reject(new Error("socket dropped"));
      await flush();
      expect(store.resolved()).toBe(false);
    } finally {
      dispose();
    }
  });

  it("handles independent peer transport drops without poisoning checkout status and retries on peer reconnect", async () => {
    const statusListeners = new Set<(state: { status: string }) => void>();
    let rejectNext: ((err: Error) => void) | null = null;
    let baseRef = "refs/remotes/origin/main";
    let calls = 0;
    const peerClient = {
      isConnected: true,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
      getCheckoutStatus: vi.fn((cwd: string) => {
        calls++;
        if (calls === 1) {
          return new Promise<Awaited<ReturnType<GitHistoryClient["getCheckoutStatus"]>>>(
            (_resolve, reject) => {
              rejectNext = reject;
            },
          );
        }
        return Promise.resolve({
          cwd,
          isGit: true,
          currentBranch: "feat",
          baseRef,
        } as Awaited<ReturnType<GitHistoryClient["getCheckoutStatus"]>>);
      }),
    };

    const { store, dispose } = createRoot((dispose) => ({
      store: createCheckoutStatusStore({
        client: () => peerClient as never,
        clientEpoch: () => 1,
        connState: () => "connected",
        cwd: () => "/remote/repo",
        hostId: () => "srv_gpu",
        branch: () => "feat",
        enabled: () => true,
      }),
      dispose,
    }));

    flushSync();
    try {
      expect(store.resolved()).toBe(false);
      peerClient.isConnected = false;
      for (const listener of statusListeners) listener({ status: "disconnected" });
      flushSync();
      rejectNext!(new Error("peer socket dropped"));
      await flush();
      expect(store.resolved()).toBe(false);

      peerClient.isConnected = true;
      for (const listener of statusListeners) listener({ status: "connected" });
      await flush();
      expect([store.resolved(), store.status()?.baseRef]).toEqual([
        true,
        "refs/remotes/origin/main",
      ]);

      baseRef = "refs/remotes/origin/release";
      peerClient.isConnected = false;
      for (const listener of statusListeners) listener({ status: "disconnected" });
      flushSync();
      expect(store.status()?.baseRef).toBe("refs/remotes/origin/main");
      peerClient.isConnected = true;
      for (const listener of statusListeners) listener({ status: "connected" });
      await flush();
      expect(store.status()?.baseRef).toBe("refs/remotes/origin/release");
    } finally {
      dispose();
    }
  });

  it("scrolls vertically only, never touches scrollLeft or scrollIntoView, and skips hidden/visible rows", () => {
    let scrollLeftWrites = 0;
    const scrollTo = vi.fn((opts: ScrollToOptions) => {
      if (typeof opts.top === "number") el.scrollTop = opts.top;
    });
    const el: VerticalScrollHost & { scrollLeft: number } = {
      scrollTop: 100,
      scrollHeight: 1400,
      clientHeight: 400,
      getBoundingClientRect: () => ({ top: 100, bottom: 500, height: 400 }),
      scrollTo,
      get scrollLeft() {
        return 0;
      },
      set scrollLeft(_v: number) {
        scrollLeftWrites++;
      },
    };
    const row = (top: number) => ({
      getBoundingClientRect: () => ({ top, bottom: top + 40, height: 40 }),
      scrollIntoView: vi.fn(() => {
        throw new Error("forbidden");
      }),
    });
    expect(scrollRowIntoView(el, row(490), "auto", { top: 20, bottom: 20 })).toBe(true);
    expect([el.scrollTop, scrollLeftWrites]).toEqual([150, 0]);
    expect(isRowVisibleInList(el, row(220))).toBe(true);
    expect(scrollRowIntoView(el, row(220), "smooth", { top: 20, bottom: 20 })).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
