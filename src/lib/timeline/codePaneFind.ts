import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import { t } from "../i18n/runtime";
import { isImeKeyEvent, isModKey } from "../interaction/inputGuards";
import {
  attachOverlay,
  canTakeFocus,
  dismissTransientPopovers,
  popoverOpener,
  topModalPanel,
  type OverlayCloseReason,
} from "../interaction/overlay";

export const PANE_MATCH_HIGHLIGHT = "ren-pane-search";
export const PANE_ACTIVE_HIGHLIGHT = "ren-pane-search-active";
const PRINTABLE_ASCII = /^[\x20-\x7e]$/;
const VIEWPORT_ROW_BUFFER = 2;
const LONG_ROW_MATCH_THRESHOLD = 64;
const HORIZONTAL_VIEWPORT_OVERSCAN_PX = 80;
const VERTICAL_VIEWPORT_OVERSCAN_PX = 40;
const REVEAL_GAP_PX = 16;
const DEFAULT_BAR_CLEARANCE_PX = 64;
const DEFAULT_BAR_FOOTPRINT_PX = 56;
const HORIZONTAL_MARGIN_PX = 24;

export interface PreparedPaneLines {
  readonly raw: readonly (string | null)[];
  readonly lower: readonly (string | null)[];
}

export interface CodePaneMatches {
  readonly count: number;
  readonly rows: Int32Array;
  readonly starts: Int32Array;
  readonly ends: Int32Array;
}

interface ActiveSelection {
  readonly matches: CodePaneMatches;
  readonly index: number;
}

interface RevealRequest {
  readonly id: number;
  readonly matches: CodePaneMatches;
  readonly index: number;
}

const EMPTY_INT32 = new Int32Array(0);
const EMPTY_PANE_MATCHES: CodePaneMatches = {
  count: 0,
  rows: EMPTY_INT32,
  starts: EMPTY_INT32,
  ends: EMPTY_INT32,
};

export function splitCodeLines(text: string, start: number, end: number): string[] {
  const lines = text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(start, end);
}

export function preparePaneLines(lines: readonly (string | null)[]): PreparedPaneLines {
  return {
    raw: lines,
    lower: lines.map((line) => (line === null ? null : line.toLowerCase())),
  };
}

function buildLowerToRawMap(raw: string): Int32Array {
  const map: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const folded = raw.slice(i, i + 1).toLowerCase();
    for (let k = 0; k < folded.length; k++) map.push(i);
  }
  map.push(raw.length);
  return Int32Array.from(map);
}

export function findPaneMatches(prepared: PreparedPaneLines, query: string): CodePaneMatches {
  if (query.length === 0 || prepared.raw.length === 0) return EMPTY_PANE_MATCHES;
  const needle = query.toLowerCase();
  const needleLen = needle.length;
  if (needleLen === 0) return EMPTY_PANE_MATCHES;

  let capacity = 64;
  let count = 0;
  let rows = new Int32Array(capacity);
  let starts = new Int32Array(capacity);
  let ends = new Int32Array(capacity);

  const push = (row: number, start: number, end: number) => {
    if (count === capacity) {
      capacity *= 2;
      const nextRows = new Int32Array(capacity);
      const nextStarts = new Int32Array(capacity);
      const nextEnds = new Int32Array(capacity);
      nextRows.set(rows);
      nextStarts.set(starts);
      nextEnds.set(ends);
      rows = nextRows;
      starts = nextStarts;
      ends = nextEnds;
    }
    rows[count] = row;
    starts[count] = start;
    ends[count] = end;
    count++;
  };

  for (let row = 0; row < prepared.lower.length; row++) {
    const lower = prepared.lower[row];
    const raw = prepared.raw[row];
    if (lower === null || lower === undefined || raw === null || raw === undefined) continue;
    let pos = lower.indexOf(needle, 0);
    if (pos === -1) continue;
    if (lower.length === raw.length) {
      while (pos !== -1) {
        push(row, pos, pos + needleLen);
        pos = lower.indexOf(needle, pos + needleLen);
      }
    } else {
      const map = buildLowerToRawMap(raw);
      while (pos !== -1) {
        const rawStart = map[pos] ?? 0;
        const rawEnd = map[pos + needleLen] ?? raw.length;
        if (rawEnd > rawStart) push(row, rawStart, rawEnd);
        pos = lower.indexOf(needle, pos + needleLen);
      }
    }
  }

  if (count === 0) return EMPTY_PANE_MATCHES;
  return {
    count,
    rows: rows.subarray(0, count),
    starts: starts.subarray(0, count),
    ends: ends.subarray(0, count),
  };
}

export function lowerBoundMatchRow(matches: CodePaneMatches, targetRow: number): number {
  let low = 0;
  let high = matches.count;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((matches.rows[mid] ?? 0) < targetRow) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function findNearestMatchIndex(
  matches: CodePaneMatches,
  anchorRow: number,
  anchorStart?: number,
): number {
  if (matches.count === 0) return -1;
  let idx = lowerBoundMatchRow(matches, anchorRow);
  if (anchorStart !== undefined) {
    while (
      idx < matches.count &&
      matches.rows[idx] === anchorRow &&
      (matches.starts[idx] ?? 0) < anchorStart
    ) {
      idx++;
    }
  }
  return idx < matches.count ? idx : 0;
}

interface RowTextIndex {
  readonly doc: Document;
  readonly nodes: readonly Node[];
  readonly ends: readonly number[];
}

function buildRowTextIndex(firstChild: ChildNode): RowTextIndex | null {
  const doc = firstChild.ownerDocument;
  if (!doc) return null;
  const nodes: Node[] = [];
  const ends: number[] = [];
  let offset = 0;
  const walk = (node: ChildNode | null) => {
    for (let current = node; current; current = current.nextSibling) {
      if (current.nodeType === 3) {
        const len = (current.nodeValue ?? "").length;
        offset += len;
        nodes.push(current);
        ends.push(offset);
      } else if (current.firstChild) {
        walk(current.firstChild);
      }
    }
  };
  walk(firstChild);
  return nodes.length > 0 ? { doc, nodes, ends } : null;
}

function resolveIndexedPoint(
  index: RowTextIndex,
  charOffset: number,
  isEnd: boolean,
): { node: Node; offset: number } | null {
  const count = index.nodes.length;
  if (count === 0) return null;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const end = index.ends[mid] ?? 0;
    if (isEnd ? end < charOffset : end <= charOffset) low = mid + 1;
    else high = mid;
  }
  const node = index.nodes[low];
  if (!node) return null;
  const nodeStart = low === 0 ? 0 : (index.ends[low - 1] ?? 0);
  const nodeLen = (index.ends[low] ?? nodeStart) - nodeStart;
  return { node, offset: Math.max(0, Math.min(charOffset - nodeStart, nodeLen)) };
}

