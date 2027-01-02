import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import { observeSize } from "../motion/observeSize";
import {
  attachScrollFade,
  type ScrollFadeHandle,
  type ScrollFadeMetrics,
} from "../motion/scrollFade";

const VIRTUAL_LINE_THRESHOLD = 2500;
const VIRTUAL_LINE_SLACK_COLS = 4;
export const LINE_HEIGHT_PX = 20;
export const DIFF_META_HEIGHT_PX = 26;
export const VIRTUAL_OVERSCAN_LINES = 40;

interface VirtualWindow {
  start: number;
  end: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

export function shouldVirtualizeLines(totalCount: number): boolean {
  return totalCount > VIRTUAL_LINE_THRESHOLD;
}

export function buildRowOffsets(heights: readonly number[]): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  let total = 0;
  for (const [i, height] of heights.entries()) {
    total += height;
    offsets[i + 1] = total;
  }
  return offsets;
}

function findRowAtOffset(offsets: ArrayLike<number>, target: number): number {
  const totalCount = offsets.length - 1;
  if (target <= 0) return 0;
  if (target >= (offsets[totalCount] ?? 0)) return totalCount;
  let low = 0;
  let high = totalCount - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((offsets[mid + 1] ?? 0) <= target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function normalizeOverscan(rawOverscan: number | undefined, maxCount: number): number {
  const value = rawOverscan ?? VIRTUAL_OVERSCAN_LINES;
  return Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : value === Infinity
      ? maxCount + 1
      : VIRTUAL_OVERSCAN_LINES;
}

function retainPreviousWindow(
  prev: VirtualWindow | null | undefined,
  totalHeightPx: number,
  totalCount: number,
  firstVisible: number,
  lastVisibleExclusive: number,
  overscan: number,
): VirtualWindow | null {
  if (
    prev?.totalHeightPx === totalHeightPx &&
    prev.start >= 0 &&
    prev.end <= totalCount &&
    prev.start <= prev.end
  ) {
    const retainMargin = Math.min(overscan, Math.floor(overscan / 4));
    const needTop = Math.max(0, firstVisible - retainMargin);
    const needBottom = Math.min(totalCount, lastVisibleExclusive + retainMargin);
    if (prev.start <= needTop && prev.end >= needBottom) return prev;
  }
  return null;
}

export function computeVirtualWindow(input: {
  offsets: ArrayLike<number>;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
  previous?: VirtualWindow | null;
}): VirtualWindow {
  const { offsets } = input;
  const totalCount = offsets.length - 1;
  const overscan = normalizeOverscan(input.overscan, totalCount);
  if (totalCount <= 0) {
    return { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }
  const totalHeightPx = offsets[totalCount] ?? 0;
  const rawScrollTop = Number.isNaN(input.scrollTop) ? 0 : input.scrollTop;
  const safeViewport = Number.isNaN(input.viewportHeight) ? 0 : Math.max(0, input.viewportHeight);
  const clampedScroll = Math.max(0, Math.min(rawScrollTop, totalHeightPx - safeViewport));
  const firstVisible = findRowAtOffset(offsets, clampedScroll);
  const bottomEdge = clampedScroll + safeViewport;
  let lastVisibleExclusive: number;
  if (firstVisible >= totalCount) {
    lastVisibleExclusive = totalCount;
  } else if (bottomEdge <= clampedScroll) {
    lastVisibleExclusive = firstVisible + 1;
  } else {
    let low = firstVisible + 1;
    let high = totalCount;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((offsets[mid] ?? 0) < bottomEdge) low = mid + 1;
      else high = mid;
    }
    lastVisibleExclusive = low;
  }
  const retained = retainPreviousWindow(
    input.previous,
    totalHeightPx,
    totalCount,
    firstVisible,
    lastVisibleExclusive,
    overscan,
  );
  if (retained) return retained;
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(totalCount, lastVisibleExclusive + overscan);
  return {
    start,
    end,
    topSpacerPx: offsets[start] ?? 0,
    bottomSpacerPx: totalHeightPx - (offsets[end] ?? 0),
    totalHeightPx,
  };
}

export function computeUniformVirtualWindow(input: {
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight?: number;
  overscan?: number;
  previous?: VirtualWindow | null;
}): VirtualWindow {
  const totalCount = Math.max(0, Math.floor(input.totalCount));
  const rowHeight = input.rowHeight ?? LINE_HEIGHT_PX;
  if (totalCount <= 0 || !(rowHeight > 0)) {
    return { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }
  const overscan = normalizeOverscan(input.overscan, totalCount);
  const totalHeightPx = totalCount * rowHeight;
  const rawScrollTop = Number.isNaN(input.scrollTop) ? 0 : input.scrollTop;
  const safeViewport = Number.isNaN(input.viewportHeight) ? 0 : Math.max(0, input.viewportHeight);
  const clampedScroll = Math.max(0, Math.min(rawScrollTop, totalHeightPx - safeViewport));
  let firstVisible: number;
  if (clampedScroll <= 0) {
    firstVisible = 0;
  } else if (clampedScroll >= totalHeightPx) {
    firstVisible = totalCount;
  } else {
    firstVisible = Math.min(totalCount - 1, Math.floor(clampedScroll / rowHeight));
    while (firstVisible < totalCount - 1 && (firstVisible + 1) * rowHeight <= clampedScroll) {
      firstVisible++;
    }
    while (firstVisible > 0 && firstVisible * rowHeight > clampedScroll) {
      firstVisible--;
    }
  }
  const bottomEdge = clampedScroll + safeViewport;
  let lastVisibleExclusive: number;
  if (firstVisible >= totalCount) {
    lastVisibleExclusive = totalCount;
  } else if (bottomEdge <= clampedScroll) {
    lastVisibleExclusive = firstVisible + 1;
  } else {
    lastVisibleExclusive = Math.max(
      firstVisible + 1,
      Math.min(totalCount, Math.ceil(bottomEdge / rowHeight)),
    );
    while (lastVisibleExclusive < totalCount && lastVisibleExclusive * rowHeight < bottomEdge) {
      lastVisibleExclusive++;
    }
    while (
      lastVisibleExclusive > firstVisible + 1 &&
      (lastVisibleExclusive - 1) * rowHeight >= bottomEdge
    ) {
      lastVisibleExclusive--;
    }
  }
  const retained = retainPreviousWindow(
    input.previous,
    totalHeightPx,
    totalCount,
    firstVisible,
    lastVisibleExclusive,
    overscan,
  );
  if (retained) return retained;
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(totalCount, lastVisibleExclusive + overscan);
  return {
    start,
    end,
    topSpacerPx: start * rowHeight,
    bottomSpacerPx: totalHeightPx - end * rowHeight,
    totalHeightPx,
  };
}

export function computeLineRangeScrollTop(input: {
  startLine: number;
  endLine: number;
  viewportHeight: number;
  rowHeight?: number;
  paddingTop?: number;
}): number {
  const rowHeight = input.rowHeight ?? LINE_HEIGHT_PX;
  const paddingTop = input.paddingTop ?? 0;
  const firstIndex = Math.max(0, input.startLine - 1);
  const lastIndex = Math.max(firstIndex, input.endLine - 1);
  const top = paddingTop + firstIndex * rowHeight;
  const span = (lastIndex - firstIndex + 1) * rowHeight;
  const room = Number.isNaN(input.viewportHeight) ? 0 : Math.max(0, input.viewportHeight);
  return Math.max(0, span < room * 0.6 ? top - (room - span) / 3 : top - rowHeight * 2);
}

const WIDE_OR_TAB_RE = /[\t\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/;

function lineColumnsRange(
  text: string,
  start: number,
  end: number,
  tabSize: number,
  startCol: number,
): number {
  const width = tabSize > 0 ? tabSize : 4;
  let col = startCol;
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code === 9) col += width - (col % width);
    else if (
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xff60)
    ) {
      col += 2;
    } else {
      col += 1;
    }
  }
  return col;
}

export function lineColumns(text: string, tabSize = 4, startCol = 0): number {
  if (!WIDE_OR_TAB_RE.test(text)) return startCol + text.length;
  return lineColumnsRange(text, 0, text.length, tabSize, startCol);
}

export function countTextLines(text: string): number {
  let count = 1;
  let pos = 0;
  let nl = text.indexOf("\n", pos);
  while (nl !== -1) {
    count++;
    pos = nl + 1;
    nl = text.indexOf("\n", pos);
  }
  if (count > 1 && pos === text.length) count--;
  return count;
}

export function maxTextColumns(
  text: string,
  startIndex: number,
  endIndex: number,
  tabSize = 4,
): number {
  if (endIndex <= startIndex) return 0;
  const hasWideOrTab = WIDE_OR_TAB_RE.test(text);
  const len = text.length;
  let max = 0;
  let line = 0;
  let pos = 0;
  while (line < endIndex) {
    const nl = text.indexOf("\n", pos);
    const lineEnd = nl === -1 ? len : nl;
    if (line >= startIndex) {
      const cols = hasWideOrTab ? lineColumnsRange(text, pos, lineEnd, tabSize, 0) : lineEnd - pos;
      if (cols > max) max = cols;
    }
    if (nl === -1) break;
    pos = nl + 1;
    if (pos === len) break;
    line++;
  }
  return max;
}

function sameVirtualWindow(a: VirtualWindow | null, b: VirtualWindow | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.start === b.start &&
      a.end === b.end &&
      a.topSpacerPx === b.topSpacerPx &&
      a.bottomSpacerPx === b.bottomSpacerPx &&
      a.totalHeightPx === b.totalHeightPx)
  );
}

