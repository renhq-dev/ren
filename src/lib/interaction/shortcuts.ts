import { getSidebarAncestorIds, type SidebarNode, type SidebarSections } from "../sidebar/sidebar";
import type { CollapsedSections } from "../sidebar/sidebarStore";
import { isImeComposing } from "./ime";

export type ShortcutAction =
  | "escape"
  | "newThread"
  | "quickSwitcher"
  | "findInThread"
  | "toggleLeftSidebar"
  | "toggleRightSidebar"
  | "toggleSettings"
  | "toggleTerminals"
  | "previousThread"
  | "nextThread"
  | "nextAttention"
  | "focusComposer"
  | "toggleDictation"
  | "stopTurn"
  | "archiveThread"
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

export function isTerminalShortcut(
  e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): boolean {
  return e.code === "Backquote" && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
}

export function resolveShortcut(
  e: ShortcutEvent,
  { overlayOpen, otherModalOpen }: { overlayOpen: boolean; otherModalOpen: boolean },
): ShortcutAction | null {
  if (e.defaultPrevented || isImeComposing(e)) return null;
  if (e.key === "Escape") return e.repeat ? null : "escape";

  if (isTerminalShortcut(e)) return e.repeat ? null : "toggleTerminals";

  const mod = e.metaKey || e.ctrlKey;
  if (mod) {
    const key = e.key.toLowerCase();
    if (key === "k" && !e.shiftKey && !e.altKey) {
      return otherModalOpen || e.repeat ? null : "quickSwitcher";
    }
    if (key === "f" && !e.shiftKey && !e.altKey) return otherModalOpen ? null : "findInThread";
    if (key === "n" && e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) return "newThread";
    if (e.code === "KeyB" && e.altKey && !e.shiftKey) return "toggleRightSidebar";
    if (key === "b" && !e.shiftKey && !e.altKey) return "toggleLeftSidebar";
    if (key === "o" && e.shiftKey) return "newThread";
    if (key === "," && !e.shiftKey) return "toggleSettings";
  }

  if (e.code === "Space" && e.altKey && !mod && !e.shiftKey) {
    return otherModalOpen || e.repeat ? null : "toggleDictation";
  }

  if (overlayOpen || otherModalOpen || e.repeat) return null;
  if (mod) {
    if (e.altKey) return null;
    if (e.shiftKey) return e.code === "KeyE" ? "archiveThread" : null;
    if (e.code === "Slash") return "focusComposer";
    if (e.code === "Period" || e.key === ".") return "stopTurn";
    if (!e.metaKey || e.ctrlKey) return null;
    if (e.code === "BracketLeft" || e.key === "[") return "historyBack";
    if (e.code === "BracketRight" || e.key === "]") return "historyForward";
    return null;
  }
  if (!e.altKey || isEditableTarget(e.composedPath?.()[0] ?? e.target)) return null;
  if (e.shiftKey) return e.code === "KeyU" ? "nextAttention" : null;
  if (e.key === "ArrowUp") return "previousThread";
  if (e.key === "ArrowDown") return "nextThread";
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

export function findNextAttentionThreadId(
  sections: SidebarSections,
  selectedId: string | null,
  nodeById: ReadonlyMap<string, SidebarNode>,
): string | null {
  const nodes = flattenSidebarNodes(sections);
  const start = indexOfRoot(nodes, selectedId, nodeById) + 1;
  const next = [...nodes.slice(start), ...nodes.slice(0, start)].find(
    (n) => n.effectiveStatus === "needs_input" || n.effectiveStatus === "finished",
  );
  return next?.thread.id ?? null;
}
