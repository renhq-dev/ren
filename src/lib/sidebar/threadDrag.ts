import { clamp } from "../interaction/placement";
import { suppressGhostClick } from "../motion/gestures";
import {
  createSpringSlot,
  prefersReducedMotion,
  REST_PX,
  SPRING_UI,
  VelocityTracker,
} from "../motion/spring";
import { haptic } from "../platform/platform";
import type { SidebarSectionKey } from "./sidebar";

export const MOUSE_DRAG_THRESHOLD_PX = 6;
export const TOUCH_LONG_PRESS_MS = 300;
export const TOUCH_SLOP_PX = 8;
export const AUTO_SCROLL_EDGE_PX = 40;
export const SPRING_LOAD_EXPAND_MS = 480;

const FLOATING_PIN_HEIGHT_PX = 34;
const FLOATING_PIN_INSET_X = 8;
const FLOATING_PIN_HEADER_GAP_PX = 4;
const FLOATING_PIN_COMPACT_MAX_W = 132;
const AUTO_SCROLL_MIN_PX_SEC = 120;
const AUTO_SCROLL_MAX_EXTRA_PX_SEC = 420;
const FOLDER_X_TOLERANCE_PX = 24;
const FOLDER_Y_TOLERANCE_PX = 4;
const MAX_RELEASE_VELOCITY_PX_SEC = 1800;
const IGNORED_START_SELECTOR =
  'button[data-arm], [data-drag-ignore], input, textarea, select, [contenteditable="true"]';

type ThreadDropBucket =
  | { kind: "pinned" }
  | { kind: "inbox" }
  | { kind: "folder"; folderId: string };

type DraftDropBucket = { kind: "inbox" } | { kind: "folder"; folderId: string };

type SidebarDragItem =
  | {
      kind: "thread";
      threadId: string;
      sourceBucket: ThreadDropBucket;
      sourceKey: string;
    }
  | {
      kind: "draft";
      sourceBucket: DraftDropBucket;
      sourceKey: "draft";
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
  getScrollEl?: () => HTMLElement | undefined;
  canStart: () => boolean;
  isCreatingThread: (threadId: string) => boolean;
  resolveThreadBucket: (threadId: string) => ThreadDropBucket;
  resolveDraftBucket: () => DraftDropBucket;
  resolveFolderIndex: (folderId: string) => number;
  getFolderCount: () => number;
  isPinnedSectionVisible: () => boolean;
  onDragStart?: () => void;
  onStateChange: (snapshot: SidebarDragSnapshot) => void;
  onDropThread: (threadId: string, target: ThreadDropBucket) => void;
  onDropDraft: (target: DraftDropBucket) => void;
  onReorderFolder: (folderId: string, targetIndex: number) => void;
  onExpandFolder?: (folderId: string) => void;
  onExpandSection?: (section: SidebarSectionKey) => void;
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

export function isSameDraftBucket(source: DraftDropBucket, target: SidebarDropTarget): boolean {
  if (source.kind !== target.kind) return false;
  if (source.kind === "folder" && target.kind === "folder") {
    return source.folderId === target.folderId;
  }
  return true;
}

export function computeAutoScrollVelocity(
  clientX: number,
  clientY: number,
  scrollRect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom" | "height">,
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll <= 0 || scrollRect.height <= 0) return 0;
  if (clientX < scrollRect.left - 24 || clientX > scrollRect.right + 24) return 0;
  const distTop = clientY - scrollRect.top;
  if (distTop >= 0 && distTop < AUTO_SCROLL_EDGE_PX && scrollTop > 0) {
    const ratio = clamp((AUTO_SCROLL_EDGE_PX - distTop) / AUTO_SCROLL_EDGE_PX, 0, 1);
    return -(AUTO_SCROLL_MIN_PX_SEC + ratio * ratio * AUTO_SCROLL_MAX_EXTRA_PX_SEC);
  }
  const distBottom = scrollRect.bottom - clientY;
  if (distBottom >= 0 && distBottom < AUTO_SCROLL_EDGE_PX && scrollTop < maxScroll) {
    const ratio = clamp((AUTO_SCROLL_EDGE_PX - distBottom) / AUTO_SCROLL_EDGE_PX, 0, 1);
    return AUTO_SCROLL_MIN_PX_SEC + ratio * ratio * AUTO_SCROLL_MAX_EXTRA_PX_SEC;
  }
  return 0;
}

