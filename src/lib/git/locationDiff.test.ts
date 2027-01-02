import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiffState } from "../daemon/domain";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { estimateDiffFilesBytes, MAX_DIFF_CACHE_BYTES } from "./diffBytes";
import {
  clearLocationDiffCache,
  createDiffListing,
  createLocationDiffStore,
  defaultDiffMode,
  emptyChangesLabel,
  fileChangeTag,
  formatFileCount,
  formatGitCount,
  gitBack,
  gitDepth,
  gitViewItems,
  gitViewLabel,
  keyedDiffLines,
  locationDiffCacheStats,
  reuseDiffLines,
  selectGitView,
  shownChangePath,
  splitFileExtension,
  splitFilePath,
  summarizeDiffFiles,
  type LocationDiffFile,
} from "./locationDiff";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import { setIgnoreWhitespace } from "./diffWhitespace";
import { must } from "../../test/assert";

const makeFile = (overrides: Partial<LocationDiffFile> = {}): LocationDiffFile => ({
  path: "src/App.tsx",
  isNew: false,
  isDeleted: false,
  additions: 1,
  deletions: 1,
  hunks: [],
  status: "ok",
  ...overrides,
});
const makeObserve = () => {
  const observers: Array<{ snapshot: (s: DiffState & { subscriptionId: string }) => void }> = [];
  const release = vi.fn().mockResolvedValue(undefined);
  const observeDiff = vi.fn<RenDaemonClient["observeDiff"]>(() => ({
    subscriptionId: "sub",
    ready: new Promise<never>(() => {}),
    closed: new Promise<never>(() => {}),
    subscribe: (obs) => {
      observers.push(obs);
      return () => {};
    },
    release,
  }));
  return { observers, release, observeDiff };
};
const ready = (files: LocationDiffFile[]) => ({
  subscriptionId: "sub",
  phase: "ready" as const,
  revision: 1,
  resolved: { baseSha: "abc", headSha: "", mergeBaseSha: "" },
  diffTooLarge: false,
  files,
});

afterEach(() => clearLocationDiffCache());

