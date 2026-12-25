import { getSidebarAncestorIds, type SidebarNode, type SidebarSections } from "../sidebar/sidebar";
import type { CollapsedSections } from "../sidebar/sidebarStore";
import { isImeKeyEvent, isModKey } from "./keyGuards";
import { isMac, type SingleShortcutAction } from "./keyboardShortcuts";

export type ShortcutAction =
  | SingleShortcutAction
  | "escape"
  | "previousThread"
  | "nextThread"
  | "previousSubagent"
  | "nextSubagent"
  | "historyBack"
  | "historyForward";

type ShortcutEvent = Pick<
  KeyboardEvent,
  | "key"
  | "code"
  | "metaKey"
  | "ctrlKey"
  | "altKey"
  | "shiftKey"
  | "repeat"
  | "isComposing"
  | "defaultPrevented"
  | "target"
> & { keyCode?: number; composedPath?: () => EventTarget[] };

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as Partial<HTMLElement> | null;
  return Boolean(el?.isContentEditable || (el?.tagName && EDITABLE_TAGS.has(el.tagName)));
}

const PRINTABLE_ASCII = /^[\x20-\x7e]$/;

function needsPhysicalFallback(key: string): boolean {
  return !PRINTABLE_ASCII.test(key);
}

function matchesKey(
  e: Pick<KeyboardEvent, "key" | "code">,
  expected: string,
  code: string,
): boolean {
  const key = e.key.toLowerCase();
  if (key === expected) return true;
  return needsPhysicalFallback(e.key) && e.code === code;
}

export function isTerminalShortcut(
  e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
    key?: string;
  },
): boolean {
  return (
    (e.code === "Backquote" || e.key === "`") && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
  );
}

export function isTerminalFocusExitShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
    isComposing?: boolean;
    keyCode?: number;
  },
): boolean {
  if (isImeKeyEvent({ isComposing: Boolean(e.isComposing), keyCode: e.keyCode })) return false;
  if (e.metaKey || e.altKey) return false;
  if (e.key === "F6" && !e.ctrlKey && !e.shiftKey) return true;
  return (e.key === "Escape" || e.code === "Escape") && e.ctrlKey && e.shiftKey;
}

export function resolveShortcut(
  e: ShortcutEvent,
  {
    overlayOpen,
    otherModalOpen,
    modalOpen = otherModalOpen,
    settingsTopModal = false,
    subagentPeekTopModal = false,
    mac = isMac(),
  }: {
    overlayOpen: boolean;
    otherModalOpen: boolean;
    modalOpen?: boolean;
    settingsTopModal?: boolean;
    subagentPeekTopModal?: boolean;
    mac?: boolean;
  },
): ShortcutAction | null {
  if (e.defaultPrevented || isImeKeyEvent(e)) return null;
  if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    return e.repeat ? null : "escape";
  }

  if (isTerminalShortcut(e)) return e.repeat ? null : "toggleTerminals";

  const key = e.key.toLowerCase();
  const anyModalOpen = modalOpen || otherModalOpen;
  const mod = isModKey(e, mac);
  if (mod) {
    if (matchesKey(e, "k", "KeyK") && !e.shiftKey && !e.altKey) {
      return otherModalOpen || e.repeat ? null : "quickSwitcher";
    }
    if (matchesKey(e, "f", "KeyF") && !e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "findInThread";
    }
    if (matchesKey(e, "n", "KeyN") && mac && !e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "newThread";
    }
    if ((e.code === "KeyB" || key === "b" || e.key === "∫") && e.altKey && !e.shiftKey) {
      return otherModalOpen ? null : "toggleRightSidebar";
    }
    if (matchesKey(e, "b", "KeyB") && !e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "toggleLeftSidebar";
    }
    if (matchesKey(e, "o", "KeyO") && e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "newThread";
    }
    if (matchesKey(e, ",", "Comma") && !e.shiftKey && !e.altKey) {
      return otherModalOpen && !settingsTopModal ? null : "toggleSettings";
    }
    if (matchesKey(e, "e", "KeyE") && e.shiftKey && !e.altKey) {
      return anyModalOpen || e.repeat ? null : "archiveThread";
    }
    if (
      !e.altKey &&
      (e.key === "/" || (!e.shiftKey && needsPhysicalFallback(e.key) && e.code === "Slash"))
    ) {
      return anyModalOpen || e.repeat ? null : "focusComposer";
    }
    if (matchesKey(e, ".", "Period") && !e.shiftKey && !e.altKey) {
      return anyModalOpen || e.repeat ? null : "stopTurn";
    }
    if (mac && !e.shiftKey && !e.altKey) {
      if (matchesKey(e, "[", "BracketLeft")) {
        return anyModalOpen || e.repeat ? null : "historyBack";
      }
      if (matchesKey(e, "]", "BracketRight")) {
        return anyModalOpen || e.repeat ? null : "historyForward";
      }
    }
  }

  if (
    (e.code === "Space" || e.key === " " || e.key === "\u00a0") &&
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey
  ) {
    return otherModalOpen || e.repeat ? null : "toggleDictation";
  }

  if (
    subagentPeekTopModal &&
    !e.repeat &&
    e.altKey &&
    e.shiftKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !isEditableTarget(e.composedPath?.()[0] ?? e.target)
  ) {
    if (e.key === "ArrowUp") return "previousSubagent";
    if (e.key === "ArrowDown") return "nextSubagent";
  }

  if (overlayOpen || anyModalOpen || e.repeat) return null;
  if (!e.altKey || e.metaKey || e.ctrlKey || isEditableTarget(e.composedPath?.()[0] ?? e.target)) {
    return null;
  }
  if (e.shiftKey) {
    if (e.code === "KeyU" || key === "u" || e.key === "¨") return "nextAttention";
    if (e.key === "ArrowUp") return "previousSubagent";
    if (e.key === "ArrowDown") return "nextSubagent";
    return null;
  }
  if (e.key === "ArrowUp") return "previousThread";
  if (e.key === "ArrowDown") return "nextThread";
  if (!mac) {
    if (e.key === "ArrowLeft") return "historyBack";
    if (e.key === "ArrowRight") return "historyForward";
  }
  return null;
}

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
    for (const target of resolveRootAttentionTargets(nodes[i])) {
      targets.push({ target, rootIndex: i });
    }
  }
  if (targets.length === 0) return null;
  if (selectedId) {
    const exactIndex = targets.findIndex((entry) => entry.target.ownerId === selectedId);
    if (exactIndex !== -1) {
      return targets[(exactIndex + 1) % targets.length].target;
    }
    const rootIndex = indexOfRoot(nodes, selectedId, nodeById);
    if (rootIndex !== -1) {
      const next = targets.find((entry) => entry.rootIndex >= rootIndex);
      return (next ?? targets[0]).target;
    }
  }
  return targets[0].target;
}

export function findNextAttentionThreadId(
  sections: SidebarSections,
  selectedId: string | null,
  nodeById: ReadonlyMap<string, SidebarNode>,
): string | null {
  return findNextAttentionTarget(sections, selectedId, nodeById)?.ownerId ?? null;
}