function setRangeForMatch(
  range: Range,
  index: RowTextIndex,
  matches: CodePaneMatches,
  matchIdx: number,
): boolean {
  const mStart = matches.starts[matchIdx] ?? 0;
  const mEnd = matches.ends[matchIdx] ?? 0;
  if (mEnd <= mStart) return false;
  const start = resolveIndexedPoint(index, mStart, false);
  const end = resolveIndexedPoint(index, mEnd, true);
  if (!start || !end) return false;
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return true;
}

function createRangeForMatch(
  index: RowTextIndex,
  matches: CodePaneMatches,
  matchIdx: number,
): Range | null {
  const range = index.doc.createRange();
  return setRangeForMatch(range, index, matches, matchIdx) ? range : null;
}

function measureUnwrappedContentBounds(
  firstChild: ChildNode,
): { left: number; width: number } | null {
  const parent = firstChild.parentElement;
  if (!parent) return null;
  const doc = firstChild.ownerDocument;
  const lastChild = parent.lastChild;
  if (!doc || !lastChild) return null;
  const range = doc.createRange();
  if (typeof range.getBoundingClientRect !== "function") return null;
  range.setStartBefore(firstChild);
  range.setEndAfter(lastChild);
  const rect = range.getBoundingClientRect();
  return rect.width > 0 ? { left: rect.left, width: rect.width } : null;
}

function narrowHorizontalByBounds(
  firstChild: ChildNode,
  totalChars: number,
  matches: CodePaneMatches,
  matchFrom: number,
  matchTo: number,
  scrollerRect: DOMRect,
): { from: number; to: number } {
  const bounds = measureUnwrappedContentBounds(firstChild);
  if (!bounds || totalChars <= 0 || scrollerRect.width <= 0) {
    return { from: matchFrom, to: matchTo };
  }
  const charWidth = bounds.width / totalChars;
  if (charWidth <= 0) return { from: matchFrom, to: matchTo };
  const overscan = Math.max(HORIZONTAL_VIEWPORT_OVERSCAN_PX, scrollerRect.width * 0.25);
  const viewLeft = scrollerRect.left - overscan;
  const viewRight = scrollerRect.right + overscan;
  const minEndOffset = Math.max(0, Math.floor((viewLeft - bounds.left) / charWidth));
  const maxStartOffset = Math.min(totalChars, Math.ceil((viewRight - bounds.left) / charWidth));

  let low = matchFrom;
  let high = matchTo;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((matches.ends[mid] ?? 0) <= minEndOffset) low = mid + 1;
    else high = mid;
  }
  const visFrom = low;
  low = visFrom;
  high = matchTo;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((matches.starts[mid] ?? 0) <= maxStartOffset) low = mid + 1;
    else high = mid;
  }
  return { from: visFrom, to: low };
}

function narrowLongRowMatches(
  firstChild: ChildNode,
  index: RowTextIndex,
  matches: CodePaneMatches,
  matchFrom: number,
  matchTo: number,
  scrollerRect: DOMRect,
): { from: number; to: number } {
  const totalChars = index.ends[index.ends.length - 1] ?? 0;
  const scratch = index.doc.createRange();
  if (typeof scratch.getBoundingClientRect !== "function") {
    return { from: matchFrom, to: matchTo };
  }
  const measure = (matchIdx: number): DOMRect | null => {
    if (!setRangeForMatch(scratch, index, matches, matchIdx)) return null;
    const rect = scratch.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 ? rect : null;
  };
  const firstRect = measure(matchFrom);
  const lastRect = measure(matchTo - 1);
  if (!firstRect || !lastRect) {
    return narrowHorizontalByBounds(
      firstChild,
      totalChars,
      matches,
      matchFrom,
      matchTo,
      scrollerRect,
    );
  }

  const wrapped = lastRect.top > firstRect.bottom - 1;
  if (wrapped) {
    if (scrollerRect.height <= 0) return { from: matchFrom, to: matchTo };
    const viewTop = scrollerRect.top - VERTICAL_VIEWPORT_OVERSCAN_PX;
    const viewBottom = scrollerRect.bottom + VERTICAL_VIEWPORT_OVERSCAN_PX;
    let low = matchFrom;
    let high = matchTo;
    while (low < high) {
      const mid = (low + high) >> 1;
      const rect = measure(mid);
      if (rect && rect.bottom < viewTop) low = mid + 1;
      else high = mid;
    }
    const visFrom = low;
    low = visFrom;
    high = matchTo;
    while (low < high) {
      const mid = (low + high) >> 1;
      const rect = measure(mid);
      if (rect && rect.top <= viewBottom) low = mid + 1;
      else high = mid;
    }
    return { from: visFrom, to: low };
  }

  if (scrollerRect.width <= 0) {
    return { from: matchFrom, to: matchTo };
  }
  const firstStart = matches.starts[matchFrom] ?? 0;
  const lastStart = matches.starts[matchTo - 1] ?? 0;
  const hasValidHorizontalRects =
    firstRect.width > 0 &&
    lastRect.width > 0 &&
    (firstStart === lastStart || lastRect.left > firstRect.left);
  if (!hasValidHorizontalRects) {
    return narrowHorizontalByBounds(
      firstChild,
      totalChars,
      matches,
      matchFrom,
      matchTo,
      scrollerRect,
    );
  }
  const viewLeft = scrollerRect.left - HORIZONTAL_VIEWPORT_OVERSCAN_PX;
  const viewRight = scrollerRect.right + HORIZONTAL_VIEWPORT_OVERSCAN_PX;
  let low = matchFrom;
  let high = matchTo;
  while (low < high) {
    const mid = (low + high) >> 1;
    const rect = measure(mid);
    if (!rect || rect.width <= 0) {
      return narrowHorizontalByBounds(
        firstChild,
        totalChars,
        matches,
        matchFrom,
        matchTo,
        scrollerRect,
      );
    }
    if (rect.right < viewLeft) low = mid + 1;
    else high = mid;
  }
  const visFrom = low;
  low = visFrom;
  high = matchTo;
  while (low < high) {
    const mid = (low + high) >> 1;
    const rect = measure(mid);
    if (!rect || rect.width <= 0) {
      return narrowHorizontalByBounds(
        firstChild,
        totalChars,
        matches,
        matchFrom,
        matchTo,
        scrollerRect,
      );
    }
    if (rect.left <= viewRight) low = mid + 1;
    else high = mid;
  }
  return { from: visFrom, to: low };
}