describe("locationDiff pure helpers", () => {
  it("splits paths/extensions, summarizes counts, and maps hunks/edge states to lines", () => {
    expect(splitFileExtension("Composer.module.css")).toEqual({
      stem: "Composer.module",
      extension: ".css",
    });
    expect(splitFileExtension("README.markdown")).toEqual({
      stem: "README",
      extension: ".markdown",
    });
    expect(splitFileExtension("Dockerfile.production-linux-amd64-cuda12")).toEqual({
      stem: "Dockerfile.production-linux-amd64-cuda12",
      extension: "",
    });
    expect(splitFileExtension(".env")).toEqual({ stem: ".env", extension: "" });
    expect(splitFilePath("src/a/b.tsx")).toEqual({ dir: "src/a/", name: "b.tsx" });
    expect(
      summarizeDiffFiles([
        makeFile({ additions: 12, deletions: 3 }),
        makeFile({ additions: 4, deletions: 0 }),
      ]),
    ).toEqual({ additions: 16, deletions: 3 });
    expect(fileChangeTag(makeFile({ status: "binary" }))).toBe("Binary");
    expect(fileChangeTag(makeFile({ path: "b.ts", oldPath: "a.ts" }))).toBe("Renamed");
    expect(fileChangeTag(makeFile({ isNew: true }))).toBe("New");
    expect(emptyChangesLabel(null)).toBe("No uncommitted changes");
    expect(emptyChangesLabel("refs/remotes/origin/main")).toBe("No changes against origin/main");

    const lines = keyedDiffLines(
      makeFile({
        hunks: [
          {
            oldStart: 10,
            oldCount: 2,
            newStart: 10,
            newCount: 2,
            lines: [
              { type: "context", content: "a\n" },
              { type: "remove", content: "b\r\n" },
              { type: "add", content: "c" },
            ],
          },
          {
            oldStart: 25,
            oldCount: 1,
            newStart: 25,
            newCount: 1,
            lines: [{ type: "context", content: "end" }],
          },
        ],
      }),
    ).map((e) => e.line);
    expect(lines).toEqual([
      { kind: "gap", count: 9 },
      { kind: "context", text: "a" },
      { kind: "remove", text: "b" },
      { kind: "add", text: "c" },
      { kind: "gap", count: 13 },
      { kind: "context", text: "end" },
    ]);
    expect(must(keyedDiffLines(makeFile({ status: "too_large" }))[0]).line).toEqual({
      kind: "note",
      text: "Diff too large to display",
    });
    expect(must(keyedDiffLines(makeFile({ status: "binary", isNew: true }))[0]).line).toEqual({
      kind: "note",
      text: "New binary file",
    });
  });

  it("keeps repeated moved lines in order without reusing a row twice", () => {
    const repeated = (start: number) =>
      keyedDiffLines(
        makeFile({
          hunks: [
            {
              oldStart: 0,
              oldCount: 0,
              newStart: start,
              newCount: 10000,
              lines: Array.from({ length: 10000 }, () => ({ type: "add", content: "\n" })),
            },
          ],
        }),
      );
    const previous = repeated(1);
    const moved = reuseDiffLines(previous, repeated(20001));
    expect(moved.every((row, index) => row.line === previous[index]?.line)).toBe(true);
  });

  it("keeps the rename and link target literal and distinguishes deleted files", () => {
    const oldPath = 'old/--link #?"猫"';
    const target = "../new #?/猫";
    const lines = keyedDiffLines(
      makeFile({
        path: "link",
        oldPath,
        hunks: [
          {
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            lines: [
              { type: "remove", content: "../old" },
              { type: "add", content: target },
            ],
          },
        ],
      }),
    );
    expect(lines[0]?.line).toMatchObject({ kind: "note", text: expect.stringContaining(oldPath) });
    expect(lines.at(-1)?.line).toMatchObject({ kind: "add", text: target });
    const deleted = makeFile({ isDeleted: true });
    expect(keyedDiffLines(deleted)).not.toEqual(keyedDiffLines(makeFile()));
    expect(keyedDiffLines({ ...deleted, status: "binary" })).not.toEqual(keyedDiffLines(deleted));
  });

  it("reuses moved pairs but refreshes marks when just the other side changes", () => {
    const patch = (start: number, content: string) =>
      keyedDiffLines(
        makeFile({
          hunks: [
            {
              oldStart: start,
              newStart: start,
              oldCount: 1,
              newCount: 1,
              lines: [
                { type: "remove", content: "let total = 10;" },
                { type: "add", content },
              ],
            },
          ],
        }),
      );
    const prev = patch(5, "let total = 20;");
    const moved = reuseDiffLines(prev, patch(8, "let total = 20;"));
    expect(moved[1]?.line).toBe(prev[1]?.line);
    expect(moved[2]?.line).toBe(prev[2]?.line);
    for (const start of [5, 8]) {
      const changed = patch(start, "let count = 10;");
      const next = reuseDiffLines(prev, changed);
      expect(next).toEqual(changed);
      expect(next[1]?.line).toMatchObject({
        segments: expect.arrayContaining([{ changed: true, text: "total" }]),
      });
    }
  });

  it("reuses diff line objects stably by position first then text, and handles git view/depth/navigation", () => {
    const hunk = (start: number, content: string) => ({
      oldStart: start,
      oldCount: 1,
      newStart: start,
      newCount: 1,
      lines: [{ type: "add" as const, content }],
    });
    const prev = keyedDiffLines(makeFile({ hunks: [hunk(5, "x")] }));
    const moved = keyedDiffLines(makeFile({ hunks: [hunk(8, "x")] }));
    expect(must(reuseDiffLines(prev, moved)[1]).line).toBe(must(prev[1]).line);

    const base = {
      baseRef: "refs/remotes/origin/main",
      uncommittedFiles: 0,
      uncommittedClean: true,
      branchFiles: 9,
    };
    expect(defaultDiffMode(base)).toBe("branch");
    expect(defaultDiffMode({ ...base, uncommittedClean: false })).toBe("uncommitted");
    expect(defaultDiffMode({ ...base, baseRef: null })).toBe("uncommitted");
    expect(
      shownChangePath({
        picked: "c.ts",
        previous: "c.ts",
        paths: new Map([
          ["a.ts", 0],
          ["c.ts", 1],
        ]),
        scopeChanged: true,
      }),
    ).toBe("a.ts");
    expect(
      shownChangePath({
        picked: "gone.ts",
        previous: "c.ts",
        paths: new Map([
          ["a.ts", 0],
          ["c.ts", 1],
        ]),
        scopeChanged: false,
      }),
    ).toBe("c.ts");

    const fileView = { tab: "commits" as const, sha: "abc", path: "src/a.ts" };
    expect([
      gitDepth(fileView, true),
      gitDepth(fileView, false),
      gitDepth(fileView, false, true),
    ]).toEqual([2, 1, 0]);
    expect(gitBack(fileView, true)).toEqual({ tab: "commits", sha: "abc", path: null });
    const items = (ahead: number, behind: number) =>
      gitViewItems({
        baseRef: "refs/remotes/origin/main",
        uncommitted: { files: 2, settled: true },
        branch: { files: 1, settled: true },
        ahead,
        behind,
      });
    expect(items(3, 0).map((i) => i.id)).toEqual(["uncommitted", "branch", "commits"]);
    expect(
      [items(0, 0), items(3, 0), items(0, 5), items(2, 5)].map((list) => must(list[2]).count),
    ).toEqual([undefined, "3 ahead", "5 behind", "2 ahead, 5 behind"]);
    expect(gitViewLabel("branch", null)).toBe("Uncommitted");

    let mode: "uncommitted" | "branch" = "uncommitted";
    const onViewChange = vi.fn();
    selectGitView({
      view: { tab: "changes", path: "a.ts", sha: null },
      diff: { mode: () => mode, setMode: (m) => (mode = m) },
      key: "branch",
      onViewChange,
    });
    expect([mode, onViewChange.mock.calls[0]?.[0]]).toEqual([
      "branch",
      { tab: "changes", path: null, sha: null },
    ]);

    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    expect(formatGitCount(1_000_000)).toBe("1,000,000");
    expect([formatFileCount(0), formatFileCount(1), formatFileCount(1_000_000)]).toEqual([
      "0 files",
      "1 file",
      "1,000,000 files",
    ]);
    expect(formatFileCount(2, pseudo)).toBe(pseudo.t("format.git.fileCount", { count: 2 }));
    expect(emptyChangesLabel(null, pseudo)).toBe(pseudo.t("format.git.empty.uncommitted"));
    expect(must(keyedDiffLines(makeFile({ status: "too_large" }), pseudo)[0]).line).toEqual({
      kind: "note",
      text: pseudo.t("format.git.note.tooLarge"),
    });
    const pseudoItems = gitViewItems({
      baseRef: "refs/remotes/origin/main",
      uncommitted: { files: 1, settled: true },
      branch: { files: 2, settled: true },
      ahead: 3,
      behind: 1,
      translator: pseudo,
    });
    expect(must(pseudoItems[2]).count).toBe(
      pseudo.t("locations.git.aheadBehind", {
        ahead: pseudo.t("locations.git.ahead", { count: 3 }),
        behind: pseudo.t("locations.git.behind", { count: 1 }),
      }),
    );
  });
});