function readElementVerticalPadding(el: Element | null): number | null {
  if (!el || typeof getComputedStyle !== "function") return null;
  const style = getComputedStyle(el);
  if (!style.paddingTop && !style.paddingBottom) return null;
  return (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
}

type VirtualLayout =
  | { readonly kind: "uniform"; readonly count: number; readonly totalHeightPx: number }
  | { readonly kind: "variable"; readonly offsets: Float64Array; readonly totalHeightPx: number };

type CapturedSelectionEndpoint =
  | { readonly kind: "row"; readonly rowIndex: number; readonly charOffset: number }
  | { readonly kind: "external"; readonly node: Node; readonly offset: number };

interface CapturedVirtualSelection<T> {
  readonly key: unknown;
  readonly items: readonly T[];
  readonly anchor: CapturedSelectionEndpoint;
  readonly focus: CapturedSelectionEndpoint;
}

function captureRowCharOffset(rowEl: Element, targetNode: Node, targetOffset: number): number {
  let chars = 0;
  const walk = (node: Node): boolean => {
    if (node.nodeType === 3) {
      const len = (node.nodeValue ?? "").length;
      if (node === targetNode) {
        chars += Math.max(0, Math.min(targetOffset, len));
        return true;
      }
      chars += len;
      return false;
    }
    if (!(node instanceof Element)) return false;
    if (node !== rowEl && node.getAttribute("aria-hidden") === "true") {
      return node === targetNode || node.contains(targetNode);
    }
    const children = node.childNodes;
    if (node === targetNode) {
      const limit = Math.max(0, Math.min(targetOffset, children.length));
      for (let i = 0; i < limit; i++) {
        const child = children[i];
        if (child && walk(child)) return true;
      }
      return true;
    }
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child && walk(child)) return true;
    }
    return false;
  };
  walk(rowEl);
  return chars;
}

