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

const MATCH_HIGHLIGHT = "ren-search";
const ACTIVE_HIGHLIGHT = "ren-search-active";
const PRINTABLE_ASCII = /^[\x20-\x7e]$/;
const MAX_PAINTED_RANGES = 2000;
const NON_VIRTUAL_OVERSCAN = 30;
const REVEAL_GAP_PX = 16;
const DEFAULT_BAR_CLEARANCE_PX = 64;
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

export function collectRowMatchRanges(options: {
  firstChild: ChildNode | null;
  matches: CodePaneMatches;
  matchFrom: number;
  matchTo: number;
  activeIndex: number;
  outRanges: Range[];
  byMatchIndex?: Map<number, Range>;
  maxRanges: number;
}): Range | undefined {
  const {
    firstChild,
    matches,
    matchFrom,
    matchTo,
    activeIndex,
    outRanges,
    byMatchIndex,
    maxRanges,
  } = options;
  if (!firstChild || matchFrom >= matchTo) return undefined;
  const doc = firstChild.ownerDocument;
  if (!doc) return undefined;

  let cursor = matchFrom;
  let offset = 0;
  let activeRange: Range | undefined;
  let openStartNode: Node | null = null;
  let openStartOffset = 0;

  const emitRange = (endNode: Node, endOffset: number) => {
    if (openStartNode === null) return;
    const isActive = cursor === activeIndex;
    if (!isActive && outRanges.length >= maxRanges) return;
    const range = doc.createRange();
    range.setStart(openStartNode, openStartOffset);
    range.setEnd(endNode, endOffset);
    outRanges.push(range);
    byMatchIndex?.set(cursor, range);
    if (isActive) activeRange = range;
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
let savedExternalHighlights: {
  readonly highlights: HighlightRegistry;
  readonly match: Highlight | undefined;
  readonly active: Highlight | undefined;
} | null = null;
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
    highlights.get(MATCH_HIGHLIGHT) === appliedHighlights.matchHighlight &&
    highlights.get(ACTIVE_HIGHLIGHT) === appliedHighlights.activeHighlight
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
  highlights.set(MATCH_HIGHLIGHT, matchHighlight);
  highlights.set(ACTIVE_HIGHLIGHT, activeHighlight);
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
  if (highlightStack.length === 0) {
    savedExternalHighlights = {
      highlights,
      match: highlights.get(MATCH_HIGHLIGHT),
      active: highlights.get(ACTIVE_HIGHLIGHT),
    };
  }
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
    if (highlightStack.length === 0) {
      savedExternalHighlights = null;
      appliedHighlights = null;
    }
    return;
  }
  const top = highlightStack.at(-1);
  if (top) {
    applyTopPaneLayer(highlights, top);
    return;
  }
  const saved = savedExternalHighlights;
  const current = appliedHighlights;
  savedExternalHighlights = null;
  appliedHighlights = null;
  const ownsMatch = !current || highlights.get(MATCH_HIGHLIGHT) === current.matchHighlight;
  const ownsActive = !current || highlights.get(ACTIVE_HIGHLIGHT) === current.activeHighlight;
  if (ownsMatch) {
    if (saved?.highlights === highlights && saved.match) {
      highlights.set(MATCH_HIGHLIGHT, saved.match);
    } else {
      highlights.delete(MATCH_HIGHLIGHT);
    }
  }
  if (ownsActive) {
    if (saved?.highlights === highlights && saved.active) {
      highlights.set(ACTIVE_HIGHLIGHT, saved.active);
    } else {
      highlights.delete(ACTIVE_HIGHLIGHT);
    }
  }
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

function findVisibleNonVirtualWindow(
  scroller: HTMLElement,
  rowCount: number,
  rowElementAt: (index: number) => Element | null,
): { start: number; end: number } {
  if (rowCount <= 0) return { start: 0, end: 0 };
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0 && scrollerRect.width <= 0) {
    return { start: 0, end: rowCount };
  }
  const viewTop = scrollerRect.top;
  const viewBottom = scrollerRect.bottom;

  let low = 0;
  let high = rowCount - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const el = rowElementAt(mid);
    if (el && el.getBoundingClientRect().bottom < viewTop) low = mid + 1;
    else high = mid;
  }
  const firstVisible = low;

  low = firstVisible;
  high = rowCount - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const el = rowElementAt(mid);
    if (el && el.getBoundingClientRect().top <= viewBottom) low = mid;
    else high = mid - 1;
  }
  const lastVisible = low;

  return {
    start: Math.max(0, firstVisible - NON_VIRTUAL_OVERSCAN),
    end: Math.min(rowCount, lastVisible + 1 + NON_VIRTUAL_OVERSCAN),
  };
}

