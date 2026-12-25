import { clamp } from "../math";
import { computeVerticalSlotTarget } from "../motion/listDrag";
import {
  createPointerDragEngine,
  escapeAttrValue,
  MOUSE_DRAG_THRESHOLD_PX,
} from "../motion/pointerDrag";
import type { SidebarSectionKey } from "./sidebar";

export const TOUCH_LONG_PRESS_MS = 300;
export const TOUCH_SLOP_PX = 8;
export const SPRING_LOAD_EXPAND_MS = 480;

const FLOATING_PIN_HEIGHT_PX = 30;
const FLOATING_PIN_INSET_X = 8;
const FLOATING_PIN_TOP_OFFSET = 8;
const FLOATING_PIN_MIN_W = 112;
const FLOATING_PIN_MAX_W = 128;
const FOLDER_X_TOLERANCE_PX = 24;
const FOLDER_Y_TOLERANCE_PX = 4;
const IGNORED_START_SELECTOR =
  'button[data-arm], [data-drag-ignore], input, textarea, select, [contenteditable="true"]';

type ThreadDropBucket =
  | { kind: "pinned" }
  | { kind: "inbox" }
  | { kind: "folder"; folderId: string };

type SidebarDragItem =
  | {
      kind: "thread";
      threadId: string;
      sourceBucket: ThreadDropBucket;
      sourceKey: string;
    }
  | {
      kind: "folder";
      folderId: string;
      sourceIndex: number;
      sourceKey: string;
    };

type SidebarDropTarget =
  | { kind: "pinned" }
  | { kind: "inbox" }
  | { kind: "folder"; folderId: string }
  | {
      kind: "folder-slot";
      insertIndex: number;
      targetIndex: number;
      indicatorY: number;
    };

type SidebarExpandCandidate =
  | { kind: "folder"; folderId: string }
  | { kind: "section"; section: SidebarSectionKey };

interface FloatingPinRect {
  left: number;
  top: number;
  width: number;
}

export type SidebarDragSnapshot =
  | { phase: "idle" }
  | {
      phase: "dragging" | "settling";
      item: SidebarDragItem;
      target: SidebarDropTarget | null;
      rect: { width: number; height: number };
      floatingPinRect: FloatingPinRect | null;
    };

interface SidebarDragOptions {
  listEl: HTMLElement;
  getScrollEl?: (() => HTMLElement | undefined) | undefined;
  canStart: () => boolean;
  resolveThreadBucket: (threadId: string) => ThreadDropBucket;
  resolveFolderIndex: (folderId: string) => number;
  getFolderCount: () => number;
  isPinnedSectionVisible: () => boolean;
  onDragStart?: (() => void) | undefined;
  onStateChange: (snapshot: SidebarDragSnapshot) => void;
  onDropThread: (threadId: string, target: ThreadDropBucket) => void;
  onReorderFolder: (folderId: string, targetIndex: number) => void;
  onExpandFolder?: ((folderId: string) => void) | undefined;
  onExpandSection?: ((section: SidebarSectionKey) => void) | undefined;
}

export interface SidebarDragController {
  dispose: () => void;
  cancelImmediate: () => void;
  setGhostEl: (el: HTMLElement | undefined) => void;
  setFloatingPinEl: (el: HTMLElement | undefined) => void;
}

function pointInRect(
  x: number,
  y: number,
  rect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">,
): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function isSameThreadBucket(source: ThreadDropBucket, target: SidebarDropTarget): boolean {
  if (source.kind !== target.kind) return false;
  if (source.kind === "folder" && target.kind === "folder") {
    return source.folderId === target.folderId;
  }
  return true;
}