function resolveRowCharOffset(rowEl: Element, targetChars: number): { node: Node; offset: number } {
  const state: {
    remaining: number;
    lastText: Node | null;
    lastTextLen: number;
    fallbackContainer: Element;
  } = {
    remaining: Math.max(0, targetChars),
    lastText: null,
    lastTextLen: 0,
    fallbackContainer: rowEl,
  };

  const walk = (node: Node): { node: Node; offset: number } | null => {
    if (node.nodeType === 3) {
      const len = (node.nodeValue ?? "").length;
      if (state.remaining <= len) return { node, offset: state.remaining };
      state.remaining -= len;
      state.lastText = node;
      state.lastTextLen = len;
      return null;
    }
    if (!(node instanceof Element)) return null;
    if (node !== rowEl && node.getAttribute("aria-hidden") === "true") return null;
    if (node !== rowEl && state.fallbackContainer === rowEl) state.fallbackContainer = node;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const hit = walk(child);
      if (hit) return hit;
    }
    return null;
  };

  const exact = walk(rowEl);
  if (exact) return exact;
  if (state.lastText) return { node: state.lastText, offset: state.lastTextLen };
  return { node: state.fallbackContainer, offset: state.fallbackContainer.childNodes.length };
}

function captureSelectionEndpoint(
  rowsEl: HTMLDivElement,
  winStart: number,
  node: Node,
  offset: number,
): CapturedSelectionEndpoint | null {
  if (node === rowsEl) {
    const count = rowsEl.children.length;
    if (count === 0) return null;
    if (offset >= count) {
      const last = rowsEl.children[count - 1];
      if (!last) return null;
      return {
        kind: "row",
        rowIndex: winStart + count - 1,
        charOffset: captureRowCharOffset(last, last, last.childNodes.length),
      };
    }
    return { kind: "row", rowIndex: winStart + Math.max(0, offset), charOffset: 0 };
  }
  if (!rowsEl.contains(node)) return { kind: "external", node, offset };
  let current: Node | null = node;
  while (current && current.parentNode !== rowsEl) current = current.parentNode;
  if (!(current instanceof Element)) return null;
  let slotIndex = 0;
  for (let prev = current.previousElementSibling; prev; prev = prev.previousElementSibling) {
    slotIndex++;
  }
  return {
    kind: "row",
    rowIndex: winStart + slotIndex,
    charOffset: captureRowCharOffset(current, node, offset),
  };
}

