import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { listKeyIndex } from "./gitHistory";
import { i18n } from "../i18n/runtime";
import { browserStorage, readStoredItem, writeStoredItem } from "../platform/browserStorage";
import {
  classifyDiffFile,
  compareDiffPaths,
  diffOrderMode,
  diffPathSegments,
  orderDiffFiles,
  type DiffOrderFile,
  type DiffOrderMode,
  type OrderedDiffFiles,
} from "./diffOrder";

export const DIFF_LAYOUT_STORAGE_KEY = "ren.gitDiffLayout.v1";

export type DiffLayoutMode = "tree" | "list";

export function readDiffLayoutMode(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): DiffLayoutMode {
  return readStoredItem(DIFF_LAYOUT_STORAGE_KEY, storage) === "list" ? "list" : "tree";
}

export function writeDiffLayoutMode(
  mode: DiffLayoutMode,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  writeStoredItem(DIFF_LAYOUT_STORAGE_KEY, mode, storage);
}

const [diffLayoutMode, setStoredLayout] = createSignal<DiffLayoutMode>(readDiffLayoutMode());
export { diffLayoutMode };

export function setDiffLayoutMode(
  mode: DiffLayoutMode,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  setStoredLayout(mode);
  writeDiffLayoutMode(mode, storage);
}

export function syncDiffLayoutMode(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): DiffLayoutMode {
  const next = readDiffLayoutMode(storage);
  setStoredLayout(next);
  return next;
}

export type FileTreeFile = Pick<DiffOrderFile, "path">;

interface FileTreeNodeBase {
  key: string;
  path: string;
  name: string;
  depth: number;
  parentKey: string | null;
}

export interface FileTreeFolderNode<T extends FileTreeFile> extends FileTreeNodeBase {
  kind: "folder";
  segments: readonly string[];
  prefix: string;
  fileCount: number;
  children: readonly FileTreeNode<T>[];
}

export interface FileTreeFileNode<T extends FileTreeFile> extends FileTreeNodeBase {
  kind: "file";
  file: T;
}

export type FileTreeNode<T extends FileTreeFile> = FileTreeFolderNode<T> | FileTreeFileNode<T>;

interface RawDir<T extends FileTreeFile> {
  fileCount: number;
  path: string;
  dirs: Map<string, RawDir<T>>;
  files: { file: T; name: string }[];
}

export function folderNodeKey(scope: string, dirPath: string): string {
  return `d:${scope}:${dirPath}`;
}

export function fileNodeKey(filePath: string): string {
  return `f:${filePath}`;
}

export function resolveTreeScope<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  orderMode: DiffOrderMode,
): string {
  if (orderMode === "path") return "path";
  const first = ordered.files.at(0);
  return first ? classifyDiffFile(first) : "core";
}

export function buildFileTree<T extends FileTreeFile>(
  files: readonly T[],
  scope = "",
): readonly FileTreeNode<T>[] {
  const directory = (path: string): RawDir<T> => ({
    path,
    dirs: new Map(),
    files: [],
    fileCount: 0,
  });
  const root = directory("");
  for (const file of files) {
    const parts = diffPathSegments(file.path).filter(Boolean);
    const name = parts.pop() ?? file.path;
    let dir = root;
    for (const segment of parts) {
      let next = dir.dirs.get(segment);
      if (!next) {
        next = directory(dir.path ? `${dir.path}/${segment}` : segment);
        dir.dirs.set(segment, next);
      }
      next.fileCount++;
      dir = next;
    }
    dir.files.push({ file, name });
  }

  const nodes: FileTreeNode<T>[] = [];
  const duplicates = new Map<string, number>();
  const pending: {
    dir: RawDir<T>;
    children: FileTreeNode<T>[];
    depth: number;
    parentKey: string | null;
  }[] = [{ dir: root, children: nodes, depth: 0, parentKey: null }];
  for (const { dir, children, depth, parentKey } of pending) {
    for (const [segment, child] of [...dir.dirs].sort(([a], [b]) => compareDiffPaths(a, b))) {
      const segments = [segment];
      let current = child;
      while (!current.files.length && current.dirs.size === 1) {
        const only = current.dirs.entries().next().value;
        if (!only) break;
        segments.push(only[0]);
        current = only[1];
      }
      const key = folderNodeKey(scope, current.path);
      const nested: FileTreeNode<T>[] = [];
      children.push({
        kind: "folder",
        key,
        path: current.path,
        depth,
        parentKey,
        segments,
        prefix: segments.length > 1 ? `${segments.slice(0, -1).join("/")}/` : "",
        name: segments.at(-1) ?? segment,
        fileCount: current.fileCount,
        children: nested,
      });
      pending.push({ dir: current, children: nested, depth: depth + 1, parentKey: key });
    }
    for (const { file, name } of dir.files) {
      const base = fileNodeKey(file.path);
      const count = duplicates.get(base) ?? 0;
      duplicates.set(base, count + 1);
      const key = count ? `dup:${count}:${base}` : base;
      children.push({ kind: "file", key, path: file.path, name, depth, parentKey, file });
    }
  }
  return nodes;
}

