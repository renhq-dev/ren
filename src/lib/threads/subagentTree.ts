import type { RenAgent, RenWorkspace } from "@ren/client";
import { crossHostLabel } from "../daemon/hostRef";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import { readParentThreadId, threadDisplayName, type ThreadStatusKind } from "../daemon/threads";
import { getSidebarAncestorIds, sortSubagents, type SidebarNode } from "../sidebar/sidebar";
import { sortHarnessSubagents } from "./harnessSubagents";

export type SubagentTreeEntry =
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

type HarnessSubagentTreeEntry = Extract<SubagentTreeEntry, { kind: "harness" }>;

interface ArchivedSubagentTreeEntry {
  kind: "archived";
  key: string;
  thread: RenAgent;
  hostLabel: string | null;
}

export type CompletedSubagentTreeEntry = HarnessSubagentTreeEntry | ArchivedSubagentTreeEntry;

export interface SubagentTreeModel {
  rootId: string | null;
  rootTitle: string | null;
  activeEntries: readonly SubagentTreeEntry[];
  completedEntries: readonly CompletedSubagentTreeEntry[];
  hasTree: boolean;
  activeCount: number;
  needsInput: boolean;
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

function completedTimestamp(entry: CompletedSubagentTreeEntry): string {
  return entry.kind === "archived"
    ? entry.thread.archivedAt || entry.thread.updatedAt || entry.thread.createdAt
    : entry.subagent.createdAt;
}

function compareCompletedNewestFirst(
  a: CompletedSubagentTreeEntry,
  b: CompletedSubagentTreeEntry,
): number {
  const aTime = completedTimestamp(a);
  const bTime = completedTimestamp(b);
  const aMs = Date.parse(aTime);
  const bMs = Date.parse(bTime);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return bMs - aMs;
  }
  return bTime.localeCompare(aTime) || a.key.localeCompare(b.key);
}

export function refreshPinnedSubagentEntries(
  pinned: readonly SubagentTreeEntry[],
  completed: readonly CompletedSubagentTreeEntry[],
): readonly SubagentTreeEntry[] {
  if (pinned.length === 0 || completed.length === 0) return pinned;
  const completedHarnessByKey = new Map<string, HarnessSubagentTreeEntry>();
  for (const entry of completed) {
    if (entry.kind === "harness") completedHarnessByKey.set(entry.key, entry);
  }
  if (completedHarnessByKey.size === 0) return pinned;
  return pinned.map((entry) => {
    if (entry.kind !== "harness") return entry;
    const moved = completedHarnessByKey.get(entry.key);
    return moved ? { ...moved, depth: entry.depth } : entry;
  });
}

