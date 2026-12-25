import { getSidebarAncestorIds, type SidebarNode, type SidebarSections } from "./sidebar";
import type { CollapsedSections } from "./sidebarStore";

function flattenSidebarNodes(
  sections: SidebarSections,
  collapsedFolders: Readonly<Record<string, boolean>> = {},
  collapsedSections: Readonly<CollapsedSections> = {},
): SidebarNode[] {
  return [
    ...(collapsedSections.pinned ? [] : sections.pinned),
    ...(collapsedSections.folders
      ? []
      : sections.folders.flatMap((g) => (collapsedFolders[g.folder.id] ? [] : g.nodes))),
    ...(collapsedSections.inbox ? [] : sections.inbox),
  ];
}

function indexOfRoot(
  nodes: readonly SidebarNode[],
  selectedId: string | null,
  nodeById: ReadonlyMap<string, SidebarNode>,
): number {
  if (!selectedId) return -1;
  const rootId = getSidebarAncestorIds(nodeById, selectedId).at(-1) ?? selectedId;
  return nodes.findIndex((n) => n.thread.id === rootId);
}

export function findAdjacentThreadId(
  sections: SidebarSections,
  collapsedFolders: Readonly<Record<string, boolean>>,
  collapsedSections: Readonly<CollapsedSections>,
  selectedId: string | null,
  nodeById: ReadonlyMap<string, SidebarNode>,
  direction: "previous" | "next",
): string | null {
  const visible = new Set(flattenSidebarNodes(sections, collapsedFolders, collapsedSections));
  const nodes = flattenSidebarNodes(sections);
  const index = indexOfRoot(nodes, selectedId, nodeById);
  const ahead =
    direction === "next"
      ? nodes.slice(index + 1)
      : nodes
          .slice(0, index === -1 ? nodes.length : index)
          .slice()
          .reverse();
  return ahead.find((n) => visible.has(n))?.thread.id ?? null;
}

type AttentionReason = "needs_input" | "finished";

export interface AttentionTarget {
  rootId: string;
  ownerId: string;
  reason: AttentionReason;
}

function collectNeedsInputOwners(node: SidebarNode, out: SidebarNode[]): void {
  if (node.ownStatus === "needs_input") out.push(node);
  for (const child of node.children) {
    if (child.effectiveStatus === "needs_input") collectNeedsInputOwners(child, out);
  }
}

function resolveRootAttentionTargets(root: SidebarNode): AttentionTarget[] {
  if (root.effectiveStatus === "needs_input") {
    const owners: SidebarNode[] = [];
    collectNeedsInputOwners(root, owners);
    if (owners.length === 0) {
      return [{ rootId: root.thread.id, ownerId: root.thread.id, reason: "needs_input" }];
    }
    return owners.map((owner) => ({
      rootId: root.thread.id,
      ownerId: owner.thread.id,
      reason: "needs_input",
    }));
  }
  if (root.effectiveStatus === "finished") {
    return [{ rootId: root.thread.id, ownerId: root.thread.id, reason: "finished" }];
  }
  return [];
}

export function findNextAttentionTarget(
  sections: SidebarSections,
  selectedId: string | null,
  nodeById: ReadonlyMap<string, SidebarNode>,
): AttentionTarget | null {
  const nodes = flattenSidebarNodes(sections);
  const targets: { target: AttentionTarget; rootIndex: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    for (const target of resolveRootAttentionTargets(node)) {
      targets.push({ target, rootIndex: i });
    }
  }
  const first = targets[0];
  if (!first) return null;
  if (selectedId) {
    const exactIndex = targets.findIndex((entry) => entry.target.ownerId === selectedId);
    if (exactIndex !== -1) {
      return (targets[(exactIndex + 1) % targets.length] ?? first).target;
    }
    const rootIndex = indexOfRoot(nodes, selectedId, nodeById);
    if (rootIndex !== -1) {
      const next = targets.find((entry) => entry.rootIndex >= rootIndex);
      return (next ?? first).target;
    }
  }
  return first.target;
}

export function findNextAttentionThreadId(
  sections: SidebarSections,
  selectedId: string | null,
  nodeById: ReadonlyMap<string, SidebarNode>,
): string | null {
  return findNextAttentionTarget(sections, selectedId, nodeById)?.ownerId ?? null;
}
