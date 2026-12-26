import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiffState } from "@ren/client";
import type { RenDaemonClient } from "../daemon/daemon";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { compareDiffPaths, orderDiffFiles } from "./diffOrder";
import {
  ancestorFolderKeys,
  ancestorKeysForOrdered,
  buildFileTree,
  collectTreeFiles,
  createTreeCollapseState,
  DIFF_LAYOUT_STORAGE_KEY,
  diffLayoutMode,
  fileNodeKey,
  flattenVisibleNavItems,
  orderFilesForLayout,
  readDiffLayoutMode,
  resolveTreeTabbableKey,
  setDiffLayoutMode,
  syncDiffLayoutMode,
  treeKeyIntent,
  treeStructureSignature,
  writeDiffLayoutMode,
  type FileTreeNode,
} from "./fileTree";
import {
  clearLocationDiffCache,
  createLocationDiffStore,
  defaultDiffMode,
  estimateDiffFilesBytes,
  fileChangeTag,
  gitBack,
  gitDepth,
  gitViewItems,
  gitViewKey,
  gitViewLabel,
  keyedDiffLines,
  locationDiffCacheStats,
  MAX_DIFF_CACHE_BYTES,
  reuseDiffLines,
  shownChangePath,
  splitFileExtension,
  splitFilePath,
  summarizeDiffFiles,
  trimLocationDiffCache,
  type ChangesView,
  type LocationDiffFile,
} from "./locationDiff";

const TREE_SEEDS = Array.from({ length: 40 }, (_, i) => 0xa100_0001 + i * 7919);
const NAV_SEEDS = Array.from({ length: 30 }, (_, i) => 0xa200_0001 + i * 6271);
const CACHE_SEEDS = Array.from({ length: 30 }, (_, i) => 0xa300_0001 + i * 5381);
const DIFF_SEEDS = Array.from({ length: 40 }, (_, i) => 0xa400_0001 + i * 4219);

const PROTO_SEGMENTS = [
  "__proto__",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "prototype",
  "isPrototypeOf",
  "__defineGetter__",
] as const;

const EDGE_SEGMENTS = [
  ...PROTO_SEGMENTS,
  ".",
  "..",
  "src",
  "lib",
  "a",
  "b",
  "d:core:src",
  "f:README.md",
  "日本語",
  "🚀-emoji",
  "café\u0301",
  "مرحبا",
  "file with spaces.ts",
  "a\0b",
] as const;

const ADVERSARIAL_PATHS = [
  "",
  "/",
  "///",
  "./",
  ".\\",
  "..",
  "../secret.ts",
  "a/b",
  "a/b/c",
  "a/b/",
  "/a/b/c/",
  "//a///b////c.ts",
  ".\\__proto__\\constructor\\toString.ts",
  "__proto__/valueOf/hasOwnProperty",
  "__proto__",
  "constructor",
  "toString",
  "a/./b/../c.ts",
  "d:core:src",
  "f:src/a.ts",
  "src/日本語/🚀.tsx",
  `${"nested/".repeat(40)}leaf.ts`,
] as const;

function assertInvariant(condition: boolean, context: string, detail: string): asserts condition {
  if (!condition) {
    throw new Error(`gitTreeAndDiff fuzz invariant failed (${context}): ${detail}`);
  }
}

function withContext<T>(context: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes(context)) throw err;
    throw new Error(`gitTreeAndDiff fuzz threw (${context}): ${msg}`, { cause: err });
  }
}

interface PrototypeSnapshot {
  names: string[];
  symbols: symbol[];
  descriptors: Map<PropertyKey, PropertyDescriptor | undefined>;
}

function prototypeSnapshot(): PrototypeSnapshot {
  const names = Object.getOwnPropertyNames(Object.prototype).sort();
  const symbols = Object.getOwnPropertySymbols(Object.prototype);
  const descriptors = new Map<PropertyKey, PropertyDescriptor | undefined>();
  for (const key of [...names, ...symbols]) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
  }
  return { names, symbols, descriptors };
}

