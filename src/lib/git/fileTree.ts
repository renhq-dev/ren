import { createSignal, type Accessor } from "solid-js";
import { browserStorage, readStoredItem, writeStoredItem } from "../platform/browserStorage";
import {
  classifyDiffFile,
  compareDiffPaths,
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

const [storedLayout, setStoredLayout] = createSignal<DiffLayoutMode>(readDiffLayoutMode());

export function diffLayoutMode(): DiffLayoutMode {
  return storedLayout();
}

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

export interface FileTreeFile {
  path: string;
}

export interface FileTreeFolderNode<T extends FileTreeFile> {
  kind: "folder";
  key: string;
  path: string;
  segments: readonly string[];
  prefix: string;
  name: string;
  depth: number;
  parentKey: string | null;
  fileCount: number;
  children: readonly FileTreeNode<T>[];
}

export interface FileTreeFileNode<T extends FileTreeFile> {
  kind: "file";
  key: string;
  path: string;
  name: string;
  depth: number;
  parentKey: string | null;
  file: T;
}

export type FileTreeNode<T extends FileTreeFile> = FileTreeFolderNode<T> | FileTreeFileNode<T>;

interface RawDir<T extends FileTreeFile> {
  segment: string;
  path: string;
  dirs: Map<string, RawDir<T>>;
  files: { file: T; name: string }[];
}

function splitNormalizedPath(rawPath: string): { dirs: string[]; name: string } {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
  const parts = normalized.split("/").filter((part) => part.length > 0);
  if (parts.length <= 1) {
    return { dirs: [], name: parts[0] ?? rawPath };
  }
  return { dirs: parts.slice(0, -1), name: parts[parts.length - 1] ?? rawPath };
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

function claimUniqueKey(usedKeys: Set<string>, baseKey: string): string {
  if (!usedKeys.has(baseKey)) {
    usedKeys.add(baseKey);
    return baseKey;
  }
  let suffix = 1;
  let candidate = `${baseKey}\0${suffix}`;
  while (usedKeys.has(candidate)) {
    suffix++;
    candidate = `${baseKey}\0${suffix}`;
  }
  usedKeys.add(candidate);
  return candidate;
}

function compactDir<T extends FileTreeFile>(
  dir: RawDir<T>,
  scope: string,
  depth: number,
  parentKey: string | null,
  usedKeys: Set<string>,
): FileTreeFolderNode<T> {
  const segments = [dir.segment];
  let current = dir;
  while (current.files.length === 0 && current.dirs.size === 1) {
    const onlyChild = current.dirs.values().next().value;
    if (!onlyChild) break;
    segments.push(onlyChild.segment);
    current = onlyChild;
  }
  const key = claimUniqueKey(usedKeys, folderNodeKey(scope, current.path));
  const childDirs = [...current.dirs.values()]
    .sort((a, b) => compareDiffPaths(a.segment, b.segment))
    .map((child) => compactDir(child, scope, depth + 1, key, usedKeys));
  const childFiles: FileTreeFileNode<T>[] = current.files.map(({ file, name }) => ({
    kind: "file",
    key: claimUniqueKey(usedKeys, fileNodeKey(file.path)),
    path: file.path,
    name,
    depth: depth + 1,
    parentKey: key,
    file,
  }));
  const children: FileTreeNode<T>[] = [...childDirs, ...childFiles];
  let fileCount = childFiles.length;
  for (const child of childDirs) fileCount += child.fileCount;
  const prefix = segments.length > 1 ? `${segments.slice(0, -1).join("/")}/` : "";
  const name = segments[segments.length - 1] ?? current.segment;
  return {
    kind: "folder",
    key,
    path: current.path,
    segments,
    prefix,
    name,
    depth,
    parentKey,
    fileCount,
    children,
  };
}

export function buildFileTree<T extends FileTreeFile>(
  files: readonly T[],
  scope = "",
): readonly FileTreeNode<T>[] {
  if (files.length === 0) return [];
  const root: RawDir<T> = { segment: "", path: "", dirs: new Map(), files: [] };
  for (const file of files) {
    const { dirs, name } = splitNormalizedPath(file.path);
    let cursor = root;
    let currentPath = "";
    for (const seg of dirs) {
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      let next = cursor.dirs.get(seg);
      if (!next) {
        next = { segment: seg, path: currentPath, dirs: new Map(), files: [] };
        cursor.dirs.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push({ file, name });
  }

  const usedKeys = new Set<string>();
  const topDirs = [...root.dirs.values()]
    .sort((a, b) => compareDiffPaths(a.segment, b.segment))
    .map((dir) => compactDir(dir, scope, 0, null, usedKeys));
  const rootFiles: FileTreeFileNode<T>[] = root.files.map(({ file, name }) => ({
    kind: "file",
    key: claimUniqueKey(usedKeys, fileNodeKey(file.path)),
    path: file.path,
    name,
    depth: 0,
    parentKey: null,
    file,
  }));
  return [...topDirs, ...rootFiles];
}

export function collectTreeFiles<T extends FileTreeFile>(
  nodes: readonly FileTreeNode<T>[],
): readonly T[] {
  const result: T[] = [];
  const visit = (list: readonly FileTreeNode<T>[]) => {
    for (const node of list) {
      if (node.kind === "file") result.push(node.file);
      else visit(node.children);
    }
  };
  visit(nodes);
  return result;
}

export function orderFilesForLayout<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  layout: DiffLayoutMode,
  orderMode: DiffOrderMode = "smart",
): readonly T[] {
  if (layout === "list") return ordered.files;
  if (ordered.grouped) {
    return ordered.groups.flatMap((group) =>
      collectTreeFiles(buildFileTree(group.files, group.id)),
    );
  }
  return collectTreeFiles(buildFileTree(ordered.files, resolveTreeScope(ordered, orderMode)));
}

export function treeStructureSignature<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  orderMode: DiffOrderMode,
): string {
  const parts: string[] = [];
  const visit = (nodes: readonly FileTreeNode<T>[]) => {
    for (const node of nodes) {
      parts.push(`${node.parentKey ?? ""}\0${node.key}`);
      if (node.kind === "folder") visit(node.children);
    }
  };
  if (ordered.grouped) {
    for (const group of ordered.groups) visit(buildFileTree(group.files, group.id));
  } else {
    visit(buildFileTree(ordered.files, resolveTreeScope(ordered, orderMode)));
  }
  return parts.join("\n");
}

export interface TreeNavItem {
  kind: "folder" | "file";
  key: string;
  path?: string;
  parentKey: string | null;
  collapsed?: boolean;
  firstChildKey?: string | null;
}

export function flattenVisibleNavItems<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
  collapsed: ReadonlySet<string>,
): readonly TreeNavItem[] {
  const items: TreeNavItem[] = [];
  const visit = (nodes: readonly FileTreeNode<T>[]) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        const isCollapsed = collapsed.has(node.key);
        items.push({
          kind: "folder",
          key: node.key,
          parentKey: node.parentKey,
          collapsed: isCollapsed,
          firstChildKey: node.children[0]?.key ?? null,
        });
        if (!isCollapsed) visit(node.children);
      } else {
        items.push({
          kind: "file",
          key: node.key,
          path: node.path,
          parentKey: node.parentKey,
        });
      }
    }
  };
  for (const tree of trees) visit(tree);
  return items;
}

