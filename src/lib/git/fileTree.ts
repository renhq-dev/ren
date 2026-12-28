import { createComputed, createMemo, createSignal, on, type Accessor } from "solid-js";
import { i18n } from "../i18n/runtime";
import { browserStorage, readStoredItem, writeStoredItem } from "../platform/browserStorage";
import {
  classifyDiffFile,
  compareDiffPaths,
  diffOrderMode,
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
  let candidate = `dup:${suffix}:${baseKey}`;
  while (usedKeys.has(candidate)) {
    suffix++;
    candidate = `dup:${suffix}:${baseKey}`;
  }
  usedKeys.add(candidate);
  return candidate;
}

function compactDir<T extends FileTreeFile>(
  rootDir: RawDir<T>,
  scope: string,
  rootDepth: number,
  rootParentKey: string | null,
  usedKeys: Set<string>,
): FileTreeFolderNode<T> {
  interface Frame {
    current: RawDir<T>;
    segments: string[];
    key: string;
    depth: number;
    parentKey: string | null;
    sortedChildDirs: RawDir<T>[];
    nextDirIndex: number;
    builtChildDirs: FileTreeFolderNode<T>[];
  }

  const startFrame = (dir: RawDir<T>, depth: number, parentKey: string | null): Frame => {
    const segments = [dir.segment];
    let current = dir;
    while (current.files.length === 0 && current.dirs.size === 1) {
      const onlyChild = current.dirs.values().next().value;
      if (!onlyChild) break;
      segments.push(onlyChild.segment);
      current = onlyChild;
    }
    return {
      current,
      segments,
      key: claimUniqueKey(usedKeys, folderNodeKey(scope, current.path)),
      depth,
      parentKey,
      sortedChildDirs: [...current.dirs.values()].sort((a, b) =>
        compareDiffPaths(a.segment, b.segment),
      ),
      nextDirIndex: 0,
      builtChildDirs: [],
    };
  };

  const stack: Frame[] = [startFrame(rootDir, rootDepth, rootParentKey)];
  let rootBuilt: FileTreeFolderNode<T> | undefined;
  while (stack.length > 0) {
    const frame = stack.at(-1);
    if (!frame) break;
    const child = frame.sortedChildDirs[frame.nextDirIndex];
    if (child) {
      frame.nextDirIndex++;
      stack.push(startFrame(child, frame.depth + 1, frame.key));
      continue;
    }
    const childFiles: FileTreeFileNode<T>[] = frame.current.files.map(({ file, name }) => ({
      kind: "file",
      key: claimUniqueKey(usedKeys, fileNodeKey(file.path)),
      path: file.path,
      name,
      depth: frame.depth + 1,
      parentKey: frame.key,
      file,
    }));
    let fileCount = childFiles.length;
    for (const builtChild of frame.builtChildDirs) fileCount += builtChild.fileCount;
    const built: FileTreeFolderNode<T> = {
      kind: "folder",
      key: frame.key,
      path: frame.current.path,
      segments: frame.segments,
      prefix: frame.segments.length > 1 ? `${frame.segments.slice(0, -1).join("/")}/` : "",
      name: frame.segments[frame.segments.length - 1] ?? frame.current.segment,
      depth: frame.depth,
      parentKey: frame.parentKey,
      fileCount,
      children: [...frame.builtChildDirs, ...childFiles],
    };
    stack.pop();
    const parent = stack.at(-1);
    if (!parent) {
      rootBuilt = built;
      break;
    }
    parent.builtChildDirs.push(built);
  }
  return (
    rootBuilt ?? {
      kind: "folder",
      key: folderNodeKey(scope, rootDir.path),
      path: rootDir.path,
      segments: [rootDir.segment],
      prefix: "",
      name: rootDir.segment,
      depth: rootDepth,
      parentKey: rootParentKey,
      fileCount: 0,
      children: [],
    }
  );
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

function pushReversed<T>(stack: T[], list: readonly T[]): void {
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (item !== undefined) stack.push(item);
  }
}