function captureVirtualSelection<T>(
  rowsEl: HTMLDivElement | undefined,
  win: VirtualWindow | null,
  items: readonly T[] | null,
  key: unknown,
): CapturedVirtualSelection<T> | null {
  if (!rowsEl || !rowsEl.isConnected || !win || !items) return null;
  const selection = rowsEl.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) return null;
  if (!rowsEl.contains(anchorNode) && !rowsEl.contains(focusNode)) return null;
  const anchor = captureSelectionEndpoint(rowsEl, win.start, anchorNode, anchorOffset);
  const focus = captureSelectionEndpoint(rowsEl, win.start, focusNode, focusOffset);
  if (!anchor || !focus) return null;
  return { key, items, anchor, focus };
}

function remapSelectionRows<T>(
  saved: CapturedVirtualSelection<T>,
  nextItems: readonly T[],
  win: VirtualWindow,
  matchItemKey: ((item: T) => unknown) | undefined,
): { anchorRow: number; focusRow: number } | null {
  const anchorRow = saved.anchor.kind === "row" ? saved.anchor.rowIndex : null;
  const focusRow = saved.focus.kind === "row" ? saved.focus.rowIndex : null;
  if (anchorRow === null && focusRow === null) return null;

  if (saved.items === nextItems || !matchItemKey) {
    if (anchorRow !== null && (anchorRow < win.start || anchorRow >= win.end)) return null;
    if (focusRow !== null && (focusRow < win.start || focusRow >= win.end)) return null;
    return { anchorRow: anchorRow ?? -1, focusRow: focusRow ?? -1 };
  }

  const minRow =
    anchorRow !== null && focusRow !== null
      ? Math.min(anchorRow, focusRow)
      : (anchorRow ?? focusRow ?? 0);
  const maxRow =
    anchorRow !== null && focusRow !== null
      ? Math.max(anchorRow, focusRow)
      : (anchorRow ?? focusRow ?? 0);
  const spanLen = maxRow - minRow + 1;
  if (minRow < 0 || maxRow >= saved.items.length || spanLen > win.end - win.start) return null;

  const spanMatchesAt = (candidateStart: number): boolean => {
    if (candidateStart < win.start || candidateStart + spanLen > win.end) return false;
    for (let k = 0; k < spanLen; k++) {
      const prevItem = saved.items[minRow + k];
      const nextItem = nextItems[candidateStart + k];
      if (prevItem === undefined || nextItem === undefined) return false;
      if (matchItemKey(prevItem) !== matchItemKey(nextItem)) return false;
    }
    return true;
  };

  let nextMinRow = -1;
  if (spanMatchesAt(minRow)) {
    nextMinRow = minRow;
  } else {
    const firstPrev = saved.items[minRow];
    if (firstPrev === undefined) return null;
    const firstKey = matchItemKey(firstPrev);
    const maxStart = win.end - spanLen;
    for (let candidate = win.start; candidate <= maxStart; candidate++) {
      const item = nextItems[candidate];
      if (item !== undefined && matchItemKey(item) === firstKey && spanMatchesAt(candidate)) {
        nextMinRow = candidate;
        break;
      }
    }
  }
  if (nextMinRow === -1) return null;
  const delta = nextMinRow - minRow;
  return {
    anchorRow: anchorRow !== null ? anchorRow + delta : -1,
    focusRow: focusRow !== null ? focusRow + delta : -1,
  };
}

