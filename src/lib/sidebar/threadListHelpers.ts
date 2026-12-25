import type { SidebarState } from "@ren/protocol/ren/sidebar";
import {
  focusFirstAvailable,
  isFocusableTarget,
  isFocusLost,
  pickNeighbor,
} from "../interaction/focusHandoff";
import { threadDisplayName } from "../threads/threads";
import type { SidebarFolderGroup, SidebarNode } from "./sidebar";
import type { SidebarDragSnapshot } from "./threadDrag";

type ThreadDropBucket =
  | { kind: "pinned" }
  | { kind: "inbox" }
  | { kind: "folder"; folderId: string };

export interface ThreadListDraftItem {
  active: boolean;
  label: string;
  forked?: boolean;
  hasContent: boolean;
  folderId?: string | null;
}

export type ThreadListMenuTarget =
  | { kind: "agent"; threadId: string }
  | { kind: "folder"; folderId: string }
  | { kind: "sort" };

export type ThreadListDragGhostContent =
  | {
      kind: "thread";
      node: SidebarNode;
      name: string;
      hostLabel: string | null;
    }
  | {
      kind: "draft";
      draft: ThreadListDraftItem;
    }
  | {
      kind: "folder";
      name: string;
      collapsed: boolean;
    };

export const DRAFT_KEY = "draft";

export const nodeKey = (node: SidebarNode) => node.thread.id;

export function snapSelection(el: HTMLElement | undefined): void {
  if (!el) return;
  el.dataset.selectionSnap = "";
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      delete el.dataset.selectionSnap;
    }),
  );
}

export function resolveShownDraft(
  draft: ThreadListDraftItem | null | undefined,
): ThreadListDraftItem | null {
  return draft && (draft.active || draft.hasContent) ? draft : null;
}

export function resolveDraftFolderId(
  draft: ThreadListDraftItem | null,
  folders: readonly SidebarFolderGroup[],
): string | null {
  const folderId = draft?.folderId;
  return folderId && folders.some((g) => g.folder.id === folderId) ? folderId : null;
}

export function resolveThreadBucket(
  sidebarState: SidebarState,
  threadId: string,
): ThreadDropBucket {
  if (sidebarState.pinnedIds.includes(threadId)) return { kind: "pinned" };
  const folderId = sidebarState.agentFolders[threadId];
  if (folderId && sidebarState.folders.some((f) => f.id === folderId)) {
    return { kind: "folder", folderId };
  }
  return { kind: "inbox" };
}

export function shouldShowEmptyInboxDrop(
  dragState: SidebarDragSnapshot,
  inboxVisible: boolean,
): boolean {
  if (dragState.phase !== "dragging" || inboxVisible) return false;
  if (dragState.item.kind === "thread") return dragState.item.sourceBucket.kind !== "inbox";
  if (dragState.item.kind === "draft") return dragState.item.sourceBucket.kind !== "inbox";
  return false;
}

export function isThreadPeekable(
  threadId: string,
  selectedId: string | null,
  draftActive: boolean | undefined,
  pendingThreadIds: ReadonlySet<string> | undefined,
): boolean {
  return !(selectedId === threadId && !draftActive) && !pendingThreadIds?.has(threadId);
}

export function resolveThreadListDragGhost(
  dragState: SidebarDragSnapshot,
  nodeById: ReadonlyMap<string, SidebarNode>,
  shownDraft: ThreadListDraftItem | null,
  folders: readonly SidebarFolderGroup[],
  collapsedFolders: Readonly<Record<string, boolean>>,
  hostLabelFor?: (threadId: string) => string | null,
): ThreadListDragGhostContent | null {
  if (dragState.phase === "idle") return null;
  const { item } = dragState;
  if (item.kind === "thread") {
    const node = nodeById.get(item.threadId);
    if (!node) return null;
    return {
      kind: "thread",
      node,
      name: threadDisplayName(node.thread),
      hostLabel: hostLabelFor?.(node.thread.id) ?? null,
    };
  }
  if (item.kind === "draft") {
    if (!shownDraft) return null;
    return { kind: "draft", draft: shownDraft };
  }
  const group = folders.find((g) => g.folder.id === item.folderId);
  if (!group) return null;
  return {
    kind: "folder",
    name: group.folder.name,
    collapsed: collapsedFolders[group.folder.id] ?? false,
  };
}