describe("createLocationDiffStore & byte cache", () => {
  it("resubscribes both comparisons without mixing whitespace modes or accepting late snapshots", () => {
    const { observeDiff, observers, release } = makeObserve();
    const { store, listing, dispose } = createRoot((dispose) => {
      const store = createLocationDiffStore({
        client: () => ({ observeDiff }),
        clientEpoch: () => 1,
        connState: () => "connected",
        cwd: () => "/repo",
        baseRef: () => "main",
        enabled: () => true,
        includeBodies: () => true,
      });
      return { store, listing: createDiffListing(() => store), dispose };
    });
    flushSync();
    try {
      const modes = () => observeDiff.mock.calls.map(([compare]) => compare.ignoreWhitespace);
      expect(modes()).toEqual([false, false]);
      const exact = makeFile();
      const filtered = makeFile({ additions: 0, deletions: 0 });
      const ordinaryNote = keyedDiffLines(filtered);
      const emptyNew = makeFile({ isNew: true });
      const newNote = keyedDiffLines(emptyNew);
      must(observers[0]).snapshot(ready([exact]));
      flushSync();
      must(observers[1]).snapshot(ready([exact]));
      flushSync();
      setIgnoreWhitespace(true);
      flushSync();
      expect(modes()).toEqual([false, false, true, true]);
      expect(release).toHaveBeenCalledTimes(2);
      must(observers[0]).snapshot(ready([exact]));
      flushSync();
      expect([store.files(), store.branch.files()]).toEqual([[], []]);
      expect(listing().files.map((file) => file.path)).toEqual([exact.path]);
      expect(listing().source.ignoreWhitespace).toBe(false);
      must(observers[2]).snapshot(ready([filtered]));
      flushSync();
      expect(listing().source.ignoreWhitespace).toBe(true);
      expect(store.files()).toEqual([filtered]);
      expect(keyedDiffLines(filtered)).not.toEqual(ordinaryNote);
      expect(keyedDiffLines(filtered)[0]?.line).toMatchObject({ kind: "note" });
      expect(keyedDiffLines(emptyNew)).toEqual(newNote);
      setIgnoreWhitespace(false);
      flushSync();
      expect(store.files()).toEqual([]);
      expect(modes().slice(-2)).toEqual([false, false]);
    } finally {
      dispose();
      setIgnoreWhitespace(false);
      flushSync();
    }
  });

  it("subscribes only when enabled, drops stale snapshots after cwd switch, reports errors, and watches both modes", () => {
    const { observers, release, observeDiff } = makeObserve();
    const { store, setEnabled, setCwd, setConn, setBaseRef, dispose } = createRoot((d) => {
      const [enabled, setEnabled] = createSignal(false);
      const [cwd, setCwd] = createSignal<string | null>("/repo/a");
      const [conn, setConn] = createSignal<DaemonConnState>("connected");
      const [baseRef, setBaseRef] = createSignal<string | null>("refs/remotes/origin/main");
      return {
        store: createLocationDiffStore({
          client: () => ({ observeDiff }),
          clientEpoch: () => 1,
          connState: conn,
          cwd,
          enabled,
          includeBodies: () => true,
          baseRef,
        }),
        setEnabled,
        setCwd,
        setConn,
        setBaseRef,
        dispose: d,
      };
    });
    flushSync();
    try {
      expect(observeDiff).not.toHaveBeenCalled();
      setEnabled(true);
      flushSync();
      expect(observeDiff).toHaveBeenCalledTimes(2);
      must(observers[0]).snapshot(ready([makeFile({ path: "dirty.ts" })]));
      flushSync();
      must(observers[1]).snapshot(ready([makeFile({ path: "branch.ts" })]));
      flushSync();
      expect(store.files().map((f) => f.path)).toEqual(["dirty.ts"]);
      expect(observeDiff.mock.calls[0]?.[0]).not.toHaveProperty("includeBodies");
      expect(observeDiff.mock.calls[1]?.[0]).toMatchObject({ includeBodies: false });
      store.setMode("branch");
      flushSync();
      expect(observeDiff.mock.calls[2]?.[0]).toMatchObject({ includeBodies: false });
      expect(observeDiff.mock.calls[3]?.[0]).not.toHaveProperty("includeBodies");
      must(observers[3]).snapshot(ready([makeFile({ path: "branch.ts" })]));
      flushSync();
      expect(store.files().map((f) => f.path)).toEqual(["branch.ts"]);
      setBaseRef(null);
      flushSync();
      must(observers.at(-1)).snapshot(ready([makeFile({ path: "dirty.ts" })]));
      flushSync();
      expect([store.mode(), store.files().map((f) => f.path)]).toEqual([
        "uncommitted",
        ["dirty.ts"],
      ]);

      const stale = observers.at(-1);
      setCwd("/repo/b");
      flushSync();
      must(stale).snapshot(ready([makeFile({ path: "stale.ts" })]));
      flushSync();
      expect(store.files()).toEqual([]);

      observers.at(-1)!.snapshot({
        subscriptionId: "sub",
        phase: "error",
        revision: 0,
        error: { code: "UNKNOWN", message: "Git failed" },
      });
      flushSync();
      expect([store.files(), store.error()]).toEqual([[], "Git failed"]);
      expect(release).toHaveBeenCalled();
      setConn("error");
      flushSync();
      expect([store.loading(), store.error(), store.offline()]).toEqual([false, null, true]);
    } finally {
      dispose();
    }
  });

  it("keeps its files and subscription through a reconnect, and shows loading instead of an error while cold", () => {
    const { observers, release, observeDiff } = makeObserve();
    const { store, setConn, setCwd, setOnline, dispose } = createRoot((d) => {
      const [conn, setConn] = createSignal<DaemonConnState>("connecting");
      const [cwd, setCwd] = createSignal<string | null>("/repo/a");
      const [online, setOnline] = createSignal(true);
      const client = { observeDiff };
      return {
        store: createLocationDiffStore({
          client: () => (online() ? client : null),
          clientEpoch: () => 1,
          connState: conn,
          cwd,
          enabled: () => true,
          includeBodies: () => true,
        }),
        setConn,
        setCwd,
        setOnline,
        dispose: d,
      };
    });
    const status = () => [store.files().map((f) => f.path), store.loading(), store.error()];
    flushSync();
    try {
      expect(status()).toEqual([[], true, null]);
      setConn("connected");
      flushSync();
      must(observers[0]).snapshot(ready([makeFile({ path: "kept.ts" })]));
      flushSync();
      clearLocationDiffCache();
      setConn("reconnecting");
      flushSync();
      expect(status()).toEqual([["kept.ts"], false, null]);
      must(observers[0]).snapshot({
        subscriptionId: "",
        phase: "loading",
        revision: 0,
        entries: [],
      });
      flushSync();
      setConn("connected");
      flushSync();
      expect(status()).toEqual([["kept.ts"], false, null]);
      expect([observeDiff.mock.calls.length, release.mock.calls.length]).toEqual([1, 0]);

      setConn("reconnecting");
      flushSync();
      setCwd("/repo/cold");
      flushSync();
      expect(status()).toEqual([[], true, null]);
      must(observers[1]).snapshot(ready([makeFile({ path: "cold.ts" })]));
      flushSync();
      expect(status()).toEqual([["cold.ts"], false, null]);
      setOnline(false);
      flushSync();
      setCwd("/repo/peer");
      flushSync();
      expect(status()).toEqual([[], true, null]);
    } finally {
      dispose();
    }
  });

  it("settles revisited cached clean worktrees immediately without trusting uncached or stale-dirty clean hints", () => {
    const { observers, observeDiff } = makeObserve();
    const { store, setCwd, setIsClean, dispose } = createRoot((d) => {
      const [cwd, setCwd] = createSignal<string | null>("/repo/clean");
      const [isClean, setIsClean] = createSignal(true);
      return {
        store: createLocationDiffStore({
          client: () => ({ observeDiff }),
          clientEpoch: () => 1,
          connState: () => "connected",
          cwd,
          enabled: () => true,
          includeBodies: () => true,
          isClean,
        }),
        setCwd,
        setIsClean,
        dispose: d,
      };
    });
    flushSync();
    try {
      expect([store.uncommitted.settled(), store.uncommitted.loading()]).toEqual([false, false]);
      must(observers[0]).snapshot(ready([]));
      flushSync();
      expect(store.uncommitted.settled()).toBe(true);

      setIsClean(false);
      flushSync();
      setCwd("/repo/dirty");
      flushSync();
      must(observers[1]).snapshot(ready([makeFile({ path: "a.ts" })]));
      flushSync();
      expect(store.uncommitted.files().map((f) => f.path)).toEqual(["a.ts"]);

      setIsClean(true);
      flushSync();
      setCwd("/repo/clean");
      flushSync();
      expect([
        store.uncommitted.settled(),
        store.uncommitted.loading(),
        store.uncommitted.files(),
      ]).toEqual([true, false, []]);

      setCwd("/repo/dirty");
      flushSync();
      expect([
        store.uncommitted.settled(),
        store.uncommitted.loading(),
        store.uncommitted.files(),
      ]).toEqual([false, false, []]);
    } finally {
      dispose();
    }
  });

  it("evicts oldest diffs past MAX_DIFF_CACHE_BYTES and skips oversized diffs", () => {
    const { observers, observeDiff } = makeObserve();
    const { store, setCwd, dispose } = createRoot((d) => {
      const [cwd, setCwd] = createSignal<string | null>("/repo/1");
      return {
        store: createLocationDiffStore({
          client: () => ({ observeDiff }),
          clientEpoch: () => 1,
          connState: () => "connected",
          cwd,
          enabled: () => true,
          includeBodies: () => true,
        }),
        setCwd,
        dispose: d,
      };
    });
    const big = (name: string, chars: number) =>
      makeFile({
        path: name,
        hunks: [
          {
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            lines: [{ type: "add", content: "a".repeat(chars) }],
          },
        ],
      });
    flushSync();
    try {
      const chunk = [big("a.ts", 512 * 1024 * 3)];
      expect(estimateDiffFilesBytes(chunk)).toBe((4 + 512 * 1024 * 3) * 2);
      must(observers[0]).snapshot(ready(chunk));
      flushSync();
      setCwd("/repo/2");
      flushSync();
      must(observers[1]).snapshot(ready([big("b.ts", 512 * 1024 * 3)]));
      flushSync();
      setCwd("/repo/3");
      flushSync();
      must(observers[2]).snapshot(ready([big("c.ts", 512 * 1024 * 3)]));
      flushSync();
      expect(locationDiffCacheStats().entries).toBe(2);
      expect(locationDiffCacheStats().bytes).toBeLessThanOrEqual(MAX_DIFF_CACHE_BYTES);
      expect(store.files()[0]?.path).toBe("c.ts");
      setCwd("/repo/4");
      flushSync();
      must(observers[3]).snapshot(ready([big("huge.ts", MAX_DIFF_CACHE_BYTES)]));
      flushSync();
      expect(locationDiffCacheStats().entries).toBe(2);
      clearLocationDiffCache();
      expect(locationDiffCacheStats()).toEqual({ entries: 0, bytes: 0 });
      expect(store.files()).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  it("normalizes malformed and out-of-order hunks without duplicate keys or invalid gaps", () => {
    const lines = keyedDiffLines(
      makeFile({
        path: "weird.ts",
        hunks: [
          {
            oldStart: 10,
            oldCount: 5,
            newStart: 10,
            newCount: 5,
            lines: [{ type: "context", content: "ten\n" }],
          },
          {
            oldStart: 2,
            oldCount: 2,
            newStart: 2,
            newCount: 2,
            lines: [{ type: "context", content: "two\n" }],
          },
          {
            oldStart: 12,
            oldCount: 1,
            newStart: 12,
            newCount: 1,
            lines: [{ type: "context", content: "twelve\n" }],
          },
          {
            oldStart: Number.POSITIVE_INFINITY,
            oldCount: -5,
            newStart: Number.NaN,
            newCount: 0,
            lines: [{ type: "add", content: "inf\n" }],
          },
        ],
      }),
    );
    expect(new Set(lines.map((entry) => entry.key)).size).toBe(lines.length);
    const gaps = lines.filter((entry) => entry.line.kind === "gap");
    expect(gaps.map((g) => (g.line.kind === "gap" ? g.line.count : -1))).toEqual([9]);
  });

  it("isolates summary-only cache from full diffCache across false -> true -> false upgrades", () => {
    const { observers, observeDiff } = makeObserve();
    const { store, setView, setConn, dispose } = createRoot((d) => {
      const [view, setView] = createSignal<{ tab: string; path: string | null } | null>(null);
      const [conn, setConn] = createSignal<DaemonConnState>("connected");
      return {
        store: createLocationDiffStore({
          client: () => ({ observeDiff }),
          clientEpoch: () => 1,
          connState: conn,
          cwd: () => "/repo/summary",
          enabled: () => true,
          includeBodies: () => view() !== null,
        }),
        setView,
        setConn,
        dispose: d,
      };
    });
    const fullHunks = [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        lines: [{ type: "add" as const, content: "const x = 1;" }],
      },
    ];
    flushSync();
    try {
      expect(observeDiff.mock.calls[0]?.[0]).toMatchObject({ includeBodies: false });
      must(observers[0]).snapshot(ready([makeFile({ path: "a.ts", additions: 5, deletions: 2 })]));
      flushSync();
      expect(store.files()).toHaveLength(1);
      expect(store.files()[0]?.additions).toBe(5);
      expect(locationDiffCacheStats()).toEqual({ entries: 0, bytes: 0 });

      setView({ tab: "changes", path: null });
      flushSync();
      expect(observeDiff.mock.calls[1]?.[0]).not.toHaveProperty("includeBodies");
      expect(store.loading()).toBe(true);
      expect(store.files()).toEqual([]);
      expect(store.uncommitted.summary?.()).toMatchObject({
        loading: false,
        settled: true,
        files: [{ path: "a.ts", additions: 5, deletions: 2 }],
      });

      setView({ tab: "changes", path: "a.ts" });
      flushSync();
      setView({ tab: "commits", path: null });
      flushSync();
      expect(observeDiff).toHaveBeenCalledTimes(2);

      must(observers[1]).snapshot(
        ready([makeFile({ path: "a.ts", additions: 5, deletions: 2, hunks: fullHunks })]),
      );
      flushSync();
      expect(store.loading()).toBe(false);
      expect(store.files()[0]?.hunks).toEqual(fullHunks);
      expect(locationDiffCacheStats().entries).toBe(1);

      setView(null);
      flushSync();
      expect(store.loading()).toBe(false);
      expect(store.files()[0]?.additions).toBe(5);

      must(observers[2]).snapshot(ready([makeFile({ path: "a.ts", additions: 5, deletions: 2 })]));
      flushSync();
      expect(store.files()[0]?.additions).toBe(5);
      expect(locationDiffCacheStats().entries).toBe(0);

      setConn("error");
      flushSync();
      setView({ tab: "changes", path: null });
      flushSync();
      expect(store.settled()).toBe(false);
      expect(store.offline()).toBe(true);
      expect(store.files()).toEqual([]);
      expect(store.uncommitted.summary?.()).toMatchObject({
        settled: true,
        offline: false,
        files: [{ path: "a.ts", additions: 5, deletions: 2 }],
      });

      setConn("connected");
      flushSync();
      expect(store.loading()).toBe(true);
      expect(store.files()).toEqual([]);
    } finally {
      dispose();
    }
  });

  it("retains full hunks in createDiffListing during summary downgrade and waits for fresh bodies on reopen", () => {
    const { observers, release, observeDiff } = makeObserve();
    const { store, listing, setView, dispose } = createRoot((d) => {
      const [view, setView] = createSignal<{ tab: string } | null>({ tab: "changes" });
      const store = createLocationDiffStore({
        client: () => ({ observeDiff }),
        clientEpoch: () => 1,
        connState: () => "connected",
        cwd: () => "/repo/exit",
        enabled: () => true,
        includeBodies: () => view() !== null,
      });
      return {
        store,
        listing: createDiffListing(
          () => store,
          () => false,
        ),
        setView,
        dispose: d,
      };
    });
    const firstHunks = [
      {
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: 1,
        lines: [{ type: "add" as const, content: "const added = 1;" }],
      },
    ];
    const secondHunks = [
      {
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: 1,
        lines: [{ type: "add" as const, content: "const added = 2;" }],
      },
    ];
    flushSync();
    try {
      must(observers[0]).snapshot(
        ready([makeFile({ path: "a.ts", additions: 1, deletions: 0, hunks: firstHunks })]),
      );
      flushSync();
      expect(keyedDiffLines(must(listing().files[0])).map((l) => l.line)).toEqual([
        { kind: "add", text: "const added = 1;" },
      ]);

      setView(null);
      flushSync();
      expect(release).toHaveBeenCalledTimes(1);
      expect(observeDiff.mock.calls[1]?.[0]).toMatchObject({ includeBodies: false });
      expect(keyedDiffLines(must(listing().files[0])).map((l) => l.line)).toEqual([
        { kind: "add", text: "const added = 1;" },
      ]);

      must(observers[1]).snapshot(
        ready([makeFile({ path: "a.ts", additions: 1, deletions: 0, hunks: [] })]),
      );
      flushSync();
      expect(keyedDiffLines(must(listing().files[0])).map((l) => l.line)).toEqual([
        { kind: "add", text: "const added = 1;" },
      ]);

      setView({ tab: "changes" });
      flushSync();
      expect(store.loading()).toBe(true);
      expect(listing().files).toEqual([]);

      must(observers[2]).snapshot(
        ready([makeFile({ path: "a.ts", additions: 1, deletions: 0, hunks: secondHunks })]),
      );
      flushSync();
      expect(keyedDiffLines(must(listing().files[0])).map((l) => l.line)).toEqual([
        { kind: "add", text: "const added = 2;" },
      ]);
    } finally {
      dispose();
    }
  });

  it("gates includeBodies strictly to the active diff mode", () => {
    const { observeDiff } = makeObserve();
    const { store, setIncludeBodies, dispose } = createRoot((d) => {
      const [includeBodies, setIncludeBodies] = createSignal(true);
      return {
        store: createLocationDiffStore({
          client: () => ({ observeDiff }),
          clientEpoch: () => 1,
          connState: () => "connected",
          cwd: () => "/repo/mode-gate",
          baseRef: () => "main",
          enabled: () => true,
          includeBodies,
        }),
        setIncludeBodies,
        dispose: d,
      };
    });
    flushSync();
    try {
      expect(observeDiff).toHaveBeenCalledTimes(2);
      expect(observeDiff.mock.calls[0]?.[0]).toMatchObject({ base: { rev: "HEAD" } });
      expect(observeDiff.mock.calls[0]?.[0]).not.toHaveProperty("includeBodies");
      expect(observeDiff.mock.calls[1]?.[0]).toMatchObject({
        base: { rev: "main" },
        includeBodies: false,
      });

      store.setMode("branch");
      flushSync();
      expect(observeDiff).toHaveBeenCalledTimes(4);
      expect(observeDiff.mock.calls[2]?.[0]).toMatchObject({
        base: { rev: "HEAD" },
        includeBodies: false,
      });
      expect(observeDiff.mock.calls[3]?.[0]).toMatchObject({ base: { rev: "main" } });
      expect(observeDiff.mock.calls[3]?.[0]).not.toHaveProperty("includeBodies");

      setIncludeBodies(false);
      flushSync();
      expect(observeDiff).toHaveBeenCalledTimes(5);
      expect(observeDiff.mock.calls[4]?.[0]).toMatchObject({
        base: { rev: "main" },
        includeBodies: false,
      });
    } finally {
      dispose();
    }
  });
});