export function buildSubagentTree(options: {
  nodeById: ReadonlyMap<string, SidebarNode>;
  threadId: string | null;
  threads?: readonly RenAgent[] | undefined;
  locations?: readonly RenWorkspace[] | undefined;
  primaryHostId?: string | null | undefined;
  quietSubagentIds?: ReadonlySet<string> | undefined;
  harnessForThread?: ((threadId: string) => readonly HarnessSubagentInfo[]) | undefined;
  hostLabelFor?: ((hostId: string | null) => string | null) | undefined;
}): SubagentTreeModel {
  const {
    nodeById,
    threadId,
    threads,
    locations,
    primaryHostId,
    quietSubagentIds,
    harnessForThread,
    hostLabelFor,
  } = options;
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

  const archivedById = new Map<string, RenAgent>();
  if (threads) {
    for (const thread of threads) {
      if (thread.archivedAt && !nodeById.has(thread.id)) {
        archivedById.set(thread.id, thread);
      }
    }
  }

  const locationById = new Map<string, RenWorkspace>();
  if (archivedById.size > 0 && locations) {
    for (const loc of locations) locationById.set(loc.id, loc);
  }

  const parentOf = (thread: RenAgent, fallbackLocation: RenWorkspace | null = null) => {
    const location = thread.workspaceId
      ? (locationById.get(thread.workspaceId) ?? fallbackLocation)
      : fallbackLocation;
    const parentId = readParentThreadId(thread, location, primaryHostId);
    return parentId && parentId !== thread.id ? parentId : null;
  };

  const bridgedParentByLiveRoot = new Map<string, string>();
  const bridgedChildrenByLiveId = new Map<string, SidebarNode[]>();

  if (archivedById.size > 0) {
    const rawBridgedParent = new Map<string, string>();
    for (const node of nodeById.values()) {
      if (node.parentId !== null) continue;
      let cur = parentOf(node.thread, node.location);
      const seen = new Set<string>([node.thread.id]);
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (nodeById.has(cur)) {
          if (resolveRootThreadId(nodeById, cur) !== node.thread.id) {
            rawBridgedParent.set(node.thread.id, cur);
          }
          break;
        }
        const archived = archivedById.get(cur);
        if (!archived) break;
        cur = parentOf(archived);
      }
    }

    const createsBridgedCycle = (rootCandidateId: string, parentLiveId: string): boolean => {
      let curRoot = resolveRootThreadId(nodeById, parentLiveId);
      const seen = new Set<string>([rootCandidateId]);
      while (curRoot) {
        if (seen.has(curRoot)) return true;
        seen.add(curRoot);
        const nextParent = rawBridgedParent.get(curRoot);
        if (!nextParent) break;
        curRoot = resolveRootThreadId(nodeById, nextParent);
      }
      return false;
    };

    for (const [liveRootId, parentLiveId] of rawBridgedParent) {
      if (createsBridgedCycle(liveRootId, parentLiveId)) continue;
      const childNode = nodeById.get(liveRootId);
      if (!childNode) continue;
      bridgedParentByLiveRoot.set(liveRootId, parentLiveId);
      const list = bridgedChildrenByLiveId.get(parentLiveId);
      if (list) list.push(childNode);
      else bridgedChildrenByLiveId.set(parentLiveId, [childNode]);
    }
  }

  let rootId = resolveRootThreadId(nodeById, threadId);
  if (rootId && bridgedParentByLiveRoot.size > 0) {
    const seen = new Set<string>([rootId]);
    while (rootId) {
      const bridgedParent = bridgedParentByLiveRoot.get(rootId);
      if (!bridgedParent) break;
      const nextRoot = resolveRootThreadId(nodeById, bridgedParent);
      if (!nextRoot || seen.has(nextRoot)) break;
      seen.add(nextRoot);
      rootId = nextRoot;
    }
  }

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
  const completedEntries: CompletedSubagentTreeEntry[] = [];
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

    const bridged = bridgedChildrenByLiveId.get(id);
    const allChildren = bridged ? [...node.children, ...bridged] : node.children;
    for (const child of sortSubagents(allChildren)) {
      visit(child, depth + 1);
    }
  };

  visit(rootNode, 0);

  if (archivedById.size > 0) {
    const rootAncestors = new Set<string>();
    let curRootAncestor = parentOf(rootNode.thread, rootNode.location);
    while (curRootAncestor && !rootAncestors.has(curRootAncestor)) {
      const archivedAncestor = archivedById.get(curRootAncestor);
      if (!archivedAncestor) break;
      rootAncestors.add(curRootAncestor);
      curRootAncestor = parentOf(archivedAncestor);
    }

    const membership = new Map<string, boolean>();
    const belongsToTree = (id: string, visiting = new Set<string>()): boolean => {
      const cached = membership.get(id);
      if (cached !== undefined) return cached;
      if (rootAncestors.has(id) || visiting.has(id)) {
        membership.set(id, false);
        return false;
      }
      const thread = archivedById.get(id);
      if (!thread) return false;
      const parentId = parentOf(thread);
      if (!parentId) {
        membership.set(id, false);
        return false;
      }
      if (treeIds.has(parentId)) {
        membership.set(id, true);
        return true;
      }
      visiting.add(id);
      const result = archivedById.has(parentId) ? belongsToTree(parentId, visiting) : false;
      visiting.delete(id);
      membership.set(id, result);
      return result;
    };

    for (const thread of archivedById.values()) {
      if (!belongsToTree(thread.id)) continue;
      subagentTotal++;
      completedEntries.push({
        kind: "archived",
        key: `archived:${thread.id}`,
        thread,
        hostLabel: hostLabelFor ? crossHostLabel(thread.id, threadId, hostLabelFor) : null,
      });
      const archivedHarnessSubs = sortHarnessSubagents(harnessForThread?.(thread.id) ?? []);
      for (const sub of archivedHarnessSubs) {
        if (sub.status === "running") continue;
        subagentTotal++;
        const entry: HarnessSubagentTreeEntry = {
          kind: "harness",
          key: `harness:${thread.id}:${sub.id}`,
          parentThreadId: thread.id,
          subagent: sub,
          depth: 1,
        };
        if (sub.status === "failed") {
          activeEntries.push(entry);
        } else {
          completedEntries.push(entry);
        }
      }
    }
  }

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
  archiveContext?: {
    threads?: readonly RenAgent[];
    locations?: readonly RenWorkspace[];
    primaryHostId?: string | null;
  },
): SubagentTreeTarget | null {
  const anchorId =
    currentHarness?.parentThreadId && nodeById.has(currentHarness.parentThreadId)
      ? currentHarness.parentThreadId
      : threadId;
  if (!anchorId || !nodeById.has(anchorId)) return null;
  const tree = buildSubagentTree({
    nodeById,
    threadId: anchorId,
    threads: archiveContext?.threads,
    locations: archiveContext?.locations,
    primaryHostId: archiveContext?.primaryHostId,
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
