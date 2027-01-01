import { crossHostLabel, type HostId } from "../daemon/hostRef";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import { threadDisplayName, type ThreadStatusKind } from "../daemon/threads";
import { getSidebarAncestorIds, sortSubagents, type SidebarNode } from "../sidebar/sidebar";
import { sortHarnessSubagents } from "./harnessSubagents";

type SubagentTreeEntry =
  | {
      kind: "thread";
      key: string;
      node: SidebarNode;
      depth: number;
      isCurrent: boolean;
      isRoot: boolean;
      quiet: boolean;
      hostLabel: string | null;
    }
  | {
      kind: "harness";
      key: string;
      parentThreadId: string;
      subagent: HarnessSubagentInfo;
      depth: number;
    };

type ThreadSubagentTreeEntry = Extract<SubagentTreeEntry, { kind: "thread" }>;
type HarnessSubagentTreeEntry = Extract<SubagentTreeEntry, { kind: "harness" }>;

export interface SubagentTreeModel {
  rootId: string | null;
  rootTitle: string | null;
  activeEntries: readonly SubagentTreeEntry[];
  completedEntries: readonly HarnessSubagentTreeEntry[];
  hasTree: boolean;
  activeCount: number;
  needsInput: boolean;
}

export interface SubagentSidebarView {
  startedBy: readonly ThreadSubagentTreeEntry[];
  subagents: readonly SubagentTreeEntry[];
  scopeThreadIds: ReadonlySet<string> | null;
  needsInputCount: number;
  workingCount: number;
}

export function partitionSubagentSidebar(
  activeEntries: readonly SubagentTreeEntry[],
): SubagentSidebarView {
  let rootEntry: ThreadSubagentTreeEntry | null = null;
  let currentEntry: ThreadSubagentTreeEntry | null = null;
  const threadById = new Map<string, ThreadSubagentTreeEntry>();

  for (const entry of activeEntries) {
    if (entry.kind !== "thread") continue;
    threadById.set(entry.node.thread.id, entry);
    if (entry.isRoot && rootEntry === null) rootEntry = entry;
    if (entry.isCurrent && currentEntry === null) currentEntry = entry;
  }

  const startedBy: ThreadSubagentTreeEntry[] = [];
  if (currentEntry && currentEntry !== rootEntry) {
    const ancestors: ThreadSubagentTreeEntry[] = [];
    const seen = new Set<string>([currentEntry.node.thread.id]);
    let parentId = currentEntry.node.parentId;
    while (parentId && !seen.has(parentId)) {
      const parent = threadById.get(parentId);
      if (!parent) break;
      seen.add(parentId);
      ancestors.push(parent);
      parentId = parent.node.parentId;
    }
    ancestors.reverse();
    if (ancestors.length === 0 && rootEntry) ancestors.push(rootEntry);
    for (let i = 0; i < ancestors.length; i++) {
      const ancestor = ancestors[i];
      if (!ancestor) continue;
      startedBy.push(ancestor.depth === i ? ancestor : { ...ancestor, depth: i });
    }
  }

  const directParent = startedBy.at(-1) ?? null;
  const scopeNested = Boolean(directParent && directParent !== rootEntry);
  const subagents: SubagentTreeEntry[] = [];
  let scopeThreadIds: Set<string> | null = null;

  if (scopeNested && directParent) {
    const parentInActive = threadById.get(directParent.node.thread.id) ?? directParent;
    const parentIndex = activeEntries.indexOf(parentInActive);
    scopeThreadIds = new Set<string>([parentInActive.node.thread.id]);
    if (parentIndex !== -1) {
      for (let i = parentIndex + 1; i < activeEntries.length; i++) {
        const entry = activeEntries[i];
        if (!entry || entry.depth <= parentInActive.depth) break;
        const depth = Math.max(0, entry.depth - parentInActive.depth - 1);
        subagents.push(depth === entry.depth ? entry : { ...entry, depth });
        if (entry.kind === "thread") scopeThreadIds.add(entry.node.thread.id);
      }
    }
  } else {
    for (const entry of activeEntries) {
      if (entry === rootEntry) continue;
      const depth = Math.max(0, rootEntry ? entry.depth - 1 : entry.depth);
      subagents.push(depth === entry.depth ? entry : { ...entry, depth });
    }
  }

  let needsInputCount = 0;
  let workingCount = 0;
  for (const entry of subagents) {
    if (entry.kind === "thread") {
      if (entry.node.ownStatus === "needs_input") needsInputCount++;
      else if (entry.node.ownStatus === "working") workingCount++;
    } else if (entry.subagent.status === "running") {
      workingCount++;
    }
  }

  return {
    startedBy,
    subagents,
    scopeThreadIds,
    needsInputCount,
    workingCount,
  };
}

export function resolveRootThreadId(
  nodeById: ReadonlyMap<string, SidebarNode>,
  threadId: string | null,
): string | null {
  if (!threadId || !nodeById.has(threadId)) return threadId;
  return getSidebarAncestorIds(nodeById, threadId).at(-1) ?? threadId;
}

function isActiveStatus(status: ThreadStatusKind): boolean {
  return status === "working" || status === "waiting" || status === "needs_input";
}

function compareCompletedNewestFirst(
  a: HarnessSubagentTreeEntry,
  b: HarnessSubagentTreeEntry,
): number {
  const aTime = a.subagent.createdAt;
  const bTime = b.subagent.createdAt;
  const aMs = Date.parse(aTime);
  const bMs = Date.parse(bTime);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return bMs - aMs;
  }
  return bTime.localeCompare(aTime) || a.key.localeCompare(b.key);
}