function isElementVisibleInScroller(
  el: HTMLElement,
  scroller: HTMLElement,
  topClearance: number,
): boolean {
  if (!scroller.contains(el)) return true;
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0 || scrollerRect.width <= 0) return true;
  const rect = el.getBoundingClientRect();
  if (rect.height <= 0 || rect.width <= 0) return false;
  const visibleTop = scrollerRect.top + topClearance;
  const visibleBottom = scrollerRect.bottom;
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
  scrollerEl: () => HTMLDivElement | undefined;
  virtualized: Accessor<boolean>;
  virtualWindow: Accessor<{ start: number; end: number } | null>;
  rowOffset: (index: number) => { top: number; height: number } | null;
  scrollTo: (top: number) => void;
  rowElementAt: (index: number) => Element | null;
  rowContentFirstChild: (rowEl: Element, index: number) => ChildNode | null;
  domVersion?: Accessor<unknown>;
  wrap?: Accessor<boolean>;
}

export interface CodePaneFindController {
  readonly open: Accessor<boolean>;
  readonly query: Accessor<string>;
  readonly motion: Accessor<"none" | undefined>;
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
  const [activeIndex, setActiveIndex] = createSignal(-1);
  const [motion, setMotion] = createSignal<"none" | undefined>(undefined);
  const [repaintTick, setRepaintTick] = createSignal(0);

  let barEl: HTMLElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let previousFocus: HTMLElement | null = null;
  let anchorRow = 0;
  let anchorStart: number | undefined = undefined;
  let pendingReveal = false;
  let repaintScheduled = false;
  let focusFrame = 0;
  let disposed = false;
  let cachedPaint: {
    readonly matches: CodePaneMatches;
    readonly visStart: number;
    readonly visEnd: number;
    readonly domVersion: unknown;
    readonly wrap: boolean | undefined;
    readonly tick: number;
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

  const measureBarClearance = (scroller: HTMLElement): number => {
    if (!barEl) return DEFAULT_BAR_CLEARANCE_PX;
    const barRect = barEl.getBoundingClientRect();
    if (barRect.height <= 0) return DEFAULT_BAR_CLEARANCE_PX;
    const scrollerRect = scroller.getBoundingClientRect();
    return Math.max(0, barRect.bottom - scrollerRect.top) + REVEAL_GAP_PX;
  };

  const currentTopVisibleRow = (): number => {
    const scroller = options.scrollerEl();
    if (!scroller || scroller.scrollTop <= 0) return 0;
    const clearance = measureBarClearance(scroller);
    if (untrack(options.virtualized)) {
      const targetY = scroller.scrollTop + clearance;
      const rawCount = untrack(preparedLines).raw.length;
      let low = 0;
      let high = Math.max(0, rawCount - 1);
      while (low < high) {
        const mid = (low + high) >> 1;
        const box = options.rowOffset(mid);
        if (box && box.top + box.height <= targetY) low = mid + 1;
        else high = mid;
      }
      return low;
    }
    const rawCount = untrack(preparedLines).raw.length;
    if (rawCount <= 0) return 0;
    const scrollerRect = scroller.getBoundingClientRect();
    if (scrollerRect.height <= 0) return 0;
    const viewTop = scrollerRect.top + clearance;
    let low = 0;
    let high = rawCount - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      const el = options.rowElementAt(mid);
      if (el && el.getBoundingClientRect().bottom <= viewTop) low = mid + 1;
      else high = mid;
    }
    return low;
  };