function expectPrototypeUnchanged(before: PrototypeSnapshot): void {
  const after = prototypeSnapshot();
  expect(after.names).toEqual(before.names);
  expect(after.symbols).toEqual(before.symbols);
  for (const [key, prev] of before.descriptors) {
    const next = after.descriptors.get(key);
    expect(next).toBeDefined();
    expect(Object.is(next?.value, prev?.value)).toBe(true);
    expect(next?.get).toBe(prev?.get);
    expect(next?.set).toBe(prev?.set);
    expect(next?.writable).toBe(prev?.writable);
    expect(next?.enumerable).toBe(prev?.enumerable);
    expect(next?.configurable).toBe(prev?.configurable);
  }
}

function generateAdversarialPath(rng: SeededPrng): string {
  if (rng.bool(0.45)) return rng.pick(ADVERSARIAL_PATHS);
  const depth = 1 + rng.int(6);
  const parts: string[] = [];
  for (let i = 0; i < depth; i++) {
    parts.push(rng.pick(EDGE_SEGMENTS));
  }
  const sep = rng.pick(["/", "/", "/", "\\", "//"]);
  const prefix = rng.pick(["", "", "./", "/", "//", ".\\"]);
  const suffix = rng.pick(["", "", "/", "\\"]);
  return `${prefix}${parts.join(sep)}${suffix}`;
}

function verifyTreeStructure<T extends { path: string }>(
  nodes: readonly FileTreeNode<T>[],
  expectedDepth: number,
  expectedParentKey: string | null,
  seenKeys: Set<string>,
  ctx: string,
): number {
  let fileCount = 0;
  let seenFile = false;
  let prevDirSegment: string | null = null;

  for (const node of nodes) {
    assertInvariant(!seenKeys.has(node.key), ctx, `duplicate node key ${JSON.stringify(node.key)}`);
    seenKeys.add(node.key);
    assertInvariant(
      node.depth === expectedDepth,
      ctx,
      `node ${node.key} expected depth ${expectedDepth}, got ${node.depth}`,
    );
    assertInvariant(
      node.parentKey === expectedParentKey,
      ctx,
      `node ${node.key} expected parentKey ${String(expectedParentKey)}, got ${String(node.parentKey)}`,
    );

    if (node.kind === "folder") {
      assertInvariant(!seenFile, ctx, `folder ${node.key} appeared after a file sibling`);
      assertInvariant(node.segments.length >= 1, ctx, `folder ${node.key} has empty segments`);
      const firstSeg = node.segments[0]!;
      if (prevDirSegment !== null) {
        assertInvariant(
          compareDiffPaths(prevDirSegment, firstSeg) < 0,
          ctx,
          `sibling folders out of order: ${prevDirSegment} before ${firstSeg}`,
        );
      }
      prevDirSegment = firstSeg;
      const childFiles = verifyTreeStructure(
        node.children,
        expectedDepth + 1,
        node.key,
        seenKeys,
        ctx,
      );
      assertInvariant(
        node.fileCount === childFiles && childFiles > 0,
        ctx,
        `folder ${node.key} fileCount=${node.fileCount} != actual ${childFiles}`,
      );
      fileCount += childFiles;
    } else {
      seenFile = true;
      fileCount++;
    }
  }
  return fileCount;
}

function makeDiffFile(
  path: string,
  hunks: LocationDiffFile["hunks"],
  overrides: Partial<LocationDiffFile> = {},
): LocationDiffFile {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions: 0,
    deletions: 0,
    hunks,
    status: "ok",
    ...overrides,
  };
}

function makeSizedDiff(name: string, payloadBytes: number): LocationDiffFile[] {
  const pathBytes = name.length * 2;
  const lineChars = Math.max(0, Math.floor((payloadBytes - pathBytes) / 2));
  return [
    makeDiffFile(name, [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        lines: [{ type: "add", content: "x".repeat(lineChars) }],
      },
    ]),
  ];
}

function makeObserve() {
  const observers: Array<{ snapshot: (s: DiffState & { subscriptionId: string }) => void }> = [];
  const observeDiff = vi.fn<RenDaemonClient["observeDiff"]>(() => ({
    subscriptionId: "sub",
    ready: new Promise<never>(() => {}),
    subscribe: (obs) => {
      observers.push(obs);
      return () => {};
    },
    release: vi.fn().mockResolvedValue(undefined),
  }));
  return { observers, observeDiff };
}

