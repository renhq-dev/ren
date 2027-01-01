import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  getOwner,
  runWithOwner,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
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

export function lineColumns(text: string, tabSize = 4, startCol = 0): number {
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

interface MountedRow<T> {
  item: T;
  nodes: Node[];
  dispose: () => void;
}

function collectRowNodes(value: JSX.Element | Accessor<JSX.Element>, out: Node[]): void {
  if (value instanceof DocumentFragment) {
    for (let child = value.firstChild; child; child = child.nextSibling) out.push(child);
  } else if (value instanceof Node) {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const part of value) collectRowNodes(part, out);
  } else if (typeof value === "function") {
    collectRowNodes(value(), out);
  } else if (typeof value === "string" || typeof value === "number") {
    out.push(document.createTextNode(String(value)));
  }
}

function appendNodes(parent: Node, nodes: readonly Node[]): void {
  for (const node of nodes) parent.appendChild(node);
}

function removeNodes(nodes: readonly Node[]): void {
  for (const node of nodes) node.parentNode?.removeChild(node);
}

function disposeRows<T>(rows: readonly MountedRow<T>[]): void {
  for (const row of rows) row.dispose();
}

function isBeforeAnchor(nodes: readonly Node[], anchor: Node | null): boolean {
  if (nodes.length === 0) return true;
  for (let i = 0; i < nodes.length - 1; i++) {
    if (nodes[i]?.nextSibling !== nodes[i + 1]) return false;
  }
  return nodes[nodes.length - 1]?.nextSibling === anchor;
}

function insertFragmentBefore(
  container: HTMLElement,
  fragment: DocumentFragment,
  anchor: Node | null,
): void {
  if (anchor) container.insertBefore(fragment, anchor);
  else container.appendChild(fragment);
}