export function computeFolderInsertTarget(
  clientX: number,
  clientY: number,
  listRect: Pick<DOMRectReadOnly, "left" | "right" | "top">,
  folderRects: readonly Pick<DOMRectReadOnly, "top" | "bottom" | "height">[],
  sourceIndex: number,
): Extract<SidebarDropTarget, { kind: "folder-slot" }> | null {
  const slot = computeVerticalSlotTarget(clientX, clientY, listRect, folderRects, sourceIndex, {
    xTolerance: FOLDER_X_TOLERANCE_PX,
    yTolerance: FOLDER_Y_TOLERANCE_PX,
  });
  return slot ? { kind: "folder-slot", ...slot } : null;
}

function computeFloatingPinRect(
  hostRect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "width">,
): FloatingPinRect {
  const width = clamp(Math.round(hostRect.width * 0.48), FLOATING_PIN_MIN_W, FLOATING_PIN_MAX_W);
  return {
    left: Math.round(hostRect.right - width - FLOATING_PIN_INSET_X),
    top: Math.round(hostRect.top + FLOATING_PIN_TOP_OFFSET),
    width,
  };
}

function sameDropTarget(a: SidebarDropTarget | null, b: SidebarDropTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "folder" && b.kind === "folder") return a.folderId === b.folderId;
  if (a.kind === "folder-slot" && b.kind === "folder-slot") {
    return (
      a.insertIndex === b.insertIndex &&
      a.targetIndex === b.targetIndex &&
      a.indicatorY === b.indicatorY
    );
  }
  return true;
}

function expandCandidateKey(candidate: SidebarExpandCandidate | null): string | null {
  if (!candidate) return null;
  return candidate.kind === "folder"
    ? `folder:${candidate.folderId}`
    : `section:${candidate.section}`;
}

function targetHapticKey(target: SidebarDropTarget | null): string | null {
  if (!target) return null;
  if (target.kind === "folder") return `folder:${target.folderId}`;
  if (target.kind === "folder-slot") return `slot:${target.targetIndex}`;
  return target.kind;
}