export function computeFolderInsertTarget(
  clientX: number,
  clientY: number,
  listRect: Pick<DOMRectReadOnly, "left" | "right" | "top">,
  folderRects: readonly Pick<DOMRectReadOnly, "top" | "bottom" | "height">[],
  sourceIndex: number,
): Extract<SidebarDropTarget, { kind: "folder-slot" }> | null {
  if (folderRects.length < 2) return null;
  if (
    clientX < listRect.left - FOLDER_X_TOLERANCE_PX ||
    clientX > listRect.right + FOLDER_X_TOLERANCE_PX
  ) {
    return null;
  }
  const first = folderRects[0];
  const last = folderRects[folderRects.length - 1];
  if (
    clientY < first.top - FOLDER_Y_TOLERANCE_PX ||
    clientY > last.bottom + FOLDER_Y_TOLERANCE_PX
  ) {
    return null;
  }
  let insertIndex = folderRects.length;
  for (let i = 0; i < folderRects.length; i++) {
    const mid = folderRects[i].top + folderRects[i].height / 2;
    if (clientY < mid) {
      insertIndex = i;
      break;
    }
  }
  const targetIndex = insertIndex > sourceIndex ? insertIndex - 1 : insertIndex;
  if (targetIndex === sourceIndex) return null;
  const viewportY =
    insertIndex === 0
      ? first.top - 1
      : insertIndex === folderRects.length
        ? last.bottom + 1
        : (folderRects[insertIndex - 1].bottom + folderRects[insertIndex].top) / 2;
  return {
    kind: "folder-slot",
    insertIndex,
    targetIndex,
    indicatorY: Math.round((viewportY - listRect.top) * 100) / 100,
  };
}