export function VirtualRows<T>(props: {
  items: readonly T[];
  class?: string;
  offsetY?: number | undefined;
  render: (item: T) => JSX.Element;
}): HTMLDivElement {
  const container = document.createElement("div");
  const owner = getOwner();
  let mounted: MountedRow<T>[] = [];

  const mountRow = (item: T, renderRow: (item: T) => JSX.Element): MountedRow<T> => {
    let dispose: () => void = () => {};
    const nodes: Node[] = [];
    runWithOwner(owner, () =>
      createRoot((d) => {
        dispose = d;
        untrack(() => collectRowNodes(renderRow(item), nodes));
      }),
    );
    return { item, nodes, dispose };
  };

  createRenderEffect(
    () => props.class,
    (className) => {
      if (className) container.className = className;
      else container.removeAttribute("class");
    },
  );

  createRenderEffect(
    () => props.offsetY,
    (offset) => {
      if (offset !== undefined) {
        container.style.transform = `translate3d(0,${offset}px,0)`;
      } else {
        container.style.removeProperty("transform");
      }
    },
  );

  createRenderEffect(
    () => props.items,
    (nextItems) => {
      const renderRow = untrack(() => props.render);

      if (nextItems.length === 0) {
        if (mounted.length > 0) {
          disposeRows(mounted);
          container.textContent = "";
          mounted = [];
        }
        return;
      }

      if (mounted.length === 0) {
        const fragment = document.createDocumentFragment();
        const nextMounted: MountedRow<T>[] = [];
        for (const item of nextItems) {
          const row = mountRow(item, renderRow);
          nextMounted.push(row);
          appendNodes(fragment, row.nodes);
        }
        if (fragment.hasChildNodes()) container.appendChild(fragment);
        mounted = nextMounted;
        return;
      }

      if (mounted.length === nextItems.length) {
        let same = true;
        for (const [i, item] of nextItems.entries()) {
          if (mounted[i]?.item !== item) {
            same = false;
            break;
          }
        }
        if (same) return;
      }

      const reusable = new Map<T, MountedRow<T>[]>();
      for (const row of mounted) {
        const bucket = reusable.get(row.item);
        if (bucket) bucket.push(row);
        else reusable.set(row.item, [row]);
      }

      const nextSlots: (MountedRow<T> | null)[] = [];
      const kept = new Set<MountedRow<T>>();
      for (const item of nextItems) {
        const row = reusable.get(item)?.shift();
        if (row) {
          nextSlots.push(row);
          kept.add(row);
        } else {
          nextSlots.push(null);
        }
      }

      if (kept.size === 0) {
        disposeRows(mounted);
        container.textContent = "";
        const fragment = document.createDocumentFragment();
        const nextMounted: MountedRow<T>[] = [];
        for (const item of nextItems) {
          const row = mountRow(item, renderRow);
          nextMounted.push(row);
          appendNodes(fragment, row.nodes);
        }
        if (fragment.hasChildNodes()) container.appendChild(fragment);
        mounted = nextMounted;
        return;
      }

      for (const row of mounted) {
        if (!kept.has(row)) {
          removeNodes(row.nodes);
          row.dispose();
        }
      }

      let anchor: Node | null = null;
      for (let i = nextItems.length - 1; i >= 0; i--) {
        const existing = nextSlots[i];
        if (existing) {
          if (!isBeforeAnchor(existing.nodes, anchor)) {
            const single = existing.nodes.length === 1 ? existing.nodes[0] : undefined;
            if (single) {
              container.insertBefore(single, anchor);
            } else {
              const fragment = document.createDocumentFragment();
              appendNodes(fragment, existing.nodes);
              insertFragmentBefore(container, fragment, anchor);
            }
          }
          const firstNode = existing.nodes[0];
          if (firstNode) anchor = firstNode;
          continue;
        }

        const runEnd = i;
        while (i > 0 && nextSlots[i - 1] === null) i--;
        const runStart = i;
        const fragment = document.createDocumentFragment();
        let firstInserted: Node | null = null;
        for (let k = runStart; k <= runEnd; k++) {
          const item = nextItems[k];
          if (item === undefined) continue;
          const row = mountRow(item, renderRow);
          nextSlots[k] = row;
          if (!firstInserted && row.nodes[0]) firstInserted = row.nodes[0];
          appendNodes(fragment, row.nodes);
        }
        if (firstInserted) {
          insertFragmentBefore(container, fragment, anchor);
          anchor = firstInserted;
        }
      }

      mounted = nextSlots.filter((slot): slot is MountedRow<T> => slot !== null);
    },
  );

  onCleanup(() => {
    disposeRows(mounted);
    mounted = [];
    container.textContent = "";
  });

  return container;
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
    return buildRowOffsets(list.map((item) => (measure ? measure(item) : LINE_HEIGHT_PX)));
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

  onSettled(() => {
    if (!scrollerEl) return undefined;
    const fade = attachScrollFade(scrollerEl, { observeMutations: false, readMetrics });
    fadeHandle = fade;
    return () => {
      fadeHandle = null;
      fade.stop();
    };
  });

  createEffect(
    () => [options.items(), virtualized()] as const,
    () => fadeHandle?.update(),
    { defer: true },
  );

  createEffect(virtualized, (active) => {
    if (!active || !scrollerEl) return undefined;
    const el = scrollerEl;
    syncVerticalPadding(el);
    setViewportHeight(el.clientHeight);
    setScrollTop(el.scrollTop);
    fadeHandle?.update();
    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => {
      syncVerticalPadding(el);

      setViewportHeight(el.clientHeight);
      setScrollTop(el.scrollTop);

      onSettled(() => fadeHandle?.refresh());
    });
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
      verticalPadding = fallbackPadding;
    };
  });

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
    resetScroll: () => {
      if (scrollerEl) {
        scrollerEl.scrollTop = 0;
        scrollerEl.scrollLeft = 0;
      }
      setScrollTop(0);
      fadeHandle?.update();
    },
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
