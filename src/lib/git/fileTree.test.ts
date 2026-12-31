import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { orderDiffFiles } from "./diffOrder";
import {
  ancestorFolderKeys,
  bindDiffTreeAncestors,
  buildFileTree,
  buildOrderedFileTree,
  collectSectionFiles,
  collectTreeFiles,
  createOrderedDiffTree,
  createTreeCollapseState,
  DIFF_LAYOUT_STORAGE_KEY,
  diffLayoutMode,
  fileNodeKey,
  flattenVisibleNavItems,
  folderNodeKey,
  readDiffLayoutMode,
  resolveTreeScope,
  resolveTreeTabbableKey,
  setDiffLayoutMode,
  syncDiffLayoutMode,
  treeKeyIntent,
  writeDiffLayoutMode,
  type FileTreeFolderNode,
  type FileTreeNode,
  type TreeNavItem,
} from "./fileTree";
import { must } from "../../test/assert";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const k = (key: string, mods = {}) => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

afterEach(() => {
  setDiffLayoutMode("tree", null);
  flushSync();
});

describe("buildFileTree", () => {
  it("compacts single-child directory chains and splits only where paths diverge", () => {
    const files = [
      { path: "src/components/git/GitView.tsx" },
      { path: "src/components/git/gitNav.tsx" },
      { path: "src/components/git/tree/FileTree.tsx" },
      { path: "src/components/ui/SectionHeader.tsx" },
      { path: "src/lib/git/diffOrder.ts" },
      { path: "src/lib/git/fileTree.ts" },
    ];
    const tree = buildFileTree(files);
    expect(tree).toHaveLength(1);
    const src = tree[0] as FileTreeFolderNode<(typeof files)[number]>;
    expect(src).toMatchObject({
      kind: "folder",
      key: "d::src",
      path: "src",
      prefix: "",
      name: "src",
      depth: 0,
      parentKey: null,
      fileCount: 6,
    });
    expect(
      src.children.map((child) =>
        child.kind === "folder" ? child.prefix + child.name : child.name,
      ),
    ).toEqual(["components", "lib/git"]);

    const components = src.children[0] as FileTreeFolderNode<(typeof files)[number]>;
    expect(components).toMatchObject({
      path: "src/components",
      prefix: "",
      name: "components",
      depth: 1,
      parentKey: "d::src",
      fileCount: 4,
    });
    const git = components.children[0] as FileTreeFolderNode<(typeof files)[number]>;
    expect(git).toMatchObject({
      path: "src/components/git",
      depth: 2,
      fileCount: 3,
    });
    expect(
      git.children.map((c) => (c.kind === "folder" ? `dir:${c.name}` : `file:${c.name}`)),
    ).toEqual(["dir:tree", "file:GitView.tsx", "file:gitNav.tsx"]);

    const libGit = src.children[1] as FileTreeFolderNode<(typeof files)[number]>;
    expect(libGit).toMatchObject({
      path: "src/lib/git",
      prefix: "lib/",
      name: "git",
      depth: 1,
      fileCount: 2,
    });
  });

  it("places root-level files at depth 0 after top-level folders without a synthetic root", () => {
    const files = [
      { path: "README.md" },
      { path: "AGENTS.md" },
      { path: "src/lib/git/fileTree.ts" },
    ];
    const tree = buildFileTree(files);
    expect(tree.map((n) => (n.kind === "folder" ? `${n.prefix}${n.name}` : n.name))).toEqual([
      "src/lib/git",
      "README.md",
      "AGENTS.md",
    ]);
    expect(tree[0]).toMatchObject({
      kind: "folder",
      depth: 0,
      fileCount: 1,
      prefix: "src/lib/",
      name: "git",
    });
    expect(tree[1]).toMatchObject({ kind: "file", depth: 0, parentKey: null, path: "README.md" });
    expect(tree[2]).toMatchObject({ kind: "file", depth: 0, parentKey: null, path: "AGENTS.md" });
  });

  it("keeps similar-prefix sibling directories separate and handles backslashes, leading ./, and renames", () => {
    const files = [
      { path: "src/git-utils/b.ts", oldPath: "src/git-utils/old-b.ts" },
      { path: "./src/git/a.ts" },
      { path: "docs\\guide\\intro.md" },
    ];
    const tree = buildFileTree(files);
    expect(tree.map((n) => (n.kind === "folder" ? `${n.prefix}${n.name}` : n.name))).toEqual([
      "docs/guide",
      "src",
    ]);
    const src = tree[1] as FileTreeFolderNode<(typeof files)[number]>;
    expect(src.children.map((n) => n.name)).toEqual(["git", "git-utils"]);
    const gitUtils = src.children[1] as FileTreeFolderNode<(typeof files)[number]>;
    expect(gitUtils.children[0]).toMatchObject({
      kind: "file",
      key: "f:src/git-utils/b.ts",
      path: "src/git-utils/b.ts",
      file: { path: "src/git-utils/b.ts", oldPath: "src/git-utils/old-b.ts" },
    });
    const git = src.children[0] as FileTreeFolderNode<(typeof files)[number]>;
    expect(git.children[0]).toMatchObject({
      kind: "file",
      key: "f:./src/git/a.ts",
      path: "./src/git/a.ts",
      name: "a.ts",
    });
  });

  it("uses disjoint keys for folders and files even when a filename looks like a folder key", () => {
    const files = [{ path: "src/a.ts" }, { path: "d:core:src" }, { path: "folder:src" }];
    const tree = buildFileTree(files, "core");
    expect(tree.map((n) => n.key)).toEqual([
      folderNodeKey("core", "src"),
      fileNodeKey("d:core:src"),
      fileNodeKey("folder:src"),
    ]);
    expect(new Set(tree.map((n) => n.key)).size).toBe(3);
  });

  it("keeps Smart scope stable when ungrouped", () => {
    const onlyCore = orderDiffFiles([{ path: "src/lib/a.ts" }, { path: "src/lib/b.ts" }], {
      mode: "smart",
    });
    expect(resolveTreeScope(onlyCore, "smart")).toBe("core");
    expect(resolveTreeScope(onlyCore, "path")).toBe("path");
  });

  it("scopes folder keys per Smart bucket and orders files consistently for Tree vs List", () => {
    const sample = [
      { path: "AGENTS.md" },
      { path: "src/lib/git/diffOrder.ts" },
      { path: "src/lib/git/diffOrder.test.ts" },
      { path: "docs/DESIGN_SYSTEM.md" },
    ];
    const smart = orderDiffFiles(sample, { mode: "smart" });
    const coreTree = buildFileTree(must(smart.groups[0]).files, must(smart.groups[0]).id);
    const supportingTree = buildFileTree(must(smart.groups[1]).files, must(smart.groups[1]).id);
    expect(must(coreTree[0]).key).toBe("d:core:src/lib/git");
    expect(must(supportingTree[1]).key).toBe("d:supporting:src/lib/git");
    expect(must(coreTree[0]).key).not.toBe(must(supportingTree[1]).key);

    expect(collectSectionFiles(buildOrderedFileTree(smart, "smart")).map((f) => f.path)).toEqual([
      "src/lib/git/diffOrder.ts",
      "docs/DESIGN_SYSTEM.md",
      "src/lib/git/diffOrder.test.ts",
      "AGENTS.md",
    ]);
    expect(smart.files.map((f) => f.path)).toEqual([
      "src/lib/git/diffOrder.ts",
      "AGENTS.md",
      "docs/DESIGN_SYSTEM.md",
      "src/lib/git/diffOrder.test.ts",
    ]);
    expect(collectTreeFiles(supportingTree).map((f) => f.path)).toEqual([
      "docs/DESIGN_SYSTEM.md",
      "src/lib/git/diffOrder.test.ts",
      "AGENTS.md",
    ]);
  });

  it("returns empty array for empty input", () => {
    expect(buildFileTree([])).toEqual([]);
  });
});