export function resolveContextMenuAnchor(
  event: MouseEvent & { currentTarget: HTMLElement },
  fallbackEl: HTMLElement,
): { anchorEl: HTMLElement; rect: DOMRect; byKeyboard: boolean } {
  const byKeyboard = event.clientX === 0 && event.clientY === 0;
  const anchorEl =
    byKeyboard && event.target instanceof HTMLElement && event.currentTarget.contains(event.target)
      ? event.target
      : fallbackEl;
  const rect = byKeyboard
    ? anchorEl.getBoundingClientRect()
    : new DOMRect(event.clientX, event.clientY);
  return { anchorEl, rect, byKeyboard };
}

function visibleRowTargets(listEl: HTMLElement | undefined): HTMLElement[] {
  return Array.from(
    listEl?.querySelectorAll<HTMLElement>(
      '[data-thread-row="true"] > button:first-of-type, [data-folder-id] > [data-disclosure] > button:first-of-type',
    ) ?? [],
  ).filter((el) => isFocusableTarget(el));
}

function sectionToggleTargets(listEl: HTMLElement | undefined): HTMLElement[] {
  return Array.from(listEl?.querySelectorAll<HTMLElement>("[data-section] button") ?? []).filter(
    (el) => isFocusableTarget(el),
  );
}

export function captureRowRemovalFallback(
  listEl: HTMLElement | undefined,
  rowEl: HTMLElement | null,
): HTMLElement[] {
  const candidates: HTMLElement[] = [];
  if (rowEl) {
    const ownBtn = rowEl.querySelector<HTMLElement>("button:first-of-type");
    const rowsList = visibleRowTargets(listEl);
    if (ownBtn) {
      const neighbor = pickNeighbor(rowsList, rowsList.indexOf(ownBtn));
      if (neighbor) candidates.push(neighbor);
    }
    const folderToggle = rowEl
      .closest("[data-folder-id]")
      ?.querySelector<HTMLElement>("[data-disclosure] > button:first-of-type");
    if (folderToggle && folderToggle !== ownBtn) candidates.push(folderToggle);
    const sectionToggle = rowEl.closest("[data-section]")?.querySelector<HTMLElement>("button");
    if (sectionToggle && sectionToggle !== ownBtn) candidates.push(sectionToggle);
  }
  return candidates;
}

export function captureFolderRemovalFallback(
  listEl: HTMLElement | undefined,
  folderGroup: HTMLElement | null,
): (HTMLElement | null | undefined)[] {
  const folderToggles = Array.from(
    listEl?.querySelectorAll<HTMLElement>(
      "[data-folder-id] > [data-disclosure] > button:first-of-type",
    ) ?? [],
  ).filter((el) => isFocusableTarget(el));
  const ownToggle = folderGroup?.querySelector<HTMLElement>(
    "[data-disclosure] > button:first-of-type",
  );
  const neighborFolder = ownToggle
    ? pickNeighbor(folderToggles, folderToggles.indexOf(ownToggle))
    : null;
  return [
    neighborFolder,
    ...captureRowRemovalFallback(
      listEl,
      folderGroup?.querySelector<HTMLElement>("[data-disclosure]") ?? folderGroup,
    ),
  ];
}

export function restoreFocusAfterRemoval(
  listEl: HTMLElement | undefined,
  removedEl: HTMLElement | null,
  candidates: readonly (HTMLElement | null | undefined)[],
): void {
  requestAnimationFrame(() => {
    if (!isFocusLost(removedEl)) return;
    focusFirstAvailable(
      [...candidates, ...visibleRowTargets(listEl), ...sectionToggleTargets(listEl)],
      { reveal: true },
    );
  });
}

export function focusMovedFolder(listEl: HTMLElement | undefined, folderId: string): void {
  requestAnimationFrame(() => {
    const group = listEl?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(folderId)}"]`);
    group?.scrollIntoView?.({ block: "nearest" });
    if (!isFocusLost()) return;
    const menuTrigger = group?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    const toggleBtn = group?.querySelector<HTMLElement>("[data-disclosure] > button:first-of-type");
    focusFirstAvailable([menuTrigger, toggleBtn], { reveal: true });
  });
}