export function refreshPinnedSubagentEntries(
  pinned: readonly SubagentTreeEntry[],
  completed: readonly HarnessSubagentTreeEntry[],
): readonly SubagentTreeEntry[] {
  if (pinned.length === 0 || completed.length === 0) return pinned;
  const completedHarnessByKey = new Map<string, HarnessSubagentTreeEntry>();
  for (const entry of completed) {
    completedHarnessByKey.set(entry.key, entry);
  }
  return pinned.map((entry) => {
    if (entry.kind !== "harness") return entry;
    const moved = completedHarnessByKey.get(entry.key);
    return moved ? { ...moved, depth: entry.depth } : entry;
  });
}

export function buildSubagentTree(options: {
  nodeById: ReadonlyMap<string, SidebarNode>;
  threadId: string | null;
  quietSubagentIds?: ReadonlySet<string> | undefined;
  harnessForThread?: ((threadId: string) => readonly HarnessSubagentInfo[]) | undefined;
  hostLabelFor?: ((hostId: HostId | null) => string | null) | undefined;
}): SubagentTreeModel {
  const { nodeById, threadId, quietSubagentIds, harnessForThread, hostLabelFor } = options;
  if (!threadId || !nodeById.has(threadId)) {
    return {
      rootId: null,
      rootTitle: null,
      activeEntries: [],
      completedEntries: [],
      hasTree: false,
      activeCount: 0,
      needsInput: false,
    };
  }

  const rootId = resolveRootThreadId(nodeById, threadId);
  const rootNode = rootId ? (nodeById.get(rootId) ?? null) : null;
  if (!rootNode) {
    return {
      rootId: null,
      rootTitle: null,
      activeEntries: [],
      completedEntries: [],
      hasTree: false,
      activeCount: 0,
      needsInput: false,
    };
  }

  const activeEntries: SubagentTreeEntry[] = [];
  const completedEntries: HarnessSubagentTreeEntry[] = [];
  const treeIds = new Set<string>();
  let activeCount = 0;
  let needsInput = false;
  let subagentTotal = 0;

  const visit = (node: SidebarNode, depth: number) => {
    const id = node.thread.id;
    if (treeIds.has(id)) return;
    treeIds.add(id);
    const isRoot = depth === 0;
    if (!isRoot) {
      subagentTotal++;
      if (isActiveStatus(node.ownStatus)) activeCount++;
      if (node.ownStatus === "needs_input") needsInput = true;
    }
    activeEntries.push({
      kind: "thread",
      key: `thread:${id}`,
      node,
      depth,
      isCurrent: id === threadId,
      isRoot,
      quiet: !isRoot && Boolean(quietSubagentIds?.has(id)),
      hostLabel: hostLabelFor ? crossHostLabel(id, threadId, hostLabelFor) : null,
    });

    const harnessSubs = sortHarnessSubagents(harnessForThread?.(id) ?? []);
    for (const sub of harnessSubs) {
      subagentTotal++;
      const entry: HarnessSubagentTreeEntry = {
        kind: "harness",
        key: `harness:${id}:${sub.id}`,
        parentThreadId: id,
        subagent: sub,
        depth: depth + 1,
      };
      if (sub.status === "running" || sub.status === "failed") {
        if (sub.status === "running") activeCount++;
        activeEntries.push(entry);
      } else {
        completedEntries.push(entry);
      }
    }

    for (const child of sortSubagents(node.children)) {
      visit(child, depth + 1);
    }
  };

  visit(rootNode, 0);
  completedEntries.sort(compareCompletedNewestFirst);

  return {
    rootId: rootNode.thread.id,
    rootTitle: threadDisplayName(rootNode.thread),
    activeEntries,
    completedEntries,
    hasTree: subagentTotal > 0,
    activeCount,
    needsInput,
  };
}

export type SubagentTreeTarget =
  | { kind: "thread"; threadId: string }
  | { kind: "harness"; parentThreadId: string; subagentId: string };

export function findAdjacentSubagentTarget(
  nodeById: ReadonlyMap<string, SidebarNode>,
  threadId: string | null,
  currentHarness: { parentThreadId: string; subagentId: string } | null,
  harnessForThread: ((threadId: string) => readonly HarnessSubagentInfo[]) | undefined,
  direction: "previous" | "next",
): SubagentTreeTarget | null {
  const anchorId =
    currentHarness?.parentThreadId && nodeById.has(currentHarness.parentThreadId)
      ? currentHarness.parentThreadId
      : threadId;
  if (!anchorId || !nodeById.has(anchorId)) return null;
  const tree = buildSubagentTree({
    nodeById,
    threadId: anchorId,
    harnessForThread,
  });
  if (!tree.hasTree || tree.activeEntries.length < 2) return null;

  const index = currentHarness
    ? tree.activeEntries.findIndex(
        (entry) =>
          entry.kind === "harness" &&
          entry.parentThreadId === currentHarness.parentThreadId &&
          entry.subagent.id === currentHarness.subagentId,
      )
    : tree.activeEntries.findIndex(
        (entry) => entry.kind === "thread" && entry.node.thread.id === threadId,
      );
  if (index === -1) return null;

  const nextIndex = direction === "next" ? index + 1 : index - 1;
  if (nextIndex < 0 || nextIndex >= tree.activeEntries.length) return null;
  const next = tree.activeEntries[nextIndex];
  if (!next) return null;
  return next.kind === "thread"
    ? { kind: "thread", threadId: next.node.thread.id }
    : { kind: "harness", parentThreadId: next.parentThreadId, subagentId: next.subagent.id };
}
