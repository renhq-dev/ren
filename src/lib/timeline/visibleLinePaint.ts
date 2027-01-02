export const VISIBLE_PAINT_MIN_LINES = 120;
const VISIBLE_PAINT_OVERSCAN = 20;

function findScrollContainer(el: Element): HTMLElement | null {
  if (typeof getComputedStyle !== "function") return null;
  let cur = el.parentElement;
  while (cur) {
    const ov = getComputedStyle(cur).overflowY;
    if (ov === "auto" || ov === "scroll" || ov === "overlay") return cur;
    cur = cur.parentElement;
  }
  return null;
}

function findVisibleChildRange(
  container: HTMLElement,
  scrollEl: HTMLElement | null,
): { start: number; end: number } {
  const count = container.children.length;
  if (count === 0) return { start: 0, end: 0 };
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height === 0 && containerRect.width === 0) {
    return { start: 0, end: count };
  }
  const win = container.ownerDocument.defaultView;
  let viewTop = 0;
  let viewBottom = win?.innerHeight ?? 0;
  if (scrollEl) {
    const scrollRect = scrollEl.getBoundingClientRect();
    if (scrollRect.height > 0) {
      viewTop = Math.max(viewTop, scrollRect.top);
      viewBottom = viewBottom > 0 ? Math.min(viewBottom, scrollRect.bottom) : scrollRect.bottom;
    }
  }
  if (viewBottom <= viewTop) return { start: 0, end: count };
  if (containerRect.bottom < viewTop || containerRect.top > viewBottom) {
    return { start: 0, end: 0 };
  }

  const children = container.children;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const child = children[mid];
    if (child && child.getBoundingClientRect().bottom < viewTop) low = mid + 1;
    else high = mid;
  }
  const firstVisible = low;

  low = firstVisible;
  high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const child = children[mid];
    if (child && child.getBoundingClientRect().top <= viewBottom) low = mid;
    else high = mid - 1;
  }
  const lastVisible = low;

  return {
    start: Math.max(0, firstVisible - VISIBLE_PAINT_OVERSCAN),
    end: Math.min(count, lastVisible + 1 + VISIBLE_PAINT_OVERSCAN),
  };
}

export interface VisibleLinePainter {
  enqueue(el: HTMLElement, render: () => void): void;
  clear(el: HTMLElement): void;
  dispose(): void;
}

export function createVisibleLinePainter(
  getContainer: () => HTMLElement | undefined,
): VisibleLinePainter {
  const dirty = new Map<HTMLElement, () => void>();
  let disposed = false;
  let flushScheduled = false;
  let scrollTarget: HTMLElement | null = null;
  let winTarget: Window | null = null;

  const detachScroll = () => {
    if (scrollTarget) {
      scrollTarget.removeEventListener("scroll", onScroll);
      scrollTarget = null;
    }
    if (winTarget) {
      winTarget.removeEventListener("scroll", onScroll);
      winTarget.removeEventListener("resize", onScroll);
      winTarget = null;
    }
  };

  const attachScroll = (container: HTMLElement, resolvedScroll: HTMLElement | null) => {
    if (resolvedScroll !== scrollTarget) {
      if (scrollTarget) scrollTarget.removeEventListener("scroll", onScroll);
      scrollTarget = resolvedScroll;
      if (scrollTarget) scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    }
    const win = container.ownerDocument.defaultView;
    if (win && win !== winTarget) {
      if (winTarget) {
        winTarget.removeEventListener("scroll", onScroll);
        winTarget.removeEventListener("resize", onScroll);
      }
      winTarget = win;
      winTarget.addEventListener("scroll", onScroll, { passive: true });
      winTarget.addEventListener("resize", onScroll, { passive: true });
    }
  };

  function flushVisible(): void {
    if (disposed || dirty.size === 0) {
      detachScroll();
      return;
    }
    const container = getContainer();
    if (!container?.isConnected) return;
    const resolvedScroll = scrollTarget?.isConnected
      ? scrollTarget
      : findScrollContainer(container);
    const { start, end } = findVisibleChildRange(container, resolvedScroll);
    const children = container.children;
    const toPaint: (() => void)[] = [];
    for (let i = start; i < end; i++) {
      const child = children[i];
      if (!(child instanceof HTMLElement)) continue;
      const render = dirty.get(child);
      if (render) {
        dirty.delete(child);
        toPaint.push(render);
      }
    }
    for (const render of toPaint) render();
    if (dirty.size > 0) attachScroll(container, resolvedScroll);
    else detachScroll();
  }

  function onScroll(): void {
    flushVisible();
  }

  function scheduleFlush(): void {
    if (flushScheduled || disposed) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      flushVisible();
    });
  }

  return {
    enqueue(el, render) {
      if (disposed) return;
      dirty.set(el, render);
      scheduleFlush();
    },
    clear(el) {
      dirty.delete(el);
      if (dirty.size === 0) detachScroll();
    },
    dispose() {
      disposed = true;
      dirty.clear();
      detachScroll();
    },
  };
}