describe("tree visibility, ancestors, and tabbable resolution", () => {
  const sample = [
    { path: "src/components/git/GitView.tsx" },
    { path: "src/components/ui/Button.tsx" },
    { path: "README.md" },
  ];
  const tree: readonly FileTreeNode<(typeof sample)[number]>[] = buildFileTree(sample);

  it("hides descendants of collapsed folders and resolves ancestor keys", () => {
    const allVisible = flattenVisibleNavItems([tree], new Set());
    expect(allVisible.map((item) => item.key)).toEqual([
      "d::src/components",
      "d::src/components/git",
      "f:src/components/git/GitView.tsx",
      "d::src/components/ui",
      "f:src/components/ui/Button.tsx",
      "f:README.md",
    ]);

    const collapsed = new Set(["d::src/components/git"]);
    const partial = flattenVisibleNavItems([tree], collapsed);
    expect(partial.map((item) => item.key)).toEqual([
      "d::src/components",
      "d::src/components/git",
      "d::src/components/ui",
      "f:src/components/ui/Button.tsx",
      "f:README.md",
    ]);

    const ancestors = ancestorFolderKeys([tree], "src/components/git/GitView.tsx");
    expect(ancestors).toEqual(["d::src/components", "d::src/components/git"]);

    expect(resolveTreeTabbableKey(partial, null, "src/components/git/GitView.tsx", ancestors)).toBe(
      "d::src/components/git",
    );
    expect(
      resolveTreeTabbableKey(
        flattenVisibleNavItems([tree], new Set(["d::src/components"])),
        null,
        "src/components/git/GitView.tsx",
        ancestors,
      ),
    ).toBe("d::src/components");
    expect(
      resolveTreeTabbableKey(allVisible, "f:README.md", "src/components/ui/Button.tsx", []),
    ).toBe("f:README.md");
  });

  it("finds ancestors across grouped Smart ordered files", () => {
    const ordered = orderDiffFiles(sample, { mode: "smart" });
    const trees = buildOrderedFileTree(ordered, "smart").map((section) => section.nodes);
    expect(ancestorFolderKeys(trees, "src/components/git/GitView.tsx")).toEqual([
      "d:core:src/components",
      "d:core:src/components/git",
    ]);
    expect(ancestorFolderKeys(trees, "README.md")).toEqual([]);
  });
});