function resolveSelectionEndpoint(
  rowsEl: HTMLDivElement,
  win: VirtualWindow,
  endpoint: CapturedSelectionEndpoint,
  rowIndex: number,
): { node: Node; offset: number } | null {
  if (endpoint.kind === "external") {
    return endpoint.node.isConnected ? { node: endpoint.node, offset: endpoint.offset } : null;
  }
  const slotIndex = rowIndex - win.start;
  if (slotIndex < 0 || slotIndex >= rowsEl.children.length) return null;
  const rowEl = rowsEl.children[slotIndex];
  return rowEl ? resolveRowCharOffset(rowEl, endpoint.charOffset) : null;
}

function applySelectionEndpoints(
  doc: Document,
  selection: Selection,
  anchor: { node: Node; offset: number },
  focus: { node: Node; offset: number },
): void {
  if (typeof selection.setBaseAndExtent === "function") {
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    return;
  }
  let start = anchor;
  let end = focus;
  if (anchor.node === focus.node) {
    if (anchor.offset > focus.offset) {
      start = focus;
      end = anchor;
    }
  } else if (
    (anchor.node.compareDocumentPosition(focus.node) & Node.DOCUMENT_POSITION_PRECEDING) !==
    0
  ) {
    start = focus;
    end = anchor;
  }
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  selection.removeAllRanges();
  selection.addRange(range);
}

function restoreVirtualSelection<T>(
  rowsEl: HTMLDivElement | undefined,
  win: VirtualWindow | null,
  nextItems: readonly T[],
  currentKey: unknown,
  saved: CapturedVirtualSelection<T>,
  matchItemKey: ((item: T) => unknown) | undefined,
): void {
  const doc = rowsEl?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const selection = doc?.getSelection();
  if (!doc || !selection) return;
  if (rowsEl && rowsEl.isConnected && win && saved.key === currentKey) {
    const mapped = remapSelectionRows(saved, nextItems, win, matchItemKey);
    if (mapped) {
      const anchor = resolveSelectionEndpoint(rowsEl, win, saved.anchor, mapped.anchorRow);
      const focus = resolveSelectionEndpoint(rowsEl, win, saved.focus, mapped.focusRow);
      if (anchor && focus) {
        applySelectionEndpoints(doc, selection, anchor, focus);
        return;
      }
    }
  }
  if (
    selection.rangeCount > 0 &&
    rowsEl &&
    ((selection.anchorNode !== null && rowsEl.contains(selection.anchorNode)) ||
      (selection.focusNode !== null && rowsEl.contains(selection.focusNode)))
  ) {
    selection.removeAllRanges();
  }
}