export function collectRowMatchRanges(options: {
  firstChild: ChildNode | null;
  matches: CodePaneMatches;
  matchFrom: number;
  matchTo: number;
  activeIndex: number;
  outRanges: Range[];
  byMatchIndex?: Map<number, Range>;
  scrollerRect?: DOMRect | null;
}): Range | undefined {
  const {
    firstChild,
    matches,
    matchFrom,
    matchTo,
    activeIndex,
    outRanges,
    byMatchIndex,
    scrollerRect,
  } = options;
  if (!firstChild || matchFrom >= matchTo) return undefined;

  if (
    matchTo - matchFrom > LONG_ROW_MATCH_THRESHOLD &&
    scrollerRect &&
    (scrollerRect.width > 0 || scrollerRect.height > 0)
  ) {
    const index = buildRowTextIndex(firstChild);
    if (!index) return undefined;
    const { from, to } = narrowLongRowMatches(
      firstChild,
      index,
      matches,
      matchFrom,
      matchTo,
      scrollerRect,
    );
    let activeRange: Range | undefined;
    for (let i = from; i < to; i++) {
      const range = createRangeForMatch(index, matches, i);
      if (!range) continue;
      outRanges.push(range);
      byMatchIndex?.set(i, range);
      if (i === activeIndex) activeRange = range;
    }
    if (!activeRange && activeIndex >= matchFrom && activeIndex < matchTo) {
      const range = createRangeForMatch(index, matches, activeIndex);
      if (range) {
        outRanges.push(range);
        byMatchIndex?.set(activeIndex, range);
        activeRange = range;
      }
    }
    return activeRange;
  }

  const doc = firstChild.ownerDocument;
  if (!doc) return undefined;

  let cursor = matchFrom;
  let offset = 0;
  let activeRange: Range | undefined;
  let openStartNode: Node | null = null;
  let openStartOffset = 0;

  const emitRange = (endNode: Node, endOffset: number) => {
    if (openStartNode === null) return;
    const range = doc.createRange();
    range.setStart(openStartNode, openStartOffset);
    range.setEnd(endNode, endOffset);
    outRanges.push(range);
    byMatchIndex?.set(cursor, range);
    if (cursor === activeIndex) activeRange = range;
  };

  const visitText = (node: Node, text: string) => {
    const nodeEnd = offset + text.length;
    while (cursor < matchTo) {
      const mStart = matches.starts[cursor] ?? 0;
      const mEnd = matches.ends[cursor] ?? 0;
      if (mEnd <= mStart) {
        cursor++;
        openStartNode = null;
        continue;
      }
      if (mStart >= nodeEnd) break;
      if (openStartNode === null && mStart >= offset) {
        openStartNode = node;
        openStartOffset = mStart - offset;
      }
      if (mEnd > nodeEnd) break;
      emitRange(node, mEnd - offset);
      openStartNode = null;
      cursor++;
    }
    offset = nodeEnd;
  };

  const walk = (node: ChildNode | null) => {
    for (let current = node; current; current = current.nextSibling) {
      if (cursor >= matchTo) return;
      if (current.nodeType === 3) {
        visitText(current, current.nodeValue ?? "");
      } else if (current.firstChild) {
        walk(current.firstChild);
      }
    }
  };

  walk(firstChild);
  return activeRange;
}

interface PaneHighlightLayer {
  readonly owner: symbol;
  ranges: readonly Range[];
  active: Range | undefined;
}

interface AppliedPaneHighlights {
  readonly highlights: HighlightRegistry;
  readonly owner: symbol;
  readonly ranges: readonly Range[];
  readonly matchHighlight: Highlight;
  readonly activeHighlight: Highlight;
  active: Range | undefined;
  activeInRanges: boolean;
}

const highlightStack: PaneHighlightLayer[] = [];
let appliedHighlights: AppliedPaneHighlights | null = null;

function highlightRegistry(): HighlightRegistry | null {
  if (typeof Highlight === "undefined" || typeof CSS === "undefined") return null;
  return "highlights" in CSS ? CSS.highlights : null;
}

function applyTopPaneLayer(highlights: HighlightRegistry, layer: PaneHighlightLayer): void {
  const { owner, ranges, active } = layer;
  if (
    appliedHighlights?.highlights === highlights &&
    appliedHighlights.owner === owner &&
    appliedHighlights.ranges === ranges &&
    highlights.get(PANE_MATCH_HIGHLIGHT) === appliedHighlights.matchHighlight &&
    highlights.get(PANE_ACTIVE_HIGHLIGHT) === appliedHighlights.activeHighlight
  ) {
    if (appliedHighlights.active === active) return;
    if (appliedHighlights.active) {
      appliedHighlights.activeHighlight.delete(appliedHighlights.active);
      if (appliedHighlights.activeInRanges) {
        appliedHighlights.matchHighlight.add(appliedHighlights.active);
      }
    }
    let activeInRanges = false;
    if (active) {
      activeInRanges = appliedHighlights.matchHighlight.delete(active);
      appliedHighlights.activeHighlight.add(active);
    }
    appliedHighlights.active = active;
    appliedHighlights.activeInRanges = activeInRanges;
    return;
  }

  const matchHighlight = new Highlight();
  let activeInRanges = false;
  for (const range of ranges) {
    if (range === active) activeInRanges = true;
    else matchHighlight.add(range);
  }
  const activeHighlight = active ? new Highlight(active) : new Highlight();
  highlights.set(PANE_MATCH_HIGHLIGHT, matchHighlight);
  highlights.set(PANE_ACTIVE_HIGHLIGHT, activeHighlight);
  appliedHighlights = {
    highlights,
    owner,
    ranges,
    matchHighlight,
    activeHighlight,
    active,
    activeInRanges,
  };
}