function readySnapshot(files: LocationDiffFile[]) {
  return {
    subscriptionId: "sub",
    phase: "ready" as const,
    revision: 1,
    resolved: { baseSha: "abc", headSha: "", mergeBaseSha: "" },
    diffTooLarge: false,
    files,
  };
}

afterEach(() => {
  clearLocationDiffCache();
  setDiffLayoutMode("tree", null);
});

describe("fileTree fuzz", () => {
  it("builds prototype-safe, unique-keyed, deterministic trees for adversarial paths and collisions", async () => {
    const protoBefore = prototypeSnapshot();
    let totalFiles = 0;

    for (const seed of TREE_SEEDS) {
      await runSeeded("fileTree-build", seed, (rng) => {
        for (let trial = 0; trial < 8; trial++) {
          const count = rng.int(28);
          const files: Array<{ id: number; path: string }> = [];
          for (let i = 0; i < count; i++) {
            const path =
              i > 0 && rng.bool(0.18)
                ? files[rng.int(files.length)]!.path
                : generateAdversarialPath(rng);
            files.push({ id: i, path });
          }
          if (rng.bool(0.35)) {
            files.push({ id: count, path: "a/b" }, { id: count + 1, path: "a/b/c" });
          }
          if (rng.bool(0.35)) {
            files.push(
              { id: count + 2, path: "__proto__/constructor/toString" },
              { id: count + 3, path: "__proto__/valueOf/hasOwnProperty" },
            );
          }

          const scope = rng.pick(["", "core", "supporting", "__proto__", "path"]);
          const ctx = `seed=${seed} trial=${trial} scope=${scope} paths=${JSON.stringify(files.map((f) => f.path))}`;

          const tree = withContext(ctx, () => buildFileTree(files, scope));
          const treeAgain = withContext(ctx, () => buildFileTree(files, scope));
          assertInvariant(
            JSON.stringify(tree) === JSON.stringify(treeAgain),
            ctx,
            `buildFileTree was non-deterministic`,
          );

          const seenKeys = new Set<string>();
          const accounted = verifyTreeStructure(tree, 0, null, seenKeys, ctx);
          assertInvariant(
            accounted === files.length,
            ctx,
            `accounted=${accounted} !== input=${files.length}`,
          );

          const collected = collectTreeFiles(tree);
          assertInvariant(
            collected.length === files.length,
            ctx,
            `collectTreeFiles length mismatch`,
          );
          const collectedIds = new Set(collected.map((f) => f.id));
          assertInvariant(
            collectedIds.size === files.length,
            ctx,
            `collectTreeFiles dropped or duplicated input file objects`,
          );
          totalFiles += files.length;

          const uniqueByPath = Array.from(new Map(files.map((f) => [f.path, f])).values());
          const shuffled = [...uniqueByPath];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = rng.int(i + 1);
            const tmp = shuffled[i]!;
            shuffled[i] = shuffled[j]!;
            shuffled[j] = tmp;
          }
          const mode = rng.pick(["smart", "path"] as const);
          const orderedA = orderDiffFiles(uniqueByPath, { mode });
          const orderedB = orderDiffFiles(shuffled, { mode });
          assertInvariant(
            treeStructureSignature(orderedA, mode) === treeStructureSignature(orderedB, mode),
            ctx,
            `treeStructureSignature depended on input order`,
          );
          assertInvariant(
            JSON.stringify(orderFilesForLayout(orderedA, "tree", mode).map((f) => f.path)) ===
              JSON.stringify(orderFilesForLayout(orderedB, "tree", mode).map((f) => f.path)),
            ctx,
            `orderFilesForLayout(tree) depended on input order`,
          );
          if (uniqueByPath.length > 0) {
            const target = rng.pick(uniqueByPath).path;
            const ancestors = ancestorKeysForOrdered(orderedA, target, mode);
            assertInvariant(
              new Set(ancestors).size === ancestors.length,
              ctx,
              `duplicate ancestor keys for ${target}`,
            );
          }
        }
      });
    }

    expect(totalFiles).toBeGreaterThan(0);
    expectPrototypeUnchanged(protoBefore);
  });

  it("handles navigation, collapse state, keyboard intents, and corrupt storage safely", async () => {
    const keys = [
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "Enter",
      " ",
      "Backspace",
      "Escape",
    ];
    let navSteps = 0;

    for (const seed of NAV_SEEDS) {
      await runSeeded("fileTree-nav-storage", seed, (rng) => {
        const files = Array.from({ length: 1 + rng.int(16) }, (_, i) => ({
          id: i,
          path: generateAdversarialPath(rng),
        }));
        const baseCtx = `seed=${seed} paths=${JSON.stringify(files.map((f) => f.path))}`;
        const tree = withContext(baseCtx, () => buildFileTree(files, "core"));
        const allItems = withContext(baseCtx, () => flattenVisibleNavItems([tree], new Set()));
        const folderKeys = allItems
          .filter((item) => item.kind === "folder")
          .map((item) => item.key);
        const navHistory: string[] = [];

        createRoot((dispose) => {
          const [scope, setScope] = createSignal("s1");
          const collapseState = createTreeCollapseState(scope);

          for (let step = 0; step < 18; step++) {
            const op = rng.int(5);
            const target = folderKeys.length > 0 ? rng.pick(folderKeys) : null;
            const nextScope = rng.pick(["s1", "s2"]);
            if (target !== null) {
              if (op === 0) navHistory.push(`toggle(${target})`);
              else if (op === 1) navHistory.push(`collapse(${target})`);
              else if (op === 2) navHistory.push(`expand(${target})`);
              else if (op === 3) navHistory.push(`expandMany(${target})`);
              else navHistory.push(`scope(${nextScope})`);
            }

            const selectedPath = rng.bool(0.3) ? null : rng.pick(files).path;
            const idx = rng.pick([
              -5,
              -1,
              0,
              Math.max(0, allItems.length - 1),
              allItems.length,
              allItems.length + 10,
              Number.NaN,
              Number.POSITIVE_INFINITY,
            ]);
            const key = rng.pick(keys);
            const ctx = `${baseCtx} step=${step} key=${JSON.stringify(key)} idx=${idx} ops=${navHistory.join(" -> ")}`;

            withContext(ctx, () => {
              if (target !== null) {
                if (op === 0) collapseState.toggle(target);
                else if (op === 1) collapseState.collapse(target);
                else if (op === 2) collapseState.expand(target);
                else if (op === 3) collapseState.expandMany([target]);
                else setScope(nextScope);
              }

              const visible = flattenVisibleNavItems([tree], collapseState.collapsed());
              const visibleKeys = new Set(visible.map((item) => item.key));
              assertInvariant(
                visibleKeys.size === visible.length,
                ctx,
                `flattenVisibleNavItems emitted duplicate keys`,
              );

              const ancestors = selectedPath ? ancestorFolderKeys([tree], selectedPath) : [];
              const focusedKey = rng.bool(0.4)
                ? null
                : rng.bool(0.5) && visible.length > 0
                  ? rng.pick(visible).key
                  : "missing:key";
              const tabbable = resolveTreeTabbableKey(visible, focusedKey, selectedPath, ancestors);
              if (visible.length === 0) {
                assertInvariant(tabbable === null, ctx, `non-null tabbable on empty tree`);
              } else {
                assertInvariant(
                  tabbable !== null && visibleKeys.has(tabbable),
                  ctx,
                  `tabbable key ${String(tabbable)} not in visible items`,
                );
              }

              const intent = treeKeyIntent(
                {
                  key,
                  altKey: rng.bool(0.1),
                  ctrlKey: rng.bool(0.1),
                  metaKey: rng.bool(0.1),
                  shiftKey: rng.bool(0.1),
                },
                visible,
                idx,
                { drill: rng.bool(0.5), back: rng.bool(0.5) },
              );
              if (intent?.kind === "move") {
                assertInvariant(
                  Number.isInteger(intent.index) &&
                    intent.index >= 0 &&
                    intent.index < visible.length,
                  ctx,
                  `treeKeyIntent move index out of bounds: ${intent.index} for len=${visible.length}`,
                );
              }
            });
            navSteps++;
          }
          dispose();
        });

        const rawValue = rng.pick([
          null,
          "",
          "tree",
          "list",
          "LIST",
          "__proto__",
          "constructor",
          "{}",
          "   list   ",
        ]);
        const shouldThrow = rng.bool(0.3);
        const storageCtx = `${baseCtx} storageRaw=${JSON.stringify(rawValue)} throw=${shouldThrow}`;
        const corruptStorage: Storage = {
          length: 0,
          clear: () => {},
          key: () => null,
          getItem: () => {
            if (shouldThrow) throw new Error("SecurityError");
            return rawValue;
          },
          setItem: () => {
            if (shouldThrow) throw new Error("QuotaExceededError");
          },
          removeItem: () => {
            if (shouldThrow) throw new Error("SecurityError");
          },
        };
        withContext(storageCtx, () => {
          const readMode = readDiffLayoutMode(corruptStorage);
          assertInvariant(
            readMode === "tree" || readMode === "list",
            storageCtx,
            `invalid readDiffLayoutMode=${readMode}`,
          );
          writeDiffLayoutMode(rng.pick(["tree", "list"]), corruptStorage);
          setDiffLayoutMode(rng.pick(["tree", "list"]), corruptStorage);
          const synced = syncDiffLayoutMode(corruptStorage);
          assertInvariant(
            synced === diffLayoutMode() && (synced === "tree" || synced === "list"),
            storageCtx,
            `syncDiffLayoutMode mismatch`,
          );
        });
      });
    }

    expect(navSteps).toBe(NAV_SEEDS.length * 18);
  });

  it("regression: disambiguates duplicate path keys without NUL, handles 2000-deep non-compactable trees, and clamps keyboard moves", () => {
    const dupTree = buildFileTree([
      { path: "src/a.ts" },
      { path: "src/a.ts" },
      { path: "src/a.ts#1" },
    ]);
    const visible = flattenVisibleNavItems([dupTree], new Set());
    const fileKeys = visible.filter((item) => item.kind === "file").map((item) => item.key);
    expect(fileKeys[0]).toBe(fileNodeKey("src/a.ts"));
    expect(fileKeys[2]).toBe(fileNodeKey("src/a.ts#1"));
    expect(new Set(fileKeys).size).toBe(3);
    expect(resolveTreeTabbableKey(visible, null, "src/a.ts#1", [])).toBe(fileNodeKey("src/a.ts#1"));
    for (const key of fileKeys) {
      expect(key.includes("\0")).toBe(false);
    }

    const deepFiles = Array.from({ length: 2000 }, (_, i) => ({
      path: `${"a/".repeat(i + 1)}x`,
    }));
    const deepTree = buildFileTree(deepFiles, "core");
    expect(collectTreeFiles(deepTree)).toHaveLength(2000);
    const deepVisible = flattenVisibleNavItems([deepTree], new Set());
    expect(deepVisible).toHaveLength(4000);
    expect(ancestorFolderKeys([deepTree], deepFiles[1999]!.path)).toHaveLength(2000);
    expect(
      treeStructureSignature(orderDiffFiles(deepFiles, { mode: "path" }), "path").length,
    ).toBeGreaterThan(0);

    const items = [
      { kind: "file" as const, key: "f:a", parentKey: null },
      { kind: "file" as const, key: "f:b", parentKey: null },
    ];
    const mods = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
    expect(
      treeKeyIntent({ ...mods, key: "ArrowUp" }, items, 99, { drill: false, back: false }),
    ).toEqual({
      kind: "move",
      index: 1,
    });
    expect(
      treeKeyIntent({ ...mods, key: "ArrowUp" }, items, Number.NaN, { drill: false, back: false }),
    ).toEqual({
      kind: "move",
      index: 0,
    });
    expect(
      treeKeyIntent({ ...mods, key: "ArrowDown" }, items, Number.NaN, {
        drill: false,
        back: false,
      }),
    ).toEqual({
      kind: "move",
      index: 0,
    });

    const storage = {
      getItem: (key: string) => (key === DIFF_LAYOUT_STORAGE_KEY ? "__proto__" : null),
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    };
    expect(readDiffLayoutMode(storage)).toBe("tree");
    expect(() => writeDiffLayoutMode("list", storage)).not.toThrow();
  });
});