  const scrollVirtualToRow = (rowIndex: number) => {
    const scroller = options.scrollerEl();
    if (!scroller) return;
    const box = options.rowOffset(rowIndex);
    if (!box) return;
    const clearance = measureBarClearance(scroller);
    const vh = scroller.clientHeight || 600;
    const bandTop = scroller.scrollTop + clearance;
    const bandBottom = scroller.scrollTop + vh - REVEAL_GAP_PX;
    if (box.top >= bandTop && box.top + box.height <= bandBottom) return;
    const clearHeight = Math.max(0, vh - clearance - REVEAL_GAP_PX);
    const desired = Math.max(0, (clearHeight - box.height) * 0.35);
    const targetTop = Math.max(0, Math.round(box.top - clearance - desired));
    options.scrollTo(targetTop);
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

  const revealRangeInScroller = (range: Range | undefined, rowIndex: number): boolean => {
    const scroller = options.scrollerEl();
    if (!scroller) return false;
    const scrollerRect = scroller.getBoundingClientRect();
    const clearance = measureBarClearance(scroller);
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

    if (
      hasRangeRect &&
      rangeRect &&
      scrollerRect.width > 0 &&
      scroller.scrollWidth > scroller.clientWidth
    ) {
      const leftEdge = scrollerRect.left + HORIZONTAL_MARGIN_PX;
      const rightEdge = scrollerRect.right - HORIZONTAL_MARGIN_PX;
      if (rangeRect.left < leftEdge || rangeRect.right > rightEdge) {
        const targetLeft = Math.max(
          0,
          Math.round(
            scroller.scrollLeft +
              (rangeRect.left - scrollerRect.left) -
              Math.max(0, scrollerRect.width - rangeRect.width) * 0.35,
          ),
        );
        scroller.scrollLeft = targetLeft;
      }
    }
    return scrolledVertically;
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

  const resetClosed = () => {
    cachedPaint = null;
    clearPaneHighlights(owner);
    setOpen(false);
    setQuerySignal("");
    setActiveIndex(-1);
    anchorRow = 0;
    anchorStart = undefined;
    pendingReveal = false;
  };

  const close = (reason: OverlayCloseReason) => {
    if (!untrack(open)) return;
    const restores = focusIsInside() || document.activeElement === document.body;
    const scroller = options.scrollerEl();
    const clearance = scroller ? measureBarClearance(scroller) : DEFAULT_BAR_CLEARANCE_PX;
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
      (!scroller || isElementVisibleInScroller(saved, scroller, clearance))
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
    pendingReveal = true;
    setActiveIndex(nextIdx);
    if (untrack(options.virtualized)) {
      scrollVirtualToRow(row);
    }
  };

  const scheduleRepaint = () => {
    if (disposed || repaintScheduled || !untrack(open)) return;
    repaintScheduled = true;
    queueMicrotask(() => {
      repaintScheduled = false;
      if (!disposed && untrack(open)) setRepaintTick((n) => n + 1);
    });
  };

  createEffect(
    () => [open(), matches()] as const,
    ([isOpen, currentMatches]) => {
      if (!isOpen || currentMatches.count === 0) {
        setActiveIndex(-1);
        pendingReveal = false;
        return;
      }
      const nextIdx = findNearestMatchIndex(currentMatches, anchorRow, anchorStart);
      const nextRow = currentMatches.rows[nextIdx] ?? 0;
      pendingReveal = true;
      setActiveIndex(nextIdx);
      if (untrack(options.virtualized)) {
        scrollVirtualToRow(nextRow);
      }
    },
  );

  createEffect(
    () =>
      [
        open(),
        matches(),
        activeIndex(),
        options.virtualWindow(),
        options.domVersion?.(),
        options.wrap?.(),
        repaintTick(),
      ] as const,
    ([isOpen, currentMatches, currentActive, win, domVer, wrapVal, tick]) => {
      if (!isOpen || currentMatches.count === 0) {
        cachedPaint = null;
        clearPaneHighlights(owner);
        pendingReveal = false;
        return;
      }
      const scroller = options.scrollerEl();
      const rowCount = untrack(preparedLines).raw.length;
      if (!scroller || rowCount === 0) {
        cachedPaint = null;
        clearPaneHighlights(owner);
        return;
      }
      const visible = win
        ? { start: win.start, end: win.end }
        : findVisibleNonVirtualWindow(scroller, rowCount, options.rowElementAt);

      let ranges: Range[];
      let activeRange: Range | undefined;
      if (
        cachedPaint?.matches === currentMatches &&
        cachedPaint.visStart === visible.start &&
        cachedPaint.visEnd === visible.end &&
        cachedPaint.domVersion === domVer &&
        cachedPaint.wrap === wrapVal &&
        cachedPaint.tick === tick &&
        (currentActive < 0 || cachedPaint.byMatchIndex.has(currentActive))
      ) {
        ranges = cachedPaint.ranges;
        activeRange = currentActive >= 0 ? cachedPaint.byMatchIndex.get(currentActive) : undefined;
      } else {
        const startMatch = lowerBoundMatchRow(currentMatches, visible.start);
        const endMatch = lowerBoundMatchRow(currentMatches, visible.end);
        ranges = [];
        const byMatchIndex = new Map<number, Range>();

        let cursor = startMatch;
        while (cursor < endMatch) {
          const row = currentMatches.rows[cursor] ?? 0;
          let rowEnd = cursor + 1;
          while (rowEnd < endMatch && currentMatches.rows[rowEnd] === row) rowEnd++;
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
              maxRanges: MAX_PAINTED_RANGES,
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
              maxRanges: MAX_PAINTED_RANGES,
            });
          }
        }

        cachedPaint = {
          matches: currentMatches,
          visStart: visible.start,
          visEnd: visible.end,
          domVersion: domVer,
          wrap: wrapVal,
          tick,
          ranges,
          byMatchIndex,
        };
      }

      paintPaneHighlights(owner, ranges, activeRange);

      if (pendingReveal && currentActive >= 0 && currentActive < currentMatches.count) {
        const activeRow = currentMatches.rows[currentActive] ?? 0;
        if (!win || (activeRow >= win.start && activeRow < win.end)) {
          pendingReveal = false;
          if (revealRangeInScroller(activeRange, activeRow)) {
            scheduleRepaint();
          }
        }
      }
    },
  );

  if (options.wrap) {
    createEffect(
      options.wrap,
      () => {
        if (!untrack(open)) return;
        const idx = untrack(activeIndex);
        const currentMatches = untrack(matches);
        if (idx < 0 || idx >= currentMatches.count) return;
        const row = currentMatches.rows[idx] ?? 0;
        pendingReveal = true;
        if (untrack(options.virtualized)) scrollVirtualToRow(row);
        scheduleRepaint();
      },
      { defer: true },
    );
  }

  createEffect(
    () => [open(), !options.virtualized()] as const,
    ([isOpen, nonVirt]) => {
      if (!isOpen || !nonVirt) return undefined;
      const scroller = options.scrollerEl();
      if (!scroller) return undefined;
      const onScroll = () => scheduleRepaint();
      scroller.addEventListener("scroll", onScroll, { passive: true });
      return () => scroller.removeEventListener("scroll", onScroll);
    },
  );

  createEffect(open, (isOpen) => {
    if (!isOpen) return undefined;
    const remove = attachOverlay({
      modal: false,
      persistent: true,
      contains: () => true,
      opener: () => {
        const modal = topModalPanel();
        if (previousFocus && (!modal || modal.contains(previousFocus))) return previousFocus;
        return options.scrollerEl();
      },
      onClose: close,
    });
    return () => {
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
    clearPaneHighlights(owner);
  });

  return {
    open,
    query,
    motion,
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