export function createVirtualLineScroller<T>(options: {
  items: Accessor<readonly T[]>;
  resetKey?: Accessor<unknown>;
  enabled?: Accessor<boolean>;
  rowHeight?: (item: T) => number;
  paddingTop: number;
  paddingBottom?: number;
  lineCols?: (item: T) => number;
  maxCols?: Accessor<number>;
  selectionKey?: Accessor<unknown>;
  selectionItemKey?: (item: T) => unknown;
}) {
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const fallbackPadding = options.paddingTop + (options.paddingBottom ?? 0);
  let verticalPadding = fallbackPadding;
  let scrollerEl: HTMLDivElement | undefined;
  let rowsEl: HTMLDivElement | undefined;
  let fadeHandle: ScrollFadeHandle | null = null;
  let committedWindow: VirtualWindow | null = null;
  let committedItems: readonly T[] | null = null;
  let committedSelectionKey: unknown = undefined;
  let pendingSelection: CapturedVirtualSelection<T> | null = null;

  const syncVerticalPadding = (el: HTMLDivElement) => {
    const outer = readElementVerticalPadding(el);
    const inner = readElementVerticalPadding(el.firstElementChild);
    verticalPadding =
      outer !== null || inner !== null ? (outer ?? 0) + (inner ?? 0) : fallbackPadding;
  };

  const layout = createMemo<VirtualLayout | null>(
    () => {
      if (options.enabled && !options.enabled()) return null;
      const list = options.items();
      if (!shouldVirtualizeLines(list.length)) return null;
      const measure = options.rowHeight;
      if (!measure) {
        return {
          kind: "uniform",
          count: list.length,
          totalHeightPx: list.length * LINE_HEIGHT_PX,
        };
      }
      const offsets = new Float64Array(list.length + 1);
      let total = 0;
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        total += item !== undefined ? measure(item) : LINE_HEIGHT_PX;
        offsets[i + 1] = total;
      }
      return { kind: "variable", offsets, totalHeightPx: total };
    },
    {
      equals: (a, b) =>
        a === b || (a?.kind === "uniform" && b?.kind === "uniform" && a.count === b.count),
    },
  );
  const virtualized = createMemo(() => layout() !== null);
  const windowState = createMemo<{
    layout: VirtualLayout;
    viewportHeight: number;
    win: VirtualWindow;
  } | null>(
    (prev = null) => {
      const current = layout();
      if (!current) return null;
      const vh = viewportHeight();
      const scroll = Math.max(0, scrollTop() - options.paddingTop);
      const previous = prev?.layout === current && prev.viewportHeight === vh ? prev.win : null;
      const win =
        current.kind === "uniform"
          ? computeUniformVirtualWindow({
              totalCount: current.count,
              scrollTop: scroll,
              viewportHeight: vh,
              previous,
            })
          : computeVirtualWindow({
              offsets: current.offsets,
              scrollTop: scroll,
              viewportHeight: vh,
              previous,
            });
      return { layout: current, viewportHeight: vh, win };
    },
    {
      equals: (a, b) =>
        a?.layout === b?.layout &&
        a?.viewportHeight === b?.viewportHeight &&
        sameVirtualWindow(a?.win ?? null, b?.win ?? null),
    },
  );
  const window = createMemo(() => windowState()?.win ?? null, { equals: sameVirtualWindow });
  const selectionKey = createMemo(() =>
    options.selectionKey ? options.selectionKey() : options.items(),
  );
  const visibleItems = createMemo(() => {
    const win = window();
    const list = options.items();
    const nextKey = untrack(selectionKey);
    if (
      pendingSelection === null &&
      committedWindow !== null &&
      (committedWindow !== win || committedItems !== list || committedSelectionKey !== nextKey)
    ) {
      pendingSelection = captureVirtualSelection(
        rowsEl,
        committedWindow,
        committedItems,
        committedSelectionKey,
      );
    }
    return win ? list.slice(win.start, win.end) : list;
  });
  const maxCols = createMemo(() => {
    if (!virtualized()) return 0;
    if (options.maxCols) {
      const max = options.maxCols();
      return max > 0 ? max + VIRTUAL_LINE_SLACK_COLS : 0;
    }
    if (!options.lineCols) return 0;
    let max = 0;
    for (const item of options.items()) {
      const cols = options.lineCols(item);
      if (cols > max) max = cols;
    }
    return max > 0 ? max + VIRTUAL_LINE_SLACK_COLS : 0;
  });

  const readMetrics = (): ScrollFadeMetrics | null =>
    untrack(() => {
      const current = layout();
      const clientSize = viewportHeight();
      if (!current || clientSize <= 0) return null;
      return {
        scrollPos: scrollTop(),
        scrollSize: current.totalHeightPx + verticalPadding,
        clientSize,
      };
    });

  let disposed = false;
  const ensureFade = (): ScrollFadeHandle | null => {
    if (fadeHandle || disposed || !scrollerEl) return fadeHandle;
    fadeHandle = attachScrollFade(scrollerEl, { observeMutations: false, readMetrics });
    return fadeHandle;
  };

  onSettled(() => {
    ensureFade();
  });
  onCleanup(() => {
    disposed = true;
    fadeHandle?.stop();
    fadeHandle = null;
  });

  createEffect(
    () => [window(), options.items(), selectionKey()] as const,
    ([win, list, key]) => {
      const saved = pendingSelection;
      pendingSelection = null;
      committedWindow = win;
      committedItems = list;
      committedSelectionKey = key;
      if (saved) {
        restoreVirtualSelection(rowsEl, win, list, key, saved, options.selectionItemKey);
      }
    },
  );

  createEffect(
    () => [layout(), virtualized() ? null : options.items()] as const,
    () => ensureFade()?.update(),
    { defer: true },
  );

  createEffect(virtualized, (active) => {
    if (!active || !scrollerEl) return undefined;
    const el = scrollerEl;
    syncVerticalPadding(el);
    setViewportHeight(el.clientHeight);
    setScrollTop(el.scrollTop);
    ensureFade()?.update();
    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    const stopResize = observeSize(
      [el],
      () => {
        syncVerticalPadding(el);

        setViewportHeight(el.clientHeight);
        setScrollTop(el.scrollTop);

        onSettled(() => ensureFade()?.refresh());
      },
      { immediate: false },
    );
    return () => {
      el.removeEventListener("scroll", onScroll);
      stopResize();
      verticalPadding = fallbackPadding;
    };
  });

  const resetScroll = () => {
    if (scrollerEl) {
      scrollerEl.scrollTop = 0;
      scrollerEl.scrollLeft = 0;
    }
    setScrollTop(0);
    fadeHandle?.update();
  };
  if (options.resetKey) createEffect(createMemo(options.resetKey), resetScroll, { defer: true });
  return {
    ref: (el: HTMLDivElement) => {
      scrollerEl = el;
    },
    rowsRef: (el: HTMLDivElement) => {
      rowsEl = el;
    },
    element: () => scrollerEl,
    virtualized,
    window,
    visibleItems,
    maxCols,
    viewportHeight,
    setViewportHeight: (height: number) => {
      setViewportHeight(height);
      fadeHandle?.update();
    },
    resetScroll,
    scrollTo: (top: number) => {
      let next = top;
      if (scrollerEl) {
        scrollerEl.scrollTop = top;
        next = scrollerEl.scrollTop;
      }
      setScrollTop(next);
      fadeHandle?.update();
    },
  };
}
