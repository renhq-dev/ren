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

export function computeVirtualWindow(input: {
  offsets: ArrayLike<number>;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
  previous?: VirtualWindow | null;
}): VirtualWindow {
  const { offsets } = input;
  const rawOverscan = input.overscan ?? VIRTUAL_OVERSCAN_LINES;
  const overscan = Number.isFinite(rawOverscan)
    ? Math.max(0, Math.floor(rawOverscan))
    : rawOverscan === Infinity
      ? offsets.length
      : VIRTUAL_OVERSCAN_LINES;
  const totalCount = offsets.length - 1;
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
  const prev = input.previous;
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

export function lineColumns(text: string, tabSize = 4, startCol = 0): number {
  if (!WIDE_OR_TAB_RE.test(text)) return startCol + text.length;
  const width = tabSize > 0 ? tabSize : 4;
  let col = startCol;
  for (let i = 0; i < text.length; i++) {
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

export function createVirtualLineScroller<T>(options: {
  items: Accessor<readonly T[]>;
  resetKey?: Accessor<unknown>;
  enabled?: Accessor<boolean>;
  rowHeight?: (item: T) => number;
  paddingTop: number;
  paddingBottom?: number;
  lineCols?: (item: T) => number;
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

  const rowOffsets = createMemo(() => {
    if (options.enabled && !options.enabled()) return null;
    const list = options.items();
    if (!shouldVirtualizeLines(list.length)) return null;
    const measure = options.rowHeight;
    const offsets = new Float64Array(list.length + 1);
    if (measure) {
      let total = 0;
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        total += item !== undefined ? measure(item) : LINE_HEIGHT_PX;
        offsets[i + 1] = total;
      }
    } else {
      for (let i = 0; i < list.length; i++) {
        offsets[i + 1] = (i + 1) * LINE_HEIGHT_PX;
      }
    }
    return offsets;
  });
  const virtualized = createMemo(() => rowOffsets() !== null);
  const windowState = createMemo<{
    offsets: Float64Array;
    viewportHeight: number;
    win: VirtualWindow;
  } | null>(
    (prev = null) => {
      const offsets = rowOffsets();
      if (!offsets) return null;
      const vh = viewportHeight();
      return {
        offsets,
        viewportHeight: vh,
        win: computeVirtualWindow({
          offsets,
          scrollTop: Math.max(0, scrollTop() - options.paddingTop),
          viewportHeight: vh,
          previous: prev?.offsets === offsets && prev.viewportHeight === vh ? prev.win : null,
        }),
      };
    },
    {
      equals: (a, b) =>
        a?.offsets === b?.offsets &&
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
    if (!virtualized() || !options.lineCols) return 0;
    let max = 0;
    for (const item of options.items()) {
      const cols = options.lineCols(item);
      if (cols > max) max = cols;
    }
    return max > 0 ? max + VIRTUAL_LINE_SLACK_COLS : 0;
  });

  const readMetrics = (): ScrollFadeMetrics | null =>
    untrack(() => {
      const offsets = rowOffsets();
      const clientSize = viewportHeight();
      if (!offsets || clientSize <= 0) return null;
      return {
        scrollPos: scrollTop(),
        scrollSize: (offsets[offsets.length - 1] ?? 0) + verticalPadding,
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
    () => [options.items(), virtualized()] as const,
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