describe("treeKeyIntent", () => {
  const items: TreeNavItem[] = [
    {
      kind: "folder",
      key: "folder:src",
      parentKey: null,
      collapsed: false,
      firstChildKey: "folder:src/git",
    },
    {
      kind: "folder",
      key: "folder:src/git",
      parentKey: "folder:src",
      collapsed: true,
      firstChildKey: "src/git/a.ts",
    },
    { kind: "file", key: "src/git/a.ts", path: "src/git/a.ts", parentKey: "folder:src/git" },
    { kind: "file", key: "README.md", path: "README.md", parentKey: null },
  ];

  it("handles vertical movement, folder toggle/expand/collapse, parent jump, drill, and back", () => {
    const desktop = { drill: false, back: false };
    const mobileCommit = { drill: true, back: true };

    expect(treeKeyIntent(k("ArrowDown"), items, 0, desktop)).toEqual({ kind: "move", index: 1 });
    expect(treeKeyIntent(k("ArrowUp"), items, 1, desktop)).toEqual({ kind: "move", index: 0 });
    expect(treeKeyIntent(k("End"), items, 0, desktop)).toEqual({ kind: "move", index: 3 });
    expect(treeKeyIntent(k("Home"), items, 3, desktop)).toEqual({ kind: "move", index: 0 });

    expect(treeKeyIntent(k("Enter"), items, 0, desktop)).toEqual({
      kind: "toggle",
      key: "folder:src",
    });
    expect(treeKeyIntent(k(" "), items, 1, desktop)).toEqual({
      kind: "toggle",
      key: "folder:src/git",
    });

    expect(treeKeyIntent(k("ArrowLeft"), items, 0, desktop)).toEqual({
      kind: "collapse",
      key: "folder:src",
    });
    expect(treeKeyIntent(k("ArrowLeft"), items, 1, desktop)).toEqual({
      kind: "focus",
      key: "folder:src",
    });
    expect(treeKeyIntent(k("ArrowRight"), items, 0, desktop)).toEqual({
      kind: "focus",
      key: "folder:src/git",
    });
    expect(treeKeyIntent(k("ArrowRight"), items, 1, desktop)).toEqual({
      kind: "expand",
      key: "folder:src/git",
    });

    expect(treeKeyIntent(k("ArrowLeft"), items, 2, desktop)).toEqual({
      kind: "focus",
      key: "folder:src/git",
    });
    expect(treeKeyIntent(k("ArrowLeft"), items, 3, desktop)).toBeNull();
    expect(treeKeyIntent(k("ArrowLeft"), items, 3, mobileCommit)).toEqual({ kind: "back" });
    expect(treeKeyIntent(k("Backspace"), items, 2, mobileCommit)).toEqual({ kind: "back" });
    expect(treeKeyIntent(k("ArrowRight"), items, 2, desktop)).toBeNull();
    expect(treeKeyIntent(k("ArrowRight"), items, 2, mobileCommit)).toEqual({
      kind: "drill",
      key: "src/git/a.ts",
    });

    expect(treeKeyIntent(k("ArrowDown", { metaKey: true }), items, 0, mobileCommit)).toBeNull();
  });
});