export function createSidebarDragController(options: SidebarDragOptions): SidebarDragController {
  const { listEl } = options;

  let floatingPinRect: FloatingPinRect | null = null;
  let floatingPinArmed = false;
  let floatingPinEl: HTMLElement | undefined;
  let expandTimer: ReturnType<typeof setTimeout> | undefined;
  let expandKey: string | null = null;

  const clearExpandTimer = () => {
    if (expandTimer !== undefined) {
      clearTimeout(expandTimer);
      expandTimer = undefined;
    }
    expandKey = null;
  };

  const syncExpandCandidate = (candidate: SidebarExpandCandidate | null) => {
    const nextKey = expandCandidateKey(candidate);
    if (nextKey === expandKey) return;
    clearExpandTimer();
    if (!candidate || !nextKey) return;
    expandKey = nextKey;
    expandTimer = setTimeout(() => {
      expandTimer = undefined;
      if (candidate.kind === "folder") options.onExpandFolder?.(candidate.folderId);
      else options.onExpandSection?.(candidate.section);
      expandKey = null;
      queueMicrotask(() => {
        engine.reevaluateHover();
      });
    }, SPRING_LOAD_EXPAND_MS);
  };

  const hitTestSidebar = (
    item: SidebarDragItem,
    pointerX: number,
    pointerY: number,
    startY: number,
  ): {
    target: SidebarDropTarget | null;
    expandCandidate: SidebarExpandCandidate | null;
  } => {
    if (item.kind === "thread" && floatingPinRect && floatingPinEl) {
      const pinRect = floatingPinEl.getBoundingClientRect();
      if (pinRect.width > 0 && pinRect.height > 0) {
        const insidePin = pointInRect(pointerX, pointerY, pinRect);
        if (!floatingPinArmed) {
          if (!insidePin || pointerY <= startY - MOUSE_DRAG_THRESHOLD_PX) {
            floatingPinArmed = true;
          }
        }
        if (floatingPinArmed && insidePin) {
          return {
            target: item.sourceBucket.kind === "pinned" ? null : { kind: "pinned" },
            expandCandidate: null,
          };
        }
      }
    }

    const scrollEl = options.getScrollEl?.();
    if (scrollEl) {
      const scrollRect = scrollEl.getBoundingClientRect();
      if (scrollRect.height > 0 && !pointInRect(pointerX, pointerY, scrollRect)) {
        return { target: null, expandCandidate: null };
      }
    }

    if (item.kind === "folder") {
      const foldersSection = listEl.querySelector<HTMLElement>('[data-section="folders"]');
      if (!foldersSection) return { target: null, expandCandidate: null };
      const sectionRect = foldersSection.getBoundingClientRect();
      if (
        sectionRect.height > 0 &&
        (pointerY < sectionRect.top - FOLDER_Y_TOLERANCE_PX ||
          pointerY > sectionRect.bottom + FOLDER_Y_TOLERANCE_PX)
      ) {
        return { target: null, expandCandidate: null };
      }
      for (const other of listEl.querySelectorAll<HTMLElement>(
        '[data-section="pinned"], [data-section="inbox"]',
      )) {
        const rect = other.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && pointInRect(pointerX, pointerY, rect)) {
          return { target: null, expandCandidate: null };
        }
      }
      const folderNodes = [
        ...foldersSection.querySelectorAll<HTMLElement>(
          '[data-drop-zone="folder"][data-folder-id]',
        ),
      ];
      const rects = folderNodes
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const liveIndex = options.resolveFolderIndex(item.folderId);
      const sourceIndex = liveIndex >= 0 ? liveIndex : item.sourceIndex;
      const target = computeFolderInsertTarget(
        pointerX,
        pointerY,
        listEl.getBoundingClientRect(),
        rects,
        sourceIndex,
      );
      return { target, expandCandidate: null };
    }

    const folders = listEl.querySelectorAll<HTMLElement>(
      '[data-drop-zone="folder"][data-folder-id]',
    );
    for (const el of folders) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || !pointInRect(pointerX, pointerY, rect)) continue;
      const folderId = el.dataset.folderId;
      if (!folderId) continue;
      const expandCandidate: SidebarExpandCandidate | null =
        el.dataset.collapsed === "true" ? { kind: "folder", folderId } : null;
      const candidateTarget: SidebarDropTarget = { kind: "folder", folderId };
      const same = isSameThreadBucket(item.sourceBucket, candidateTarget);
      return { target: same ? null : candidateTarget, expandCandidate };
    }

    const pinnedZones = listEl.querySelectorAll<HTMLElement>('[data-drop-zone="pinned"]');
    for (const el of pinnedZones) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || !pointInRect(pointerX, pointerY, rect)) continue;
      const expandCandidate: SidebarExpandCandidate | null =
        el.dataset.collapsed === "true" ? { kind: "section", section: "pinned" } : null;
      const same = isSameThreadBucket(item.sourceBucket, { kind: "pinned" });
      return { target: same ? null : { kind: "pinned" }, expandCandidate };
    }

    const inboxZones = listEl.querySelectorAll<HTMLElement>('[data-drop-zone="inbox"]');
    for (const el of inboxZones) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || !pointInRect(pointerX, pointerY, rect)) continue;
      const expandCandidate: SidebarExpandCandidate | null =
        el.dataset.collapsed === "true" ? { kind: "section", section: "inbox" } : null;
      const same = isSameThreadBucket(item.sourceBucket, { kind: "inbox" });
      return { target: same ? null : { kind: "inbox" }, expandCandidate };
    }

    const foldersHeader = listEl.querySelector<HTMLElement>('[data-expand-section="folders"]');
    if (foldersHeader?.dataset.collapsed === "true") {
      const rect = foldersHeader.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && pointInRect(pointerX, pointerY, rect)) {
        return { target: null, expandCandidate: { kind: "section", section: "folders" } };
      }
    }

    return { target: null, expandCandidate: null };
  };

  const engine = createPointerDragEngine<SidebarDragItem, SidebarDropTarget>({
    listEl,
    getScrollEl: options.getScrollEl,
    getGestureLockEl: () => listEl.closest("aside") ?? listEl,
    canStart: options.canStart,
    touchLongPress: { delayMs: TOUCH_LONG_PRESS_MS, slopPx: TOUCH_SLOP_PX },
    resolveDraggable: (target) => {
      if (!(target instanceof Element)) return null;
      if (target.closest(IGNORED_START_SELECTOR)) return null;
      const dragEl = target.closest<HTMLElement>("[data-drag-kind]");
      if (!dragEl || !listEl.contains(dragEl)) return null;
      const kind = dragEl.dataset.dragKind;
      if (kind === "thread") {
        const threadId = dragEl.dataset.dragId;
        if (!threadId) return null;
        return {
          sourceEl: dragEl,
          item: {
            kind: "thread",
            threadId,
            sourceBucket: options.resolveThreadBucket(threadId),
            sourceKey: `thread:${threadId}`,
          },
        };
      }
      if (kind === "folder") {
        if (options.getFolderCount() < 2) return null;
        const folderId = dragEl.dataset.dragId;
        if (!folderId) return null;
        const sourceIndex = options.resolveFolderIndex(folderId);
        if (sourceIndex < 0) return null;
        return {
          sourceEl: dragEl,
          item: {
            kind: "folder",
            folderId,
            sourceIndex,
            sourceKey: `folder:${folderId}`,
          },
        };
      }
      return null;
    },
    resolveSettleRect: (item) => {
      const destEl = listEl.querySelector<HTMLElement>(
        `[data-drag-key="${escapeAttrValue(item.sourceKey)}"]`,
      );
      return destEl?.getBoundingClientRect() ?? null;
    },
    hitTest: (item, pointer) => {
      const { target, expandCandidate } = hitTestSidebar(
        item,
        pointer.x,
        pointer.y,
        pointer.startY,
      );
      syncExpandCandidate(expandCandidate);
      return target;
    },
    sameTarget: sameDropTarget,
    targetHapticKey,
    onDragStart: () => options.onDragStart?.(),
    onBeforeCommit: (item, start) => {
      if (item.kind === "thread" && !options.isPinnedSectionVisible()) {
        const hostRect = (options.getScrollEl?.() ?? listEl).getBoundingClientRect();
        floatingPinRect = computeFloatingPinRect(hostRect);
        const overlapsStart =
          start.x >= floatingPinRect.left &&
          start.x <= floatingPinRect.left + floatingPinRect.width &&
          start.y >= floatingPinRect.top &&
          start.y <= floatingPinRect.top + FLOATING_PIN_HEIGHT_PX;
        floatingPinArmed = !overlapsStart;
      } else {
        floatingPinRect = null;
        floatingPinArmed = false;
      }
    },
    onSettleStart: () => {
      floatingPinRect = null;
      clearExpandTimer();
    },
    onReset: () => {
      clearExpandTimer();
      floatingPinRect = null;
      floatingPinArmed = false;
    },
    onStateChange: (state) => {
      if (state.phase === "idle") {
        options.onStateChange({ phase: "idle" });
        return;
      }
      options.onStateChange({
        phase: state.phase,
        item: state.item,
        target: state.target,
        rect: state.rect,
        floatingPinRect,
      });
    },
    onDrop: (item, target) => {
      if (!target) return;
      if (item.kind === "thread") {
        if (
          (target.kind === "pinned" || target.kind === "inbox" || target.kind === "folder") &&
          !isSameThreadBucket(item.sourceBucket, target)
        ) {
          options.onDropThread(item.threadId, target);
        }
      } else if (target.kind === "folder-slot") {
        options.onReorderFolder(item.folderId, target.targetIndex);
      }
    },
  });

  return {
    dispose: engine.dispose,
    cancelImmediate: engine.cancelImmediate,
    setGhostEl: engine.setGhostEl,
    setFloatingPinEl: (el) => {
      floatingPinEl = el;
    },
  };
}