function* walkTree<T extends FileTreeFile>(
  nodes: readonly FileTreeNode<T>[],
  collapsed?: ReadonlySet<string>,
) {
  const stack = nodes.toReversed();
  for (let node = stack.pop(); node; node = stack.pop()) {
    yield node;
    if (node.kind !== "folder" || collapsed?.has(node.key)) continue;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push(child);
    }
  }
}

export function collectTreeFiles<T extends FileTreeFile>(
  nodes: readonly FileTreeNode<T>[],
): readonly T[] {
  const result: T[] = [];
  for (const node of walkTree(nodes)) {
    if (node.kind === "file") result.push(node.file);
  }
  return result;
}

export interface BuiltFileTreeSection<T extends FileTreeFile> {
  id: string;
  label?: string;
  files: readonly T[];
  nodes: readonly FileTreeNode<T>[];
}

export function buildOrderedFileTree<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  orderMode: DiffOrderMode = "smart",
): readonly BuiltFileTreeSection<T>[] {
  if (ordered.grouped) {
    return ordered.groups.map((group) => ({
      id: group.id,
      label: group.label,
      files: group.files,
      nodes: buildFileTree(group.files, group.id),
    }));
  }
  const scope = resolveTreeScope(ordered, orderMode);
  return [{ id: scope, files: ordered.files, nodes: buildFileTree(ordered.files, scope) }];
}

export function collectSectionFiles<T extends FileTreeFile>(
  sections: readonly BuiltFileTreeSection<T>[],
): readonly T[] {
  return sections.flatMap((section) => collectTreeFiles(section.nodes));
}

function treeStructureSignatureFromTrees<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
): string {
  const parts: string[] = [];
  for (const tree of trees) {
    for (const node of walkTree(tree)) parts.push(`${node.parentKey ?? ""}\0${node.key}`);
  }
  return parts.join("\n");
}

export type TreeNavItem = Pick<FileTreeNodeBase, "key" | "parentKey"> &
  (
    | { kind: "file"; path: string }
    | { kind: "folder"; collapsed: boolean; firstChildKey: string | null }
  );

export function flattenVisibleNavItems<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
  collapsed: ReadonlySet<string>,
): readonly TreeNavItem[] {
  const items: TreeNavItem[] = [];
  for (const tree of trees) {
    for (const node of walkTree(tree, collapsed)) {
      const { kind, key, parentKey } = node;
      items.push(
        kind === "file"
          ? { kind, key, parentKey, path: node.path }
          : {
              kind,
              key,
              parentKey,
              collapsed: collapsed.has(key),
              firstChildKey: node.children[0]?.key ?? null,
            },
      );
    }
  }
  return items;
}

export function ancestorFolderKeys<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
  targetPath: string,
): readonly string[] {
  const ancestors: string[] = [];
  for (const tree of trees) {
    for (const node of walkTree(tree)) {
      ancestors.length = node.depth;
      if (node.kind === "folder") ancestors.push(node.key);
      else if (node.path === targetPath) return ancestors;
    }
  }
  return [];
}

export function resolveTreeTabbableKey(
  items: readonly TreeNavItem[],
  focusedKey: string | null,
  selectedPath: string | null,
  ancestorsOfSelected: readonly string[],
): string | null {
  if (items.length === 0) return null;
  if (focusedKey && items.some((item) => item.key === focusedKey)) return focusedKey;
  const selectedKey = selectedPath ? fileNodeKey(selectedPath) : null;
  if (selectedKey && items.some((item) => item.key === selectedKey)) return selectedKey;
  for (let i = ancestorsOfSelected.length - 1; i >= 0; i--) {
    const key = ancestorsOfSelected[i];
    if (key !== undefined && items.some((item) => item.key === key)) return key;
  }
  return items[0]?.key ?? null;
}

type TreeKeyIntent =
  | { kind: "move"; index: number }
  | { kind: "focus"; key: string }
  | { kind: "toggle"; key: string }
  | { kind: "expand"; key: string }
  | { kind: "collapse"; key: string }
  | { kind: "drill"; key: string }
  | { kind: "back" };