export function ancestorFolderKeys<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
  targetPath: string,
): readonly string[] {
  const search = (nodes: readonly FileTreeNode<T>[], ancestors: string[]): string[] | null => {
    for (const node of nodes) {
      if (node.kind === "file") {
        if (node.path === targetPath) return ancestors;
      } else {
        ancestors.push(node.key);
        const found = search(node.children, ancestors);
        if (found) return found;
        ancestors.pop();
      }
    }
    return null;
  };
  for (const tree of trees) {
    const found = search(tree, []);
    if (found) return found;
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

export type TreeKeyIntent =
  | { kind: "move"; index: number }
  | { kind: "focus"; key: string }
  | { kind: "toggle"; key: string }
  | { kind: "expand"; key: string }
  | { kind: "collapse"; key: string }
  | { kind: "drill"; key: string }
  | { kind: "back" };

function verticalStep(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowUp") {
    if (!Number.isFinite(index) || index <= 0) return 0;
    return Math.min(count - 1, Math.floor(index) - 1);
  }
  if (key === "ArrowDown") {
    if (!Number.isFinite(index) || index < 0) return 0;
    return Math.min(count - 1, Math.floor(index) + 1);
  }
  return null;
}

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
  const moved = verticalStep(e.key, currentIndex, items.length);
  if (moved !== null) return { kind: "move", index: moved };

  const current = Number.isInteger(currentIndex) && currentIndex >= 0 ? items[currentIndex] : null;
  if (!current) return null;

  if (current.kind === "folder") {
    if (e.key === "Enter" || e.key === " ") return { kind: "toggle", key: current.key };
    if (e.key === "ArrowLeft") {
      if (!current.collapsed) return { kind: "collapse", key: current.key };
      if (current.parentKey !== null) return { kind: "focus", key: current.parentKey };
      return can.back ? { kind: "back" } : null;
    }
    if (e.key === "ArrowRight") {
      if (current.collapsed) return { kind: "expand", key: current.key };
      return current.firstChildKey ? { kind: "focus", key: current.firstChildKey } : null;
    }
    return null;
  }

  if (e.key === "ArrowLeft") {
    if (current.parentKey !== null) return { kind: "focus", key: current.parentKey };
    return can.back ? { kind: "back" } : null;
  }
  if (e.key === "ArrowRight") {
    return can.drill ? { kind: "drill", key: current.key } : null;
  }
  return null;
}

export function ancestorKeysForOrdered<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  targetPath: string,
  orderMode: DiffOrderMode = "smart",
): readonly string[] {
  const trees = ordered.grouped
    ? ordered.groups.map((group) => buildFileTree(group.files, group.id))
    : [buildFileTree(ordered.files, resolveTreeScope(ordered, orderMode))];
  return ancestorFolderKeys(trees, targetPath);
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
    const scope = scopeKey();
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

  const expand = (key: string) =>
    update((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });

  const collapse = (key: string) =>
    update((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });

  const expandMany = (keys: readonly string[]) =>
    update((prev) => {
      let changed = false;
      for (const key of keys) {
        if (prev.has(key)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set(prev);
      for (const key of keys) next.delete(key);
      return next;
    });

  return { collapsed, toggle, expand, collapse, expandMany };
}