describe("diffLayoutMode persistence and createTreeCollapseState", () => {
  it("defaults to tree, persists list/tree, ignores invalid values, and syncs", () => {
    const storage = makeMemoryStorage();
    expect(readDiffLayoutMode(storage)).toBe("tree");

    writeDiffLayoutMode("list", storage);
    expect(storage.getItem(DIFF_LAYOUT_STORAGE_KEY)).toBe("list");
    expect(readDiffLayoutMode(storage)).toBe("list");

    storage.setItem(DIFF_LAYOUT_STORAGE_KEY, "bogus");
    flushSync();
    expect(readDiffLayoutMode(storage)).toBe("tree");

    setDiffLayoutMode("list", storage);
    flushSync();
    expect(diffLayoutMode()).toBe("list");
    expect(storage.getItem(DIFF_LAYOUT_STORAGE_KEY)).toBe("list");

    storage.setItem(DIFF_LAYOUT_STORAGE_KEY, "tree");
    flushSync();
    expect(syncDiffLayoutMode(storage)).toBe("tree");
    flushSync();
    expect(diffLayoutMode()).toBe("tree");
  });

  it("tracks collapsed folders and resets when scopeKey changes", () => {
    const [scope, setScope] = createSignal("uncommitted");
    const state = createTreeCollapseState(scope);
    expect(state.collapsed().size).toBe(0);

    state.toggle("folder:src");
    flushSync();
    expect(state.collapsed().has("folder:src")).toBe(true);
    state.collapse("folder:docs");
    flushSync();
    expect([...state.collapsed()]).toEqual(["folder:src", "folder:docs"]);

    state.expand("folder:src");
    flushSync();
    expect([...state.collapsed()]).toEqual(["folder:docs"]);

    state.collapse("folder:src");
    flushSync();
    state.expandMany(["folder:src", "folder:docs"]);
    flushSync();
    expect(state.collapsed().size).toBe(0);

    state.collapse("folder:src");
    flushSync();
    setScope("branch");
    flushSync();
    expect(state.collapsed().size).toBe(0);
  });

  it("builds a single tree per ordered update in createOrderedDiffTree and reuses it across selection and collapse changes", () => {
    const { state, setSelected, setSourceFiles, dispose } = createRoot((dispose) => {
      const [sourceFiles, setSourceFiles] = createSignal([
        { path: "src/lib/git/a.ts" },
        { path: "src/lib/git/b.ts" },
        { path: "README.md" },
      ]);
      const [selected, setSelected] = createSignal<string | null>("src/lib/git/a.ts");
      const state = createOrderedDiffTree({
        sourceFiles,
        collapseScopeKey: () => "uncommitted",
      });
      bindDiffTreeAncestors({ trees: state.trees, collapse: state.collapse, path: selected });

      return { state, setSelected, setSourceFiles, dispose };
    });
    flushSync();
    const initialSections = state.treeSections();
    const positions = state.positions();
    expect(positions.get("README.md")).toBe(2);
    expect(initialSections).toHaveLength(2);
    expect(state.files().map((f) => f.path)).toEqual([
      "src/lib/git/a.ts",
      "src/lib/git/b.ts",
      "README.md",
    ]);
    const signature = state.structureSignature();
    expect(signature).not.toBe("");

    state.collapse.collapse("d:core:src/lib/git");
    flushSync();
    expect(state.collapse.collapsed().has("d:core:src/lib/git")).toBe(true);
    setSelected("src/lib/git/b.ts");
    flushSync();
    expect(state.collapse.collapsed().has("d:core:src/lib/git")).toBe(false);
    expect(state.treeSections()).toBe(initialSections);
    expect(state.positions()).toBe(positions);

    setDiffLayoutMode("list", null);
    flushSync();
    expect(state.treeSections()).toEqual([]);
    expect(state.structureSignature()).toBe("");
    expect(state.files().map((f) => f.path)).toEqual([
      "src/lib/git/a.ts",
      "src/lib/git/b.ts",
      "README.md",
    ]);

    setDiffLayoutMode("tree", null);
    flushSync();
    const rebuilt = state.treeSections();
    expect(rebuilt).not.toBe(initialSections);
    expect(collectSectionFiles(buildOrderedFileTree(state.ordered(), "smart"))).toEqual(
      state.files(),
    );

    setSourceFiles((prev) => [...prev, { path: "docs/guide.md" }]);
    flushSync();
    expect(state.treeSections()).not.toBe(rebuilt);
    expect(state.structureSignature()).not.toBe(signature);
    dispose();
  });

  it("disambiguates duplicate path keys without NUL, handles 2000-deep trees, clamps keyboard moves, and tolerates prototype paths and throwing storage", () => {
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
    for (const key of fileKeys) expect(key.includes("\0")).toBe(false);

    const protoTree = buildFileTree([
      { path: "__proto__/constructor/toString" },
      { path: "__proto__/valueOf/hasOwnProperty" },
      { path: "a/b" },
      { path: "a/b/c" },
    ]);
    expect(collectTreeFiles(protoTree)).toHaveLength(4);
    expect(Object.prototype).not.toHaveProperty("constructor/toString");

    const deepFiles = Array.from({ length: 2000 }, (_, i) => ({
      path: `${"a/".repeat(i + 1)}x`,
    }));
    const deepTree = buildFileTree(deepFiles, "core");
    expect(collectTreeFiles(deepTree)).toHaveLength(2000);
    expect(flattenVisibleNavItems([deepTree], new Set())).toHaveLength(4000);
    expect(ancestorFolderKeys([deepTree], deepFiles[1999]!.path)).toHaveLength(2000);
    createRoot((dispose) => {
      const state = createOrderedDiffTree({
        sourceFiles: () => deepFiles,
        collapseScopeKey: () => "deep",
      });
      expect(state.structureSignature().length).toBeGreaterThan(0);
      dispose();
    });

    const navItems: TreeNavItem[] = [
      { kind: "file", key: "f:a", path: "a", parentKey: null },
      { kind: "file", key: "f:b", path: "b", parentKey: null },
    ];
    expect(treeKeyIntent(k("ArrowUp"), navItems, 99, { drill: false, back: false })).toEqual({
      kind: "move",
      index: 1,
    });
    expect(
      treeKeyIntent(k("ArrowUp"), navItems, Number.NaN, { drill: false, back: false }),
    ).toEqual({ kind: "move", index: 0 });
    expect(
      treeKeyIntent(k("ArrowDown"), navItems, Number.NaN, { drill: false, back: false }),
    ).toEqual({ kind: "move", index: 0 });

    const brokenStorage = {
      getItem: (key: string) => (key === DIFF_LAYOUT_STORAGE_KEY ? "__proto__" : null),
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    };
    expect(readDiffLayoutMode(brokenStorage)).toBe("tree");
    expect(() => writeDiffLayoutMode("list", brokenStorage)).not.toThrow();
  });
});