export function treeKeyIntent(
  e: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  items: readonly TreeNavItem[],
  currentIndex: number,
  can: { drill: boolean; back: boolean },
): TreeKeyIntent | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (e.key === "Backspace") return can.back ? { kind: "back" } : null;
  if (items.length === 0) {
    return can.back && e.key === "ArrowLeft" ? { kind: "back" } : null;
  }
  const index = Number.isFinite(currentIndex) ? Math.floor(currentIndex) : -1;
  const moved = listKeyIndex(e.key, index, items.length);
  if (moved !== null) return { kind: "move", index: Math.min(moved, items.length - 1) };

  const current = items[currentIndex];
  if (!current) return null;
  const { key, parentKey } = current;
  if (e.key === "ArrowLeft") {
    if (current.kind === "folder" && !current.collapsed) return { kind: "collapse", key };
    if (parentKey !== null) return { kind: "focus", key: parentKey };
    return can.back ? { kind: "back" } : null;
  }
  if (current.kind === "file")
    return e.key === "ArrowRight" && can.drill ? { kind: "drill", key } : null;
  if (e.key === "Enter" || e.key === " ") return { kind: "toggle", key };
  if (e.key !== "ArrowRight") return null;
  if (current.collapsed) return { kind: "expand", key };
  return current.firstChildKey ? { kind: "focus", key: current.firstChildKey } : null;
}

export function indexFilePaths(files: readonly FileTreeFile[]): ReadonlyMap<string, number> {
  return new Map(files.map((file, index) => [file.path, index]));
}

export function createOrderedDiffTree<T extends DiffOrderFile>(options: {
  sourceFiles: Accessor<readonly T[]>;
  collapseScopeKey: Accessor<string>;
}) {
  const ordered = createMemo(() =>
    orderDiffFiles(options.sourceFiles(), { mode: diffOrderMode(), translator: i18n() }),
  );
  const treeSections = createMemo<readonly BuiltFileTreeSection<T>[]>(() =>
    diffLayoutMode() === "tree" ? buildOrderedFileTree(ordered(), diffOrderMode()) : [],
  );
  const trees = createMemo(() => treeSections().map((section) => section.nodes));
  const files = createMemo<readonly T[]>(() =>
    diffLayoutMode() === "tree" ? collectSectionFiles(treeSections()) : ordered().files,
  );
  const positions = createMemo(() => indexFilePaths(files()));
  const structureSignature = createMemo(() =>
    diffLayoutMode() === "tree" ? treeStructureSignatureFromTrees(trees()) : "",
  );
  const collapse = createTreeCollapseState(options.collapseScopeKey);

  return { ordered, treeSections, trees, files, positions, structureSignature, collapse };
}

export function bindDiffTreeAncestors<T extends FileTreeFile>(options: {
  trees: Accessor<readonly (readonly FileTreeNode<T>[])[]>;
  collapse: ReturnType<typeof createTreeCollapseState>;
  path: Accessor<string | null>;
}): void {
  const activeAncestors = createMemo(() => {
    const nextPath = options.path();
    if (!nextPath || diffLayoutMode() !== "tree") return "";
    return ancestorFolderKeys(options.trees(), nextPath).join("\0");
  });
  createEffect(
    () => [options.path(), diffLayoutMode(), activeAncestors()] as const,
    ([nextPath, layout, ancestorsStr], prev) => {
      if (!nextPath || layout !== "tree" || !ancestorsStr) return;
      if (prev?.[0] === nextPath && prev[1] === layout && prev[2] === ancestorsStr) return;
      options.collapse.expandMany(ancestorsStr.split("\0"));
    },
  );
}

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

export function createTreeCollapseState(scopeKey: Accessor<string>) {
  const [state, setState] = createSignal<{ scope: string; set: ReadonlySet<string> }>({
    scope: "",
    set: EMPTY_COLLAPSED,
  });

  const collapsed = (): ReadonlySet<string> => {
    const current = state();
    return current.scope === scopeKey() ? current.set : EMPTY_COLLAPSED;
  };

  const update = (mutate: (prev: ReadonlySet<string>) => ReadonlySet<string>) => {
    const scope = untrack(scopeKey);
    setState((prev) => {
      const base = prev.scope === scope ? prev.set : EMPTY_COLLAPSED;
      const next = mutate(base);
      if (next === base && prev.scope === scope) return prev;
      return { scope, set: next };
    });
  };

  const toggle = (key: string) =>
    update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const expand = (key: string) => expandMany([key]);

  const collapse = (key: string) =>
    update((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });

  const expandMany = (keys: readonly string[]) =>
    update((prev) => {
      if (!keys.some((key) => prev.has(key))) return prev;
      const next = new Set(prev);
      for (const key of keys) next.delete(key);
      return next;
    });

  return { collapsed, toggle, expand, collapse, expandMany };
}