export function paintPaneHighlights(
  owner: symbol,
  ranges: readonly Range[],
  active: Range | undefined,
): void {
  const highlights = highlightRegistry();
  if (!highlights) return;
  const existing = highlightStack.find((layer) => layer.owner === owner);
  if (existing) {
    existing.ranges = ranges;
    existing.active = active;
  } else {
    highlightStack.push({ owner, ranges, active });
  }
  const top = highlightStack.at(-1);
  if (top?.owner === owner) {
    applyTopPaneLayer(highlights, top);
  }
}

export function clearPaneHighlights(owner: symbol): void {
  const index = highlightStack.findIndex((layer) => layer.owner === owner);
  if (index === -1) return;
  highlightStack.splice(index, 1);
  const highlights = highlightRegistry();
  if (!highlights) {
    if (highlightStack.length === 0) appliedHighlights = null;
    return;
  }
  const top = highlightStack.at(-1);
  if (top) {
    applyTopPaneLayer(highlights, top);
    return;
  }
  appliedHighlights = null;
  highlights.delete(PANE_MATCH_HIGHLIGHT);
  highlights.delete(PANE_ACTIVE_HIGHLIGHT);
}

function isFindShortcut(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || isImeKeyEvent(e)) return false;
  if (!isModKey(e) || e.altKey || e.shiftKey) return false;
  const logical = e.key.toLowerCase();
  if (logical === "f") return true;
  return !PRINTABLE_ASCII.test(e.key) && e.code === "KeyF";
}

function offsetInScroller(el: Element, scroller: HTMLElement): number {
  let y = 0;
  let node: Element | null = el;
  while (node instanceof HTMLElement && node !== scroller) {
    y += node.offsetTop;
    node = node.offsetParent;
  }
  return y;
}

function findVisibleVirtualRange(
  scroller: HTMLElement,
  absWinStart: number,
  absWinEnd: number,
  rowOffset: (absRow: number) => { top: number; height: number } | null,
): { start: number; end: number } {
  if (absWinEnd <= absWinStart) return { start: absWinStart, end: absWinStart };
  const vh = scroller.clientHeight;
  if (vh <= 0) return { start: absWinStart, end: absWinEnd };
  const viewTop = scroller.scrollTop;
  const viewBottom = viewTop + vh;

  let low = absWinStart;
  let high = absWinEnd - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const box = rowOffset(mid);
    if (box && box.top + box.height <= viewTop) low = mid + 1;
    else high = mid;
  }
  const firstVisible = low;

  low = firstVisible;
  high = absWinEnd - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const box = rowOffset(mid);
    if (box && box.top < viewBottom) low = mid;
    else high = mid - 1;
  }
  const lastVisible = low;

  return {
    start: Math.max(absWinStart, firstVisible - VIEWPORT_ROW_BUFFER),
    end: Math.min(absWinEnd, lastVisible + 1 + VIEWPORT_ROW_BUFFER),
  };
}

function findVisibleNonVirtualRange(
  scroller: HTMLElement,
  windowStart: number,
  windowEnd: number,
  rowElementAt: (absRow: number) => Element | null,
): { start: number; end: number } {
  if (windowEnd <= windowStart) return { start: windowStart, end: windowStart };
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0 && scrollerRect.width <= 0) {
    return { start: windowStart, end: windowEnd };
  }
  const viewTop = scrollerRect.top;
  const viewBottom = scrollerRect.bottom;

  let low = windowStart;
  let high = windowEnd - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const el = rowElementAt(mid);
    if (el && el.getBoundingClientRect().bottom < viewTop) low = mid + 1;
    else high = mid;
  }
  const firstVisible = low;

  low = firstVisible;
  high = windowEnd - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const el = rowElementAt(mid);
    if (el && el.getBoundingClientRect().top <= viewBottom) low = mid;
    else high = mid - 1;
  }
  const lastVisible = low;

  return {
    start: Math.max(windowStart, firstVisible - VIEWPORT_ROW_BUFFER),
    end: Math.min(windowEnd, lastVisible + 1 + VIEWPORT_ROW_BUFFER),
  };
}

function isElementVisibleInScroller(
  el: HTMLElement,
  scroller: HTMLElement,
  topClearance: number,
  bottomClearance: number,
): boolean {
  if (!scroller.contains(el)) return true;
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0 || scrollerRect.width <= 0) return true;
  const rect = el.getBoundingClientRect();
  if (rect.height <= 0 || rect.width <= 0) return false;
  const visibleTop = scrollerRect.top + topClearance;
  const visibleBottom = scrollerRect.bottom - bottomClearance;
  return (
    rect.bottom > visibleTop &&
    rect.top < visibleBottom &&
    rect.right > scrollerRect.left &&
    rect.left < scrollerRect.right
  );
}

export interface CodePaneFindOptions {
  active?: Accessor<boolean>;
  resetKey: Accessor<unknown>;
  lines: Accessor<readonly (string | null)[]>;
  rowWindowStart?: Accessor<number>;
  rowWindowEnd?: Accessor<number>;
  ensureRowInWindow?: (absRow: number) => boolean;
  scrollerEl: () => HTMLDivElement | undefined;
  virtualized: Accessor<boolean>;
  virtualWindow: Accessor<{ start: number; end: number } | null>;
  rowOffset: (absRow: number) => { top: number; height: number } | null;
  scrollTo: (top: number) => void;
  rowElementAt: (absRow: number) => Element | null;
  rowContentFirstChild: (rowEl: Element, absRow: number) => ChildNode | null;
  domVersion?: Accessor<unknown>;
  wrap?: Accessor<boolean>;
}