function computeFloatingPinRect(
  hostRect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "width">,
): FloatingPinRect {
  if (hostRect.top >= FLOATING_PIN_HEIGHT_PX + FLOATING_PIN_HEADER_GAP_PX + 4) {
    return {
      left: Math.round(hostRect.left + FLOATING_PIN_INSET_X),
      top: Math.round(hostRect.top - FLOATING_PIN_HEIGHT_PX - FLOATING_PIN_HEADER_GAP_PX),
      width: Math.max(120, Math.round(hostRect.width - FLOATING_PIN_INSET_X * 2)),
    };
  }
  const width = Math.min(
    FLOATING_PIN_COMPACT_MAX_W,
    Math.max(104, Math.round(hostRect.width * 0.45)),
  );
  return {
    left: Math.round(hostRect.right - width - FLOATING_PIN_INSET_X),
    top: Math.round(hostRect.top + FLOATING_PIN_HEADER_GAP_PX),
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

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function createSidebarDragController(options: SidebarDragOptions): SidebarDragController {
  const { listEl } = options;
  const listeners = new AbortController();
  const tracker = new VelocityTracker();
  const settleSlot = createSpringSlot();

  let phase: "idle" | "pending" | "dragging" | "settling" = "idle";
  let activeItem: SidebarDragItem | null = null;
  let pendingSourceEl: HTMLElement | null = null;
  let activeTarget: SidebarDropTarget | null = null;
  let pointerId = -1;
  let pointerType = "";
  let startX = 0;
  let startY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let grabOffsetX = 0;
  let grabOffsetY = 0;
  let ghostX = 0;
  let ghostY = 0;
  let sourceSize = { width: 0, height: 0 };
  let floatingPinRect: FloatingPinRect | null = null;
  let floatingPinArmed = false;
  let ghostEl: HTMLElement | undefined;
  let floatingPinEl: HTMLElement | undefined;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let expandTimer: ReturnType<typeof setTimeout> | undefined;
  let expandKey: string | null = null;
  let moveFrame = 0;
  let scrollFrame = 0;
  let lastScrollTime = 0;
  let autoScrolling = false;
  let touchMoveAbort: AbortController | null = null;
  let pendingScrollAbort: AbortController | null = null;
  let dragScrollAbort: AbortController | null = null;
  let stopGhostClick: (() => void) | undefined;
  let cancelReleaseAbort: AbortController | null = null;
  let lastTargetHaptic: string | null = null;

  const sidebarRoot = () => listEl.closest("aside") ?? listEl;

  const setDraggingAttributes = (active: boolean) => {
    const root = sidebarRoot();
    if (active) {
      root.dataset.threadDragging = "true";
      listEl.dataset.dragging = "true";
    } else {
      delete root.dataset.threadDragging;
      delete listEl.dataset.dragging;
    }
  };

  const clearLongPress = () => {
    if (longPressTimer !== undefined) {
      clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
    pendingScrollAbort?.abort();
    pendingScrollAbort = null;
  };

  const clearExpandTimer = () => {
    if (expandTimer !== undefined) {
      clearTimeout(expandTimer);
      expandTimer = undefined;
    }
    expandKey = null;
  };

  const stopFrames = () => {
    if (moveFrame) {
      cancelAnimationFrame(moveFrame);
      moveFrame = 0;
    }
    if (scrollFrame) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    }
    lastScrollTime = 0;
  };

  const detachDragListeners = () => {
    touchMoveAbort?.abort();
    touchMoveAbort = null;
    dragScrollAbort?.abort();
    dragScrollAbort = null;
  };

  const clearCancelReleaseSuppression = () => {
    cancelReleaseAbort?.abort();
    cancelReleaseAbort = null;
  };

  const suppressClickUntilRelease = (cancelledPointerId: number) => {
    clearCancelReleaseSuppression();
    stopGhostClick?.();
    const ac = new AbortController();
    cancelReleaseAbort = ac;
    const stop = () => {
      if (cancelReleaseAbort === ac) cancelReleaseAbort = null;
      ac.abort();
    };
    window.addEventListener(
      "click",
      (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        stop();
      },
      { capture: true, signal: ac.signal },
    );
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== cancelledPointerId) return;
      stop();
      stopGhostClick?.();
      stopGhostClick = suppressGhostClick(window);
    };
    window.addEventListener("pointerup", onEnd, { capture: true, signal: ac.signal });
    window.addEventListener("pointercancel", onEnd, { capture: true, signal: ac.signal });
    window.addEventListener("pointerdown", stop, { capture: true, signal: ac.signal });
  };

  const releaseCapture = () => {
    if (pointerId < 0) return;
    try {
      if (typeof listEl.releasePointerCapture === "function") {
        listEl.releasePointerCapture(pointerId);
      }
    } catch {
      void 0;
    }
  };

  const emitSnapshot = () => {
    if (phase === "idle" || phase === "pending" || !activeItem) {
      options.onStateChange({ phase: "idle" });
      return;
    }
    options.onStateChange({
      phase,
      item: activeItem,
      target: activeTarget,
      rect: sourceSize,
      floatingPinRect,
    });
  };

  const paintGhost = () => {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate3d(${ghostX.toFixed(1)}px, ${ghostY.toFixed(1)}px, 0)`;
  };

  const finishToIdle = () => {
    clearLongPress();
    clearExpandTimer();
    stopFrames();
    detachDragListeners();
    settleSlot.stop();
    releaseCapture();
    setDraggingAttributes(false);
    phase = "idle";
    activeItem = null;
    pendingSourceEl = null;
    activeTarget = null;
    pointerId = -1;
    pointerType = "";
    floatingPinRect = null;
    floatingPinArmed = false;
    lastTargetHaptic = null;
    emitSnapshot();
  };

  const findSourceElement = (key: string): HTMLElement | null =>
    listEl.querySelector<HTMLElement>(`[data-drag-key="${escapeAttrValue(key)}"]`);

  const hitTest = (): {
    target: SidebarDropTarget | null;
    expandCandidate: SidebarExpandCandidate | null;
  } => {
    const item = activeItem;
    if (!item) return { target: null, expandCandidate: null };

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
      const same =
        item.kind === "thread"
          ? isSameThreadBucket(item.sourceBucket, candidateTarget)
          : isSameDraftBucket(item.sourceBucket, candidateTarget);
      return { target: same ? null : candidateTarget, expandCandidate };
    }

    if (item.kind === "thread") {
      const pinnedZones = listEl.querySelectorAll<HTMLElement>('[data-drop-zone="pinned"]');
      for (const el of pinnedZones) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || !pointInRect(pointerX, pointerY, rect)) continue;
        const expandCandidate: SidebarExpandCandidate | null =
          el.dataset.collapsed === "true" ? { kind: "section", section: "pinned" } : null;
        const same = isSameThreadBucket(item.sourceBucket, { kind: "pinned" });
        return { target: same ? null : { kind: "pinned" }, expandCandidate };
      }
    }

    const inboxZones = listEl.querySelectorAll<HTMLElement>('[data-drop-zone="inbox"]');
    for (const el of inboxZones) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || !pointInRect(pointerX, pointerY, rect)) continue;
      const expandCandidate: SidebarExpandCandidate | null =
        el.dataset.collapsed === "true" ? { kind: "section", section: "inbox" } : null;
      const same =
        item.kind === "thread"
          ? isSameThreadBucket(item.sourceBucket, { kind: "inbox" })
          : isSameDraftBucket(item.sourceBucket, { kind: "inbox" });
      return { target: same ? null : { kind: "inbox" }, expandCandidate };
    }

    const foldersHeader = listEl.querySelector<HTMLElement>('[data-expand-section="folders"]');
    if (foldersHeader && foldersHeader.dataset.collapsed === "true") {
      const rect = foldersHeader.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && pointInRect(pointerX, pointerY, rect)) {
        return { target: null, expandCandidate: { kind: "section", section: "folders" } };
      }
    }

    return { target: null, expandCandidate: null };
  };

  const syncExpandCandidate = (candidate: SidebarExpandCandidate | null) => {
    const nextKey = expandCandidateKey(candidate);
    if (nextKey === expandKey) return;
    clearExpandTimer();
    if (!candidate || !nextKey) return;
    expandKey = nextKey;
    expandTimer = setTimeout(() => {
      expandTimer = undefined;
      if (phase !== "dragging") return;
      if (candidate.kind === "folder") options.onExpandFolder?.(candidate.folderId);
      else options.onExpandSection?.(candidate.section);
      expandKey = null;
      queueMicrotask(() => {
        if (phase === "dragging") evaluateHover();
      });
    }, SPRING_LOAD_EXPAND_MS);
  };

  const evaluateHover = () => {
    if (phase !== "dragging") return;
    const { target, expandCandidate } = hitTest();
    syncExpandCandidate(expandCandidate);
    if (!sameDropTarget(activeTarget, target)) {
      activeTarget = target;
      if (pointerType === "touch") {
        const nextHaptic = targetHapticKey(target);
        if (nextHaptic && nextHaptic !== lastTargetHaptic) {
          haptic("select");
        }
        lastTargetHaptic = nextHaptic;
      }
      emitSnapshot();
    }
  };

  const stepAutoScroll = (now: number) => {
    scrollFrame = 0;
    if (phase !== "dragging") return;
    const scrollEl = options.getScrollEl?.();
    if (!scrollEl) return;
    const scrollRect = scrollEl.getBoundingClientRect();
    const speed = computeAutoScrollVelocity(
      pointerX,
      pointerY,
      scrollRect,
      scrollEl.scrollTop,
      scrollEl.scrollHeight,
      scrollEl.clientHeight,
    );
    if (speed === 0) {
      lastScrollTime = 0;
      return;
    }
    const dt =
      lastScrollTime > 0 ? Math.min(0.05, Math.max(0, (now - lastScrollTime) / 1000)) : 1 / 60;
    lastScrollTime = now;
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const nextTop = clamp(scrollEl.scrollTop + speed * dt, 0, maxScroll);
    if (nextTop === scrollEl.scrollTop) {
      lastScrollTime = 0;
      return;
    }
    autoScrolling = true;
    try {
      scrollEl.scrollTop = nextTop;
    } finally {
      autoScrolling = false;
    }
    evaluateHover();
    scrollFrame = requestAnimationFrame(stepAutoScroll);
  };

  const syncAutoScroll = () => {
    if (phase !== "dragging") return;
    const scrollEl = options.getScrollEl?.();
    if (!scrollEl) return;
    const speed = computeAutoScrollVelocity(
      pointerX,
      pointerY,
      scrollEl.getBoundingClientRect(),
      scrollEl.scrollTop,
      scrollEl.scrollHeight,
      scrollEl.clientHeight,
    );
    if (speed === 0) {
      if (scrollFrame) {
        cancelAnimationFrame(scrollFrame);
        scrollFrame = 0;
      }
      lastScrollTime = 0;
      return;
    }
    if (!scrollFrame) {
      lastScrollTime = 0;
      scrollFrame = requestAnimationFrame(stepAutoScroll);
    }
  };

  const flushMoveFrame = () => {
    if (moveFrame) {
      cancelAnimationFrame(moveFrame);
      moveFrame = 0;
    }
    if (phase !== "dragging") return;
    ghostX = pointerX - grabOffsetX;
    ghostY = pointerY - grabOffsetY;
    paintGhost();
    evaluateHover();
    syncAutoScroll();
  };

  const settleToElement = (sourceKey: string, velocityX: number, velocityY: number) => {
    const el = ghostEl;
    if (!el || prefersReducedMotion()) {
      finishToIdle();
      return;
    }
    phase = "settling";
    activeTarget = null;
    floatingPinRect = null;
    setDraggingAttributes(false);
    clearExpandTimer();
    stopFrames();
    detachDragListeners();
    releaseCapture();
    emitSnapshot();

    const destEl = findSourceElement(sourceKey);
    const rect = destEl?.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      finishToIdle();
      return;
    }

    const vx = clamp(velocityX, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    const vy = clamp(velocityY, -MAX_RELEASE_VELOCITY_PX_SEC, MAX_RELEASE_VELOCITY_PX_SEC);
    settleSlot.play({
      channels: [
        { from: ghostX, to: rect.left, velocity: vx, rest: REST_PX },
        { from: ghostY, to: rect.top, velocity: vy, rest: REST_PX },
      ],
      layers: [
        {
          el,
          pose: ([x, y]) => ({
            transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`,
          }),
        },
      ],
      preset: SPRING_UI,
      reducedMotion: prefersReducedMotion,
      onRest: finishToIdle,
    });
  };

  const commitDrag = (sourceEl: HTMLElement) => {
    if (phase !== "pending" || !activeItem) return;
    if (!options.canStart() || !sourceEl.isConnected) {
      finishToIdle();
      return;
    }
    clearLongPress();
    options.onDragStart?.();
    const rect = sourceEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      finishToIdle();
      return;
    }
    sourceSize = { width: Math.round(rect.width), height: Math.round(rect.height) };
    grabOffsetX = startX - rect.left;
    grabOffsetY = startY - rect.top;
    ghostX = pointerX - grabOffsetX;
    ghostY = pointerY - grabOffsetY;

    if (activeItem.kind === "thread" && !options.isPinnedSectionVisible()) {
      const hostRect = (options.getScrollEl?.() ?? listEl).getBoundingClientRect();
      floatingPinRect = computeFloatingPinRect(hostRect);
      const overlapsStart =
        startX >= floatingPinRect.left &&
        startX <= floatingPinRect.left + floatingPinRect.width &&
        startY >= floatingPinRect.top &&
        startY <= floatingPinRect.top + FLOATING_PIN_HEIGHT_PX;
      floatingPinArmed = !overlapsStart;
    } else {
      floatingPinRect = null;
      floatingPinArmed = false;
    }

    if (pointerType === "touch") {
      window.getSelection()?.removeAllRanges();
      haptic("select");
      touchMoveAbort = new AbortController();
      window.addEventListener(
        "touchmove",
        (ev) => {
          if (phase === "dragging") ev.preventDefault();
        },
        { passive: false, signal: touchMoveAbort.signal },
      );
    }

    const scrollEl = options.getScrollEl?.();
    if (scrollEl) {
      dragScrollAbort = new AbortController();
      scrollEl.addEventListener(
        "scroll",
        () => {
          if (phase === "dragging" && !autoScrolling) evaluateHover();
        },
        { passive: true, signal: dragScrollAbort.signal },
      );
    }

    phase = "dragging";
    activeTarget = null;
    lastTargetHaptic = null;
    setDraggingAttributes(true);
    try {
      if (typeof listEl.setPointerCapture === "function") {
        listEl.setPointerCapture(pointerId);
      }
    } catch {
      void 0;
    }
    tracker.reset();
    tracker.add(ghostX, ghostY, performance.now());
    emitSnapshot();
    paintGhost();
    evaluateHover();
    syncAutoScroll();
  };

  const resolveDraggable = (
    target: EventTarget | null,
  ): { item: SidebarDragItem; sourceEl: HTMLElement } | null => {
    if (!(target instanceof Element)) return null;
    if (target.closest(IGNORED_START_SELECTOR)) return null;
    const dragEl = target.closest<HTMLElement>("[data-drag-kind]");
    if (!dragEl || !listEl.contains(dragEl)) return null;
    const kind = dragEl.dataset.dragKind;
    if (kind === "thread") {
      const threadId = dragEl.dataset.dragId;
      if (!threadId || options.isCreatingThread(threadId)) return null;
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
    if (kind === "draft") {
      return {
        sourceEl: dragEl,
        item: {
          kind: "draft",
          sourceBucket: options.resolveDraftBucket(),
          sourceKey: "draft",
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
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary) {
      if (phase === "pending") finishToIdle();
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.altKey) return;
    if (phase === "settling") finishToIdle();
    if (phase !== "idle") return;
    if (!options.canStart()) return;
    const found = resolveDraggable(e.target);
    if (!found) return;

    phase = "pending";
    activeItem = found.item;
    pendingSourceEl = found.sourceEl;
    pointerId = e.pointerId;
    pointerType = e.pointerType;
    startX = pointerX = e.clientX;
    startY = pointerY = e.clientY;
    const sourceEl = found.sourceEl;

    if (e.pointerType === "touch") {
      pendingScrollAbort = new AbortController();
      const scrollEl = options.getScrollEl?.();
      const cancelOnScroll = () => {
        if (phase === "pending") finishToIdle();
      };
      if (scrollEl) {
        scrollEl.addEventListener("scroll", cancelOnScroll, {
          passive: true,
          signal: pendingScrollAbort.signal,
        });
      }
      longPressTimer = setTimeout(() => {
        longPressTimer = undefined;
        commitDrag(sourceEl);
      }, TOUCH_LONG_PRESS_MS);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (phase === "pending") {
      const dist = Math.hypot(pointerX - startX, pointerY - startY);
      if (pointerType === "touch") {
        if (dist > TOUCH_SLOP_PX) finishToIdle();
      } else if (dist >= MOUSE_DRAG_THRESHOLD_PX && pendingSourceEl) {
        commitDrag(pendingSourceEl);
      }
      return;
    }
    if (phase !== "dragging") return;
    tracker.add(pointerX - grabOffsetX, pointerY - grabOffsetY, performance.now());
    if (!moveFrame) {
      moveFrame = requestAnimationFrame(flushMoveFrame);
    }
  };

  const completeDrop = () => {
    flushMoveFrame();
    stopGhostClick?.();
    stopGhostClick = suppressGhostClick(window);
    const item = activeItem;
    const target = activeTarget;
    const vel = tracker.velocity(performance.now());
    if (!item) {
      finishToIdle();
      return;
    }
    if (!target) {
      settleToElement(item.sourceKey, vel.vx, vel.vy);
      return;
    }

    if (item.kind === "thread") {
      if (
        (target.kind === "pinned" || target.kind === "inbox" || target.kind === "folder") &&
        !isSameThreadBucket(item.sourceBucket, target)
      ) {
        options.onDropThread(item.threadId, target);
      }
    } else if (item.kind === "draft") {
      if (
        (target.kind === "inbox" || target.kind === "folder") &&
        !isSameDraftBucket(item.sourceBucket, target)
      ) {
        options.onDropDraft(target);
      }
    } else if (item.kind === "folder") {
      if (target.kind === "folder-slot") {
        options.onReorderFolder(item.folderId, target.targetIndex);
      }
    }

    settleToElement(item.sourceKey, vel.vx, vel.vy);
  };

  const cancel = (pointerStillDown: boolean) => {
    if (phase === "pending") {
      finishToIdle();
      return;
    }
    if (phase !== "dragging" || !activeItem) return;
    flushMoveFrame();
    if (pointerStillDown && pointerId >= 0) {
      suppressClickUntilRelease(pointerId);
    } else {
      stopGhostClick?.();
      stopGhostClick = suppressGhostClick(window);
    }
    settleToElement(activeItem.sourceKey, 0, 0);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    if (phase === "pending") {
      finishToIdle();
      return;
    }
    if (phase !== "dragging") return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    completeDrop();
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    cancel(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (phase !== "dragging" && phase !== "pending") return;
    if (phase === "dragging") {
      e.preventDefault();
      e.stopPropagation();
    }
    cancel(true);
  };

  const onLostPointerCapture = (e: PointerEvent) => {
    if (phase === "dragging" && e.target === listEl && e.pointerId === pointerId) {
      cancel(true);
    }
  };

  const onVisibilityChange = () => {
    if (document.hidden) cancel(true);
  };

  const onBlur = () => cancel(true);

  const { signal } = listeners;
  listEl.addEventListener("pointerdown", onPointerDown, { signal });
  listEl.addEventListener("lostpointercapture", onLostPointerCapture, { signal });
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerUp, { signal });
  window.addEventListener("pointercancel", onPointerCancel, { signal });
  window.addEventListener("blur", onBlur, { signal });
  window.addEventListener("keydown", onKeyDown, { capture: true, signal });
  document.addEventListener("visibilitychange", onVisibilityChange, { signal });

  return {
    dispose: () => {
      listeners.abort();
      clearCancelReleaseSuppression();
      stopGhostClick?.();
      stopGhostClick = undefined;
      finishToIdle();
    },
    cancelImmediate: finishToIdle,
    setGhostEl: (el) => {
      ghostEl = el;
      if (el && (phase === "dragging" || phase === "settling")) paintGhost();
    },
    setFloatingPinEl: (el) => {
      floatingPinEl = el;
    },
  };
}
