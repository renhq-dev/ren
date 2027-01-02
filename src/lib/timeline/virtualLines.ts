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

export function createVirtualLineScroller<T>(options: {
  items: Accessor<readonly T[]>;
  resetKey?: Accessor<unknown>;
  enabled?: Accessor<boolean>;
  rowHeight?: (item: T) => number;
  paddingTop: number;
  paddingBottom?: number;
  lineCols?: (item: T) => number;
  maxCols?: Accessor<number>;
}) {
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const fallbackPadding = options.paddingTop + (options.paddingBottom ?? 0);
  let verticalPadding = fallbackPadding;
  let scrollerEl: HTMLDivElement | undefined;
  let fadeHandle: ScrollFadeHandle | null = null;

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
  const visibleItems = createMemo(() => {
    const win = window();
    const list = options.items();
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