export function collectTreeFiles<T extends FileTreeFile>(
  nodes: readonly FileTreeNode<T>[],
): readonly T[] {
  const result: T[] = [];
  const stack: FileTreeNode<T>[] = [];
  pushReversed(stack, nodes);
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.kind === "file") {
      result.push(node.file);
    } else {
      pushReversed(stack, node.children);
    }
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

export function treeStructureSignatureFromTrees<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
): string {
  const parts: string[] = [];
  for (const nodes of trees) {
    const stack: FileTreeNode<T>[] = [];
    pushReversed(stack, nodes);
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      parts.push(`${node.parentKey ?? ""}\0${node.key}`);
      if (node.kind === "folder") {
        pushReversed(stack, node.children);
      }
    }
  }
  return parts.join("\n");
}

export function orderFilesForLayout<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  layout: DiffLayoutMode,
  orderMode: DiffOrderMode = "smart",
): readonly T[] {
  if (layout === "list") return ordered.files;
  return collectSectionFiles(buildOrderedFileTree(ordered, orderMode));
}

export function treeStructureSignature<T extends DiffOrderFile>(
  ordered: OrderedDiffFiles<T>,
  orderMode: DiffOrderMode,
): string {
  return treeStructureSignatureFromTrees(
    buildOrderedFileTree(ordered, orderMode).map((section) => section.nodes),
  );
}

export interface TreeNavItem extends Pick<FileTreeNodeBase, "key" | "parentKey"> {
  kind: FileTreeNode<FileTreeFile>["kind"];
  path?: string;
  collapsed?: boolean;
  firstChildKey?: string | null;
}

export function flattenVisibleNavItems<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
  collapsed: ReadonlySet<string>,
): readonly TreeNavItem[] {
  const items: TreeNavItem[] = [];
  for (const tree of trees) {
    const stack: FileTreeNode<T>[] = [];
    pushReversed(stack, tree);
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node.kind === "folder") {
        const isCollapsed = collapsed.has(node.key);
        items.push({
          kind: "folder",
          key: node.key,
          parentKey: node.parentKey,
          collapsed: isCollapsed,
          firstChildKey: node.children[0]?.key ?? null,
        });
        if (!isCollapsed) {
          pushReversed(stack, node.children);
        }
      } else {
        items.push({
          kind: "file",
          key: node.key,
          path: node.path,
          parentKey: node.parentKey,
        });
      }
    }
  }
  return items;
}

export function ancestorFolderKeys<T extends FileTreeFile>(
  trees: readonly (readonly FileTreeNode<T>[])[],
  targetPath: string,
): readonly string[] {
  for (const tree of trees) {
    const ancestors: string[] = [];
    const stack: Array<{ node: FileTreeNode<T>; depth: number }> = [];
    for (let i = tree.length - 1; i >= 0; i--) {
      const item = tree[i];
      if (item) stack.push({ node: item, depth: 0 });
    }
    while (stack.length > 0) {
      const entry = stack.pop();
      if (!entry) continue;
      const { node, depth } = entry;
      ancestors.length = depth;
      if (node.kind === "file") {
        if (node.path === targetPath) return ancestors;
      } else {
        ancestors.push(node.key);
        for (let i = node.children.length - 1; i >= 0; i--) {
          const child = node.children[i];
          if (child) stack.push({ node: child, depth: depth + 1 });
        }
      }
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
  return ancestorFolderKeys(
    buildOrderedFileTree(ordered, orderMode).map((section) => section.nodes),
    targetPath,
  );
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
  createComputed(
    on(
      [options.path, diffLayoutMode, activeAncestors],
      ([nextPath, layout, ancestorsStr], prev) => {
        if (!nextPath || layout !== "tree" || !ancestorsStr) return;
        if (prev?.[0] === nextPath && prev[1] === layout && prev[2] === ancestorsStr) return;
        options.collapse.expandMany(ancestorsStr.split("\0"));
      },
    ),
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
