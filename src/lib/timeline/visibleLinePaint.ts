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

interface VisibleRangeResult {
  readonly start: number;
  readonly end: number;
  readonly placement: "intersecting" | "above" | "below";
}

function findVisibleChildRange(
  container: HTMLElement,
  scrollEl: HTMLElement | null,
): VisibleRangeResult {
  const count = container.children.length;
  if (count === 0) return { start: 0, end: 0, placement: "intersecting" };
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height === 0 && containerRect.width === 0) {
    return { start: 0, end: count, placement: "intersecting" };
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
  if (viewBottom <= viewTop) return { start: 0, end: count, placement: "intersecting" };
  if (containerRect.bottom < viewTop) {
    return { start: 0, end: 0, placement: "above" };
  }
  if (containerRect.top > viewBottom) {
    return { start: 0, end: 0, placement: "below" };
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
    placement: "intersecting",
  };
}

function findFirstDirtyFrom(
  children: HTMLCollection,
  from: number,
  dirty: ReadonlyMap<HTMLElement, () => void>,
): HTMLElement | null {
  for (let i = Math.max(0, from); i < children.length; i++) {
    const child = children[i];
    if (child instanceof HTMLElement && dirty.has(child)) return child;
  }
  return null;
}

function findLastDirtyBefore(
  children: HTMLCollection,
  before: number,
  dirty: ReadonlyMap<HTMLElement, () => void>,
): HTMLElement | null {
  for (let i = Math.min(children.length, before) - 1; i >= 0; i--) {
    const child = children[i];
    if (child instanceof HTMLElement && dirty.has(child)) return child;
  }
  return null;
}

function sameElements(a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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
  let visibilityFrame = 0;
  let scrollTarget: HTMLElement | null = null;
  let winTarget: Window | null = null;
  let observer: IntersectionObserver | null = null;
  let observerRoot: HTMLElement | null = null;
  let observedTargets: HTMLElement[] = [];

  const disconnectObserver = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
      observerRoot = null;
      observedTargets = [];
    }
  };

  const cancelVisibilityFrame = () => {
    if (!visibilityFrame) return;
    cancelAnimationFrame(visibilityFrame);
    visibilityFrame = 0;
  };

  const detachListeners = () => {
    cancelVisibilityFrame();
    if (scrollTarget) {
      scrollTarget.removeEventListener("scroll", onVisibilityChange);
      scrollTarget = null;
    }
    if (winTarget) {
      winTarget.removeEventListener("scroll", onVisibilityChange);
      winTarget.removeEventListener("resize", onVisibilityChange);
      winTarget = null;
    }
    disconnectObserver();
  };

  const syncIntersectionObserver = (
    container: HTMLElement,
    resolvedScroll: HTMLElement | null,
    range: VisibleRangeResult,
  ) => {
    if (typeof IntersectionObserver !== "function") return;
    const targets: HTMLElement[] = [];
    const addTarget = (el: HTMLElement | null) => {
      if (el && !targets.includes(el)) targets.push(el);
    };
    const children = container.children;
    if (range.placement === "below") {
      addTarget(container);
      addTarget(findFirstDirtyFrom(children, 0, dirty));
    } else if (range.placement === "above") {
      addTarget(container);
      addTarget(findLastDirtyBefore(children, children.length, dirty));
    } else {
      addTarget(findFirstDirtyFrom(children, range.end, dirty));
      addTarget(findLastDirtyBefore(children, range.start, dirty));
    }
    if (targets.length === 0) {
      disconnectObserver();
      return;
    }
    if (!observer || observerRoot !== resolvedScroll) {
      disconnectObserver();
      observerRoot = resolvedScroll;
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) flushVisible();
        },
        { root: resolvedScroll, rootMargin: "0px" },
      );
    } else if (sameElements(observedTargets, targets)) {
      return;
    } else {
      observer.disconnect();
    }
    observedTargets = targets;
    for (const target of targets) observer.observe(target);
  };

  const attachListeners = (
    container: HTMLElement,
    resolvedScroll: HTMLElement | null,
    range: VisibleRangeResult,
  ) => {
    if (resolvedScroll !== scrollTarget) {
      if (scrollTarget) scrollTarget.removeEventListener("scroll", onVisibilityChange);
      scrollTarget = resolvedScroll;
      if (scrollTarget) {
        scrollTarget.addEventListener("scroll", onVisibilityChange, { passive: true });
      }
    }
    const win = container.ownerDocument.defaultView;
    if (win && win !== winTarget) {
      if (winTarget) {
        winTarget.removeEventListener("scroll", onVisibilityChange);
        winTarget.removeEventListener("resize", onVisibilityChange);
      }
      winTarget = win;
      winTarget.addEventListener("scroll", onVisibilityChange, { passive: true });
      winTarget.addEventListener("resize", onVisibilityChange, { passive: true });
    }
    syncIntersectionObserver(container, resolvedScroll, range);
  };

  function flushVisible(): void {
    cancelVisibilityFrame();
    if (disposed || dirty.size === 0) {
      detachListeners();
      return;
    }
    const container = getContainer();
    if (!container?.isConnected) return;
    const resolvedScroll = scrollTarget?.isConnected
      ? scrollTarget
      : findScrollContainer(container);
    const range = findVisibleChildRange(container, resolvedScroll);
    const children = container.children;
    const toPaint: (() => void)[] = [];
    for (let i = range.start; i < range.end; i++) {
      const child = children[i];
      if (!(child instanceof HTMLElement)) continue;
      const render = dirty.get(child);
      if (render) {
        dirty.delete(child);
        toPaint.push(render);
      }
    }
    for (const render of toPaint) render();
    if (dirty.size > 0) attachListeners(container, resolvedScroll, range);
    else detachListeners();
  }

  function onVisibilityChange(): void {
    if (visibilityFrame || disposed) return;
    visibilityFrame = requestAnimationFrame(() => {
      visibilityFrame = 0;
      flushVisible();
    });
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
      if (dirty.size === 0) detachListeners();
    },
    dispose() {
      disposed = true;
      dirty.clear();
      detachListeners();
    },
  };
}