export interface CodePaneFindController {
  readonly open: Accessor<boolean>;
  readonly query: Accessor<string>;
  readonly motion: Accessor<"none" | undefined>;
  readonly dockBottom: Accessor<boolean>;
  readonly total: Accessor<number>;
  readonly activeIndex: Accessor<number>;
  readonly status: Accessor<string>;
  readonly canStep: Accessor<boolean>;
  readonly setQuery: (value: string) => void;
  readonly step: (delta: 1 | -1) => void;
  readonly close: (reason: OverlayCloseReason) => void;
  readonly bindBar: (el: HTMLElement) => () => void;
  readonly bindInput: (el: HTMLInputElement) => void;
  readonly scheduleRepaint: () => void;
}

export function createCodePaneFind(options: CodePaneFindOptions): CodePaneFindController {
  const owner = Symbol("code-pane-find");
  const isActive = options.active ?? (() => true);
  const [open, setOpen] = createSignal(false);
  const [query, setQuerySignal] = createSignal("");
  const [activeSelection, setActiveSelection] = createSignal<ActiveSelection | null>(null);
  const [revealRequest, setRevealRequest] = createSignal<RevealRequest | null>(null);
  const [motion, setMotion] = createSignal<"none" | undefined>(undefined);
  const [dockBottom, setDockBottom] = createSignal(false);
  const [domTick, setDomTick] = createSignal(0);
  const [scrollTick, setScrollTick] = createSignal(0);

  let barEl: HTMLElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let previousFocus: HTMLElement | null = null;
  let anchorRow = 0;
  let anchorStart: number | undefined = undefined;
  let revealSeq = 0;
  let consumedRevealId = 0;
  let repaintScheduled = false;
  let scrollFrame = 0;
  let focusFrame = 0;
  let disposed = false;
  let cachedPaint: {
    readonly matches: CodePaneMatches;
    readonly visStart: number;
    readonly visEnd: number;
    readonly windowStart: number;
    readonly scrollTop: number;
    readonly scrollLeft: number;
    readonly hasLongRow: boolean;
    readonly domVersion: unknown;
    readonly wrap: boolean | undefined;
    readonly domTick: number;
    readonly ranges: Range[];
    readonly byMatchIndex: Map<number, Range>;
  } | null = null;

  const preparedLines = createMemo<PreparedPaneLines>(() => {
    if (!open()) return { raw: [], lower: [] };
    return preparePaneLines(options.lines());
  });

  const matches = createMemo<CodePaneMatches>(() => {
    if (!open()) return EMPTY_PANE_MATCHES;
    return findPaneMatches(preparedLines(), query());
  });

  const activeIndex = createMemo(() => {
    const current = matches();
    if (current.count === 0) return -1;
    const picked = activeSelection();
    if (picked?.matches === current && picked.index >= 0 && picked.index < current.count) {
      return picked.index;
    }
    return findNearestMatchIndex(current, anchorRow, anchorStart);
  });

  const total = () => matches().count;
  const canStep = () => total() > 0;
  const status = createMemo(() => {
    const q = query();
    if (q.length === 0) return "";
    const count = total();
    if (count === 0) return t("timeline.search.noMatches");
    const index = activeIndex();
    const position = index >= 0 && index < count ? index + 1 : 1;
    return t("timeline.search.matchPosition", { position, total: count });
  });

  const readWindowBounds = (): { start: number; end: number } => {
    const rawCount = untrack(preparedLines).raw.length;
    const start = options.rowWindowStart ? untrack(options.rowWindowStart) : 0;
    const end = options.rowWindowEnd ? untrack(options.rowWindowEnd) : rawCount;
    return { start, end };
  };

  const measureBarFootprint = (): number => {
    if (!barEl) return DEFAULT_BAR_FOOTPRINT_PX;
    const height = barEl.getBoundingClientRect().height;
    return height > 0 ? Math.ceil(height) + 8 : DEFAULT_BAR_FOOTPRINT_PX;
  };

  const measureTopClearance = (): number => measureBarFootprint() + REVEAL_GAP_PX;

  const currentTopVisibleRow = (): number => {
    const scroller = options.scrollerEl();
    const { start: winStart, end: winEnd } = readWindowBounds();
    if (!scroller || scroller.scrollTop <= 0) return winStart;
    if (winEnd <= winStart) return winStart;
    const clearance = measureTopClearance();
    if (untrack(options.virtualized)) {
      const targetY = scroller.scrollTop + clearance;
      let low = winStart;
      let high = winEnd - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        const box = options.rowOffset(mid);
        if (box && box.top + box.height <= targetY) low = mid + 1;
        else high = mid;
      }
      return low;
    }
    const scrollerRect = scroller.getBoundingClientRect();
    if (scrollerRect.height <= 0) return winStart;
    const viewTop = scrollerRect.top + clearance;
    let low = winStart;
    let high = winEnd - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      const el = options.rowElementAt(mid);
      if (el && el.getBoundingClientRect().bottom <= viewTop) low = mid + 1;
      else high = mid;
    }
    return low;
  };

  const updateDockPlacement = (range: Range | undefined, rowIndex: number) => {
    const scroller = options.scrollerEl();
    if (!scroller) return;
    const footprint = measureBarFootprint();
    const scrollerRect = scroller.getBoundingClientRect();
    const rangeRect =
      range && typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : null;
    if (rangeRect && (rangeRect.height > 0 || rangeRect.width > 0) && scrollerRect.height > 0) {
      const overlapsTop = rangeRect.top < scrollerRect.top + footprint;
      const safeAtBottom =
        rangeRect.bottom < scrollerRect.bottom - footprint || scrollerRect.height > footprint * 2;
      setDockBottom(overlapsTop && safeAtBottom);
      return;
    }
    if (scroller.scrollTop > 0) {
      setDockBottom(false);
      return;
    }
    const box = untrack(options.virtualized) ? options.rowOffset(rowIndex) : null;
    if (box) {
      setDockBottom(box.top < footprint);
      return;
    }
    const rowEl = options.rowElementAt(rowIndex);
    if (rowEl instanceof HTMLElement) {
      setDockBottom(offsetInScroller(rowEl, scroller) < footprint);
    }
  };

  const scrollVirtualToRow = (rowIndex: number): boolean => {
    const scroller = options.scrollerEl();
    if (!scroller) return false;
    const box = options.rowOffset(rowIndex);
    if (!box) return false;
    const clearance = measureTopClearance();
    const vh = scroller.clientHeight || 600;
    const bandTop = scroller.scrollTop + clearance;
    const bandBottom = scroller.scrollTop + vh - REVEAL_GAP_PX;
    if (box.top >= bandTop && box.top + box.height <= bandBottom) return false;
    const clearHeight = Math.max(0, vh - clearance - REVEAL_GAP_PX);
    const desired = Math.max(0, (clearHeight - box.height) * 0.35);
    const targetTop = Math.max(0, Math.round(box.top - clearance - desired));
    if (targetTop === scroller.scrollTop) return false;
    options.scrollTo(targetTop);
    return true;
  };

  const revealNonVirtualVertical = (
    scroller: HTMLElement,
    scrollerRect: DOMRect,
    clearance: number,
    rangeRect: DOMRect | null,
    hasRangeRect: boolean,
    rowIndex: number,
  ): boolean => {
    if (hasRangeRect && rangeRect && scrollerRect.height > 0) {
      const visibleTop = scrollerRect.top + clearance;
      const visibleBottom = scrollerRect.bottom - REVEAL_GAP_PX;
      if (rangeRect.top >= visibleTop && rangeRect.bottom <= visibleBottom) return false;
      const clearHeight = Math.max(0, visibleBottom - visibleTop);
      const desired = Math.max(0, (clearHeight - rangeRect.height) * 0.35);
      const targetTop = Math.max(
        0,
        Math.round(scroller.scrollTop + (rangeRect.top - visibleTop) - desired),
      );
      if (targetTop === scroller.scrollTop) return false;
      options.scrollTo(targetTop);
      return true;
    }
    const rowEl = options.rowElementAt(rowIndex);
    if (!(rowEl instanceof HTMLElement)) return false;
    const rowTop = offsetInScroller(rowEl, scroller);
    const rowHeight = rowEl.offsetHeight || 20;
    const vh = scroller.clientHeight || 600;
    const bandTop = scroller.scrollTop + clearance;
    const bandBottom = scroller.scrollTop + vh - REVEAL_GAP_PX;
    if (rowTop >= bandTop && rowTop + rowHeight <= bandBottom) return false;
    const clearHeight = Math.max(0, vh - clearance - REVEAL_GAP_PX);
    const desired = Math.max(0, (clearHeight - rowHeight) * 0.35);
    const targetTop = Math.max(0, Math.round(rowTop - clearance - desired));
    if (targetTop === scroller.scrollTop) return false;
    options.scrollTo(targetTop);
    return true;
  };

  const revealRangeInScroller = (
    range: Range | undefined,
    rowIndex: number,
    currentMatches: CodePaneMatches,
    matchIndex: number,
  ): boolean => {
    const scroller = options.scrollerEl();
    if (!scroller) return false;
    const scrollerRect = scroller.getBoundingClientRect();
    const clearance = measureTopClearance();
    const isVirt = untrack(options.virtualized);
    const rangeRect =
      range && typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : null;
    const hasRangeRect = Boolean(rangeRect && (rangeRect.height > 0 || rangeRect.width > 0));
    const scrolledVertically = isVirt
      ? false
      : revealNonVirtualVertical(
          scroller,
          scrollerRect,
          clearance,
          rangeRect,
          hasRangeRect,
          rowIndex,
        );

    let scrolledHorizontally = false;
    const postRangeRect =
      range && typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : rangeRect;
    if (scrollerRect.width > 0 && scroller.scrollWidth > scroller.clientWidth) {
      let horizLeft: number | null = null;
      let horizRight: number | null = null;
      if (postRangeRect && postRangeRect.width > 0) {
        horizLeft = postRangeRect.left;
        horizRight = postRangeRect.right;
      } else if (matchIndex >= 0 && matchIndex < currentMatches.count) {
        const rowEl = options.rowElementAt(rowIndex);
        const firstChild = rowEl ? options.rowContentFirstChild(rowEl, rowIndex) : null;
        const totalChars = untrack(preparedLines).raw[rowIndex]?.length ?? 0;
        const bounds = firstChild ? measureUnwrappedContentBounds(firstChild) : null;
        if (bounds && totalChars > 0) {
          const charWidth = bounds.width / totalChars;
          const mStart = currentMatches.starts[matchIndex] ?? 0;
          const mEnd = currentMatches.ends[matchIndex] ?? mStart;
          horizLeft = bounds.left + mStart * charWidth;
          horizRight = bounds.left + mEnd * charWidth;
        }
      }
      if (horizLeft !== null && horizRight !== null) {
        const leftEdge = scrollerRect.left + HORIZONTAL_MARGIN_PX;
        const rightEdge = scrollerRect.right - HORIZONTAL_MARGIN_PX;
        if (horizLeft < leftEdge || horizRight > rightEdge) {
          const spanWidth = Math.max(0, horizRight - horizLeft);
          const targetLeft = Math.max(
            0,
            Math.round(
              scroller.scrollLeft +
                (horizLeft - scrollerRect.left) -
                Math.max(0, scrollerRect.width - spanWidth) * 0.35,
            ),
          );
          if (targetLeft !== scroller.scrollLeft) {
            scroller.scrollLeft = targetLeft;
            scrolledHorizontally = true;
          }
        }
      }
    }
    updateDockPlacement(range, rowIndex);
    return scrolledVertically || scrolledHorizontally;
  };

  const focusInput = () => {
    inputEl?.focus({ preventScroll: true });
    inputEl?.select();
  };

  const focusIsInside = () => Boolean(barEl?.contains(document.activeElement));

  const canCaptureShortcut = (): boolean => {
    if (!untrack(isActive)) return false;
    const scroller = options.scrollerEl();
    if (!scroller?.isConnected) return false;
    if (scroller.closest("[hidden], [inert]")) return false;
    const modal = topModalPanel();
    if (modal && !modal.contains(scroller)) return false;
    return true;
  };

  let removeOverlay: (() => void) | undefined;
  const detachOverlay = () => {
    const remove = removeOverlay;
    removeOverlay = undefined;
    remove?.();
  };

  const resetClosed = () => {
    detachOverlay();
    cachedPaint = null;
    clearPaneHighlights(owner);
    setOpen(false);
    setQuerySignal("");
    setActiveSelection(null);
    setRevealRequest(null);
    setDockBottom(false);
    anchorRow = 0;
    anchorStart = undefined;
  };

  const close = (reason: OverlayCloseReason) => {
    if (!untrack(open)) return;
    const restores = focusIsInside() || document.activeElement === document.body;
    const scroller = options.scrollerEl();
    const dockedBottom = untrack(dockBottom);
    const clearance = scroller ? measureTopClearance() : DEFAULT_BAR_CLEARANCE_PX;
    const saved = previousFocus;
    previousFocus = null;
    resetClosed();
    if (reason !== "escape" || !restores) return;
    const modal = topModalPanel();
    const savedInScope = Boolean(saved && (!modal || modal.contains(saved)));
    if (
      saved &&
      savedInScope &&
      canTakeFocus(saved) &&
      (!scroller ||
        isElementVisibleInScroller(
          saved,
          scroller,
          dockedBottom ? 0 : clearance,
          dockedBottom ? clearance : 0,
        ))
    ) {
      saved.focus({ preventScroll: true });
    } else if (scroller && canTakeFocus(scroller)) {
      scroller.focus({ preventScroll: true });
    }
  };

  const openFromShortcut = () => {
    dismissTransientPopovers();
    if (untrack(open)) {
      focusInput();
      return;
    }
    const activeEl = document.activeElement;
    const focused = activeEl instanceof HTMLElement && activeEl !== document.body ? activeEl : null;
    previousFocus = (focused && popoverOpener(focused)) ?? focused;
    anchorRow = currentTopVisibleRow();
    anchorStart = undefined;
    setMotion("none");
    setDockBottom(false);
    setOpen(true);
    cancelAnimationFrame(focusFrame);
    focusFrame = requestAnimationFrame(() => {
      focusFrame = 0;
      if (!disposed && untrack(open)) focusInput();
    });
  };

  const setQuery = (next: string) => {
    const prev = untrack(query);
    if (prev.length === 0 && next.length > 0) {
      anchorRow = currentTopVisibleRow();
      anchorStart = undefined;
    }
    setQuerySignal(next);
  };

  const issueReveal = (targetMatches: CodePaneMatches, targetIndex: number) => {
    setRevealRequest({
      id: ++revealSeq,
      matches: targetMatches,
      index: targetIndex,
    });
  };

  const step = (delta: 1 | -1) => {
    const currentMatches = untrack(matches);
    const count = currentMatches.count;
    if (count === 0) return;
    const currentIdx = untrack(activeIndex);
    const nextIdx =
      currentIdx < 0 || currentIdx >= count
        ? delta > 0
          ? 0
          : count - 1
        : (currentIdx + delta + count) % count;
    const row = currentMatches.rows[nextIdx] ?? 0;
    anchorRow = row;
    anchorStart = currentMatches.starts[nextIdx];
    setActiveSelection({ matches: currentMatches, index: nextIdx });
    issueReveal(currentMatches, nextIdx);
  };

  const scheduleRepaint = () => {
    if (disposed || repaintScheduled || !untrack(open)) return;
    repaintScheduled = true;
    queueMicrotask(() => {
      repaintScheduled = false;
      if (!disposed && untrack(open)) setDomTick((n) => n + 1);
    });
  };

  const scheduleScrollRepaint = () => {
    if (disposed || scrollFrame !== 0 || !untrack(open)) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!disposed && untrack(open)) setScrollTick((n) => n + 1);
    });
  };

  createEffect(
    () => [open(), matches()] as const,
    ([isOpen, currentMatches]) => {
      if (!isOpen || currentMatches.count === 0) {
        setActiveSelection(null);
        setRevealRequest(null);
        setDockBottom(false);
        return;
      }
      const nextIdx = findNearestMatchIndex(currentMatches, anchorRow, anchorStart);
      setActiveSelection({ matches: currentMatches, index: nextIdx });
      issueReveal(currentMatches, nextIdx);
    },
  );

  const buildVisiblePaint = (
    scroller: HTMLElement,
    currentMatches: CodePaneMatches,
    currentActive: number,
    visible: { start: number; end: number },
    winStart: number,
    domVer: unknown,
    wrapVal: boolean | undefined,
    currentDomTick: number,
  ): { ranges: Range[]; activeRange: Range | undefined } => {
    const scrollTop = scroller.scrollTop;
    const scrollLeft = scroller.scrollLeft;
    if (
      cachedPaint?.matches === currentMatches &&
      cachedPaint.visStart === visible.start &&
      cachedPaint.visEnd === visible.end &&
      cachedPaint.windowStart === winStart &&
      cachedPaint.domVersion === domVer &&
      cachedPaint.wrap === wrapVal &&
      cachedPaint.domTick === currentDomTick &&
      (!cachedPaint.hasLongRow ||
        (cachedPaint.scrollTop === scrollTop && cachedPaint.scrollLeft === scrollLeft)) &&
      (currentActive < 0 || cachedPaint.byMatchIndex.has(currentActive))
    ) {
      return {
        ranges: cachedPaint.ranges,
        activeRange: currentActive >= 0 ? cachedPaint.byMatchIndex.get(currentActive) : undefined,
      };
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const startMatch = lowerBoundMatchRow(currentMatches, visible.start);
    const endMatch = lowerBoundMatchRow(currentMatches, visible.end);
    const ranges: Range[] = [];
    const byMatchIndex = new Map<number, Range>();
    let activeRange: Range | undefined;
    let hasLongRow = false;

    let cursor = startMatch;
    while (cursor < endMatch) {
      const row = currentMatches.rows[cursor] ?? 0;
      let rowEnd = cursor + 1;
      while (rowEnd < endMatch && currentMatches.rows[rowEnd] === row) rowEnd++;
      if (rowEnd - cursor > LONG_ROW_MATCH_THRESHOLD) hasLongRow = true;
      const rowEl = options.rowElementAt(row);
      if (rowEl) {
        const found = collectRowMatchRanges({
          firstChild: options.rowContentFirstChild(rowEl, row),
          matches: currentMatches,
          matchFrom: cursor,
          matchTo: rowEnd,
          activeIndex: currentActive,
          outRanges: ranges,
          byMatchIndex,
          scrollerRect,
        });
        if (found) activeRange = found;
      }
      cursor = rowEnd;
    }

    if (!activeRange && currentActive >= 0 && currentActive < currentMatches.count) {
      const activeRow = currentMatches.rows[currentActive] ?? 0;
      const rowEl = options.rowElementAt(activeRow);
      if (rowEl) {
        activeRange = collectRowMatchRanges({
          firstChild: options.rowContentFirstChild(rowEl, activeRow),
          matches: currentMatches,
          matchFrom: currentActive,
          matchTo: currentActive + 1,
          activeIndex: currentActive,
          outRanges: ranges,
          byMatchIndex,
        });
      }
    }

    cachedPaint = {
      matches: currentMatches,
      visStart: visible.start,
      visEnd: visible.end,
      windowStart: winStart,
      scrollTop,
      scrollLeft,
      hasLongRow,
      domVersion: domVer,
      wrap: wrapVal,
      domTick: currentDomTick,
      ranges,
      byMatchIndex,
    };
    return { ranges, activeRange };
  };

  createEffect(
    () =>
      [
        open(),
        matches(),
        activeIndex(),
        revealRequest(),
        options.virtualWindow(),
        options.rowWindowStart?.(),
        options.rowWindowEnd?.(),
        options.domVersion?.(),
        options.wrap?.(),
        domTick(),
        scrollTick(),
      ] as const,
    ([
      isOpen,
      currentMatches,
      currentActive,
      pendingReq,
      win,
      windowStartProp,
      windowEndProp,
      domVer,
      wrapVal,
      currentDomTick,
    ]) => {
      if (!isOpen || currentMatches.count === 0) {
        cachedPaint = null;
        clearPaneHighlights(owner);
        setDockBottom(false);
        return;
      }
      const scroller = options.scrollerEl();
      const rawCount = untrack(preparedLines).raw.length;
      if (!scroller || rawCount === 0) {
        cachedPaint = null;
        clearPaneHighlights(owner);
        return;
      }

      const winStart = windowStartProp ?? 0;
      const winEnd = windowEndProp ?? rawCount;
      const matchingReq =
        pendingReq &&
        pendingReq.id !== consumedRevealId &&
        pendingReq.matches === currentMatches &&
        pendingReq.index === currentActive
          ? pendingReq
          : null;

      if (matchingReq && currentActive >= 0 && currentActive < currentMatches.count) {
        const activeRow = currentMatches.rows[currentActive] ?? 0;
        if (options.ensureRowInWindow?.(activeRow)) return;
        if (win && activeRow >= winStart && activeRow < winEnd) {
          const scrolled = scrollVirtualToRow(activeRow);
          if (scrolled && (activeRow < winStart + win.start || activeRow >= winStart + win.end)) {
            return;
          }
        }
      }

      const visible = win
        ? findVisibleVirtualRange(
            scroller,
            winStart + win.start,
            Math.min(winEnd, winStart + win.end),
            options.rowOffset,
          )
        : findVisibleNonVirtualRange(scroller, winStart, winEnd, options.rowElementAt);

      const { ranges, activeRange } = buildVisiblePaint(
        scroller,
        currentMatches,
        currentActive,
        visible,
        winStart,
        domVer,
        wrapVal,
        currentDomTick,
      );
      paintPaneHighlights(owner, ranges, activeRange);

      if (!matchingReq || currentActive < 0 || currentActive >= currentMatches.count) return;
      const activeRow = currentMatches.rows[currentActive] ?? 0;
      const mounted = win
        ? activeRow >= winStart + win.start && activeRow < winStart + win.end
        : activeRow >= winStart && activeRow < winEnd;
      if (!mounted) return;
      consumedRevealId = matchingReq.id;
      if (revealRangeInScroller(activeRange, activeRow, currentMatches, currentActive)) {
        scheduleRepaint();
      }
    },
  );

  if (options.wrap) {
    createEffect(
      options.wrap,
      () => {
        if (!untrack(open)) return;
        const currentMatches = untrack(matches);
        const idx = untrack(activeIndex);
        if (idx < 0 || idx >= currentMatches.count) return;
        issueReveal(currentMatches, idx);
      },
      { defer: true },
    );
  }

  createEffect(open, (isOpen) => {
    if (!isOpen) return undefined;
    const scroller = options.scrollerEl();
    if (!scroller) return undefined;
    const onScroll = () => scheduleScrollRepaint();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    };
  });

  createEffect(open, (isOpen) => {
    if (!isOpen) return undefined;
    const remove = attachOverlay({
      modal: false,
      persistent: true,
      contains: (target) => !target.closest("[data-dialog-backdrop]"),
      opener: () => {
        const modal = topModalPanel();
        if (previousFocus && (!modal || modal.contains(previousFocus))) return previousFocus;
        return options.scrollerEl();
      },
      onClose: close,
    });
    removeOverlay = remove;
    return () => {
      if (removeOverlay === remove) removeOverlay = undefined;
      remove();
    };
  });

  createEffect(
    isActive,
    (currentlyActive) => {
      if (!currentlyActive && untrack(open)) {
        previousFocus = null;
        resetClosed();
      }
    },
    { defer: true },
  );

  createEffect(
    createMemo(options.resetKey),
    () => {
      if (untrack(open)) {
        previousFocus = null;
        resetClosed();
      }
    },
    { defer: true },
  );

  onSettled(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (!isFindShortcut(e)) return;
      if (!canCaptureShortcut()) return;
      e.preventDefault();
      if (e.repeat) return;
      openFromShortcut();
    };
    window.addEventListener("keydown", onGlobalKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onGlobalKeyDown, { capture: true });
  });

  onCleanup(() => {
    disposed = true;
    cancelAnimationFrame(focusFrame);
    cancelAnimationFrame(scrollFrame);
    clearPaneHighlights(owner);
  });

  return {
    open,
    query,
    motion,
    dockBottom,
    total,
    activeIndex,
    status,
    canStep,
    setQuery,
    step,
    close,
    bindBar: (el: HTMLElement) => {
      barEl = el;
      return () => {
        if (barEl === el) {
          barEl = undefined;
          inputEl = undefined;
        }
      };
    },
    bindInput: (el: HTMLInputElement) => {
      inputEl = el;
    },
    scheduleRepaint,
  };
}