describe("locationDiff cache budget and pure helpers fuzz", () => {
  it("enforces MAX_DIFF_CACHE_BYTES, non-negative stats, activeCwd pinning, and trim monotonicity", async () => {
    const cwds = ["/repo/alpha", "/repo/beta", "/repo/gamma", "/repo/delta", "/repo/__proto__"];
    const hosts: readonly (string | null)[] = [null, "h1", "h2"];
    const refs: readonly (string | null)[] = [null, "refs/remotes/origin/main"];
    let operations = 0;

    for (const seed of CACHE_SEEDS) {
      clearLocationDiffCache();
      await runSeeded("locationDiff-cache", seed, (rng) => {
        const { observers, observeDiff } = makeObserve();
        const { setCwd, setHostId, setBaseRef, dispose } = createRoot((d) => {
          const [cwd, setCwd] = createSignal<string | null>(cwds[0]!);
          const [hostId, setHostId] = createSignal<string | null>(null);
          const [baseRef, setBaseRef] = createSignal<string | null>(null);
          createLocationDiffStore({
            client: () => ({ observeDiff }),
            clientEpoch: () => 1,
            connState: () => "connected",
            cwd,
            hostId,
            baseRef,
            enabled: () => true,
          });
          return { setCwd, setHostId, setBaseRef, dispose: d };
        });

        try {
          const history: string[] = [];
          for (let step = 0; step < 25; step++) {
            const op = rng.int(5);

            if (op <= 2) {
              const nextCwd = rng.pick(cwds);
              const nextHost = rng.pick(hosts);
              const nextRef = rng.pick(refs);
              const targetBytes = rng.pick([
                0,
                64,
                256 * 1024,
                1024 * 1024,
                3 * 1024 * 1024,
                MAX_DIFF_CACHE_BYTES,
                MAX_DIFF_CACHE_BYTES + 1024,
              ]);
              const isError = rng.bool(0.15);
              history.push(
                `set(host=${String(nextHost)},cwd=${nextCwd},ref=${String(nextRef)},bytes=${targetBytes},err=${isError})`,
              );
              const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
              withContext(ctx, () => {
                setHostId(nextHost);
                setBaseRef(nextRef);
                setCwd(nextCwd);

                const files = targetBytes === 0 ? [] : makeSizedDiff(`f-${step}.ts`, targetBytes);
                const est = estimateDiffFilesBytes(files);
                assertInvariant(
                  Number.isInteger(est) && est >= 0,
                  ctx,
                  `invalid estimateDiffFilesBytes=${est}`,
                );
                const latest = observers.at(-1);
                if (latest) {
                  if (isError) {
                    latest.snapshot({
                      subscriptionId: "sub",
                      phase: "error",
                      revision: step,
                      error: { code: "UNKNOWN", message: "boom" },
                    });
                  } else {
                    latest.snapshot(readySnapshot(files));
                  }
                }
              });
            } else if (op === 3) {
              const target = rng.pick([
                -100,
                0,
                1024,
                Math.floor(MAX_DIFF_CACHE_BYTES * 0.25),
                Math.floor(MAX_DIFF_CACHE_BYTES * 0.5),
                MAX_DIFF_CACHE_BYTES,
                Number.NaN,
                Number.POSITIVE_INFINITY,
                Number.NEGATIVE_INFINITY,
              ]);
              const active = rng.bool(0.5) ? null : rng.pick(cwds);
              history.push(`trim(target=${String(target)},active=${String(active)})`);
              const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
              withContext(ctx, () => {
                const before = locationDiffCacheStats();
                const evicted = trimLocationDiffCache(target, active);
                const after = locationDiffCacheStats();
                assertInvariant(
                  evicted >= 0 && after.bytes <= before.bytes && after.entries <= before.entries,
                  ctx,
                  `trim was not monotonic: before=${JSON.stringify(before)} after=${JSON.stringify(after)} evicted=${evicted}`,
                );
                if (target === Number.POSITIVE_INFINITY) {
                  assertInvariant(
                    evicted === 0 && after.bytes === before.bytes,
                    ctx,
                    `Infinity trim evicted ${evicted} entries`,
                  );
                } else if (active === null) {
                  const effectiveTarget =
                    !Number.isFinite(target) || target <= 0 ? 0 : Math.floor(target);
                  assertInvariant(
                    after.bytes <= effectiveTarget,
                    ctx,
                    `unpinned trim left ${after.bytes} > ${effectiveTarget}`,
                  );
                }
              });
            } else {
              history.push("clear()");
              const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
              withContext(ctx, () => {
                clearLocationDiffCache();
                assertInvariant(
                  locationDiffCacheStats().bytes === 0 && locationDiffCacheStats().entries === 0,
                  ctx,
                  `clearLocationDiffCache did not reset stats`,
                );
              });
            }

            const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
            const stats = locationDiffCacheStats();
            assertInvariant(
              stats.bytes >= 0 &&
                stats.entries >= 0 &&
                stats.bytes <= MAX_DIFF_CACHE_BYTES &&
                stats.entries <= 32,
              ctx,
              `cache stats violated budget: ${JSON.stringify(stats)}`,
            );
            operations++;
          }
        } finally {
          dispose();
        }
      });
    }

    expect(operations).toBe(CACHE_SEEDS.length * 25);
  });

  it("handles malformed hunks, diff-line reuse, path/ext splits, and git view navigation without throwing", async () => {
    let checkedFiles = 0;

    for (const seed of DIFF_SEEDS) {
      await runSeeded("locationDiff-pure", seed, (rng) => {
        for (let trial = 0; trial < 15; trial++) {
          const path = generateAdversarialPath(rng);
          const ctx = `seed=${seed} trial=${trial} path=${JSON.stringify(path)}`;

          const splitP = splitFilePath(path);
          assertInvariant(
            splitP.dir + splitP.name === path,
            ctx,
            `splitFilePath did not reconstruct path`,
          );
          const splitE = splitFileExtension(splitP.name);
          assertInvariant(
            splitE.stem + splitE.extension === splitP.name,
            ctx,
            `splitFileExtension did not reconstruct name`,
          );

          const hunkCount = rng.int(6);
          const hunks: LocationDiffFile["hunks"] = [];
          for (let h = 0; h < hunkCount; h++) {
            const lineCount = rng.int(6);
            const lines: LocationDiffFile["hunks"][number]["lines"] = [];
            for (let l = 0; l < lineCount; l++) {
              lines.push({
                type: rng.pick(["context", "add", "remove", "header"] as const),
                content: rng.pick([
                  "",
                  "\n",
                  "const x = 1;\r\n",
                  "__proto__\n",
                  "constructor",
                  "🚀 line\n",
                ]),
              });
            }
            hunks.push({
              oldStart: rng.pick([0, 1, 2, 10, 50, -5, Number.NaN, Number.POSITIVE_INFINITY]),
              oldCount: rng.pick([0, 1, 3, -2, Number.NaN, Number.POSITIVE_INFINITY]),
              newStart: rng.pick([0, 1, 10, -1, Number.NaN]),
              newCount: rng.pick([0, 1, 3, -1]),
              lines,
            });
          }

          const file = makeDiffFile(path, hunks, {
            oldPath: rng.bool(0.3) ? rng.pick([path, "old/path.ts", ""]) : undefined,
            isNew: rng.bool(0.25),
            isDeleted: rng.bool(0.25),
            additions: rng.int(100),
            deletions: rng.int(100),
            status: rng.pick(["ok", "ok", "ok", "binary", "too_large"] as const),
          });
          const fileCtx = `${ctx} hunks=${JSON.stringify(hunks)} status=${file.status}`;

          const keyed = withContext(fileCtx, () => keyedDiffLines(file));
          assertInvariant(keyed.length > 0, fileCtx, `keyedDiffLines returned empty list`);
          const lineKeys = new Set(keyed.map((entry) => entry.key));
          assertInvariant(
            lineKeys.size === keyed.length,
            fileCtx,
            `keyedDiffLines emitted duplicate keys`,
          );
          for (const entry of keyed) {
            if (entry.line.kind === "gap") {
              assertInvariant(
                Number.isInteger(entry.line.count) && entry.line.count > 0,
                fileCtx,
                `invalid gap count ${entry.line.count}`,
              );
            }
          }

          const reused = withContext(fileCtx, () => reuseDiffLines(keyed, keyed));
          assertInvariant(
            reused.length === keyed.length,
            fileCtx,
            `reuseDiffLines changed line count`,
          );
          for (let i = 0; i < keyed.length; i++) {
            assertInvariant(
              reused[i]!.key === keyed[i]!.key && reused[i]!.line === keyed[i]!.line,
              fileCtx,
              `reuseDiffLines did not reuse identical line #${i}`,
            );
          }

          const est = estimateDiffFilesBytes([file]);
          assertInvariant(Number.isInteger(est) && est >= 0, ctx, `negative byte estimate ${est}`);
          const sum = summarizeDiffFiles([file]);
          assertInvariant(
            sum.additions === file.additions && sum.deletions === file.deletions,
            ctx,
            `summarizeDiffFiles mismatch`,
          );
          fileChangeTag(file);

          const baseRef = rng.bool(0.5) ? null : "refs/remotes/origin/main";
          const mode = defaultDiffMode({
            baseRef,
            uncommittedFiles: rng.int(4),
            uncommittedClean: rng.bool(0.5),
            branchFiles: rng.int(4),
          });
          const tab = rng.pick(["changes", "commits"] as const);
          const viewKey = gitViewKey(tab, mode);
          gitViewLabel(viewKey, baseRef);
          const items = gitViewItems({
            baseRef,
            uncommitted: { files: rng.int(5), settled: rng.bool(0.5) },
            branch: { files: rng.int(5), settled: rng.bool(0.5) },
            ahead: rng.int(5),
            behind: rng.int(5),
          });
          assertInvariant(
            items.length === (baseRef ? 3 : 2),
            ctx,
            `unexpected gitViewItems length ${items.length}`,
          );

          const view: ChangesView = {
            tab,
            path: rng.bool(0.5) ? path : null,
            sha: rng.bool(0.5) ? "abc123" : null,
          };
          const isMobile = rng.bool(0.5);
          const single = rng.bool(0.5);
          let cur = view;
          for (let step = 0; step < 3; step++) {
            const d = gitDepth(cur, isMobile, single);
            const next = gitBack(cur, isMobile, single);
            const nextD = gitDepth(next, isMobile, single);
            assertInvariant(
              d === 0 ? nextD === 0 : nextD < d,
              ctx,
              `gitBack did not decrease depth: ${d} -> ${nextD}`,
            );
            cur = next;
          }

          const paths = rng.bool(0.25) ? [] : ["a.ts", "b.ts", path];
          const picked = shownChangePath({
            picked: rng.bool(0.4) ? null : rng.pick(["a.ts", "missing.ts"]),
            previous: rng.bool(0.4) ? null : rng.pick(["b.ts", "missing.ts"]),
            paths,
            scopeChanged: rng.bool(0.4),
          });
          if (paths.length > 0) {
            assertInvariant(
              picked !== null && paths.includes(picked),
              ctx,
              `shownChangePath returned unlisted path ${String(picked)}`,
            );
          }

          checkedFiles++;
        }
      });
    }

    expect(checkedFiles).toBe(DIFF_SEEDS.length * 15);
  });

  it("regression: preserves cache on Infinity trim and normalizes malformed/out-of-order hunks", () => {
    const { observers, observeDiff } = makeObserve();
    const { dispose } = createRoot((d) => {
      createLocationDiffStore({
        client: () => ({ observeDiff }),
        clientEpoch: () => 1,
        connState: () => "connected",
        cwd: () => "/repo/a",
        enabled: () => true,
      });
      return { dispose: d };
    });
    try {
      observers[0]!.snapshot(readySnapshot(makeSizedDiff("a.ts", 1024)));
      const before = locationDiffCacheStats();
      expect(before.entries).toBe(1);
      expect(trimLocationDiffCache(Number.POSITIVE_INFINITY)).toBe(0);
      expect(locationDiffCacheStats()).toEqual(before);
    } finally {
      dispose();
    }

    const lines = keyedDiffLines(
      makeDiffFile("weird.ts", [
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
      ]),
    );
    const gaps = lines.filter((entry) => entry.line.kind === "gap");
    expect(gaps.map((g) => (g.line.kind === "gap" ? g.line.count : -1))).toEqual([9]);
  });
});
