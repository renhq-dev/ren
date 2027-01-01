import { createKeyMatcher } from "../../lib/keyed";
import { createSignal, untrack } from "solid-js";
import { prefersReducedMotion } from "../../lib/platform/media";
import {
  clearSearchHighlights,
  findRowRanges,
  paintSearchHighlights,
} from "../../lib/timeline/searchHighlight";
import type { BottomAnchor } from "../../lib/motion/scrollAnchor";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { bindTimelineSearchEffects, topOverlays } from "../../lib/timeline/timelineEffects";
import {
  buildSearchPattern,
  createLocationItemIndex,
  createTimelineSearch,
  findLocationItem,
  resolveRevealTop,
  type TimelineSearch,
} from "../../lib/timeline/timelineSearch";
import type { TimelineSession } from "../../lib/timeline/timelineSession";
import type { TimelineBlock } from "../../lib/timeline/turns";

const SEARCH_MAX_RANGES = 4000;
const SEARCH_REPAINT_MS = 120;
const SEARCH_REVEAL_GAP_PX = 16;

export function measureTopOverlaysBottom(
  scrollEl: HTMLElement,
  options?: {
    barEl?: HTMLElement | undefined;
    exclude?: HTMLElement | undefined;
    scrollRect?: DOMRect;
  },
): number {
  const scrollRect = options?.scrollRect ?? scrollEl.getBoundingClientRect();
  let covered = scrollRect.top;
  const { barEl, exclude } = options ?? {};
  if (barEl && barEl !== exclude) {
    const barRect = barEl.getBoundingClientRect();
    if (barRect.height > 0) covered = Math.max(covered, barRect.bottom);
  }
  const scope = scrollEl.closest("main") ?? scrollEl.parentElement;
  if (!scope) return covered;
  for (const el of topOverlays(scope)) {
    if (el === exclude || exclude?.contains(el)) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (
      rect.height > 0 &&
      rect.bottom > covered &&
      (scrollRect.height <= 0 || rect.top < scrollRect.bottom)
    ) {
      covered = Math.max(covered, rect.bottom);
    }
  }
  return covered;
}

type SearchResults = NonNullable<ReturnType<TimelineSearch["state"]>["results"]>;

interface TimelineSearchViewOptions {
  scrollEl: () => HTMLDivElement | undefined;
  columnEl: () => HTMLDivElement | undefined;
  items: () => readonly TimelineItem[];
  blocks: () => readonly TimelineBlock[];
  historyVersion: () => string;
  threadId: () => string | null;
  open: () => boolean;
  bottomInset: () => number;
  search: Parameters<typeof createTimelineSearch>[0]["search"];
  session: Pick<TimelineSession, "ensureLoaded">;
  anchor: Pick<BottomAnchor, "holdOffset" | "cancelReveal"> & { revealTop: BottomAnchor["reveal"] };
}

export function createTimelineSearchView(options: TimelineSearchViewOptions) {
  const { session, anchor } = options;
  const [activeSearchKey, setActiveSearchKey] = createSignal<string>();
  let barEl: HTMLElement | undefined;
  let cachedPattern: { query: string; pattern: RegExp | null } | null = null;
  let searchPaint: {
    results: unknown;
    ranges: Map<number, Range[]>;
    allRanges: readonly Range[];
  } | null = null;

  const patternFor = (query: string): RegExp | null => {
    if (cachedPattern?.query === query) return cachedPattern.pattern;
    const pattern = buildSearchPattern(query);
    cachedPattern = { query, pattern };
    return pattern;
  };

  const rowFor = (key: string) =>
    options.columnEl()?.querySelector(`[data-timeline-key="${CSS.escape(key)}"]`) ?? null;

  const setSearchPad = (padded: boolean): boolean => {
    const scrollEl = options.scrollEl();
    if (!scrollEl || scrollEl.hasAttribute("data-search-pad") === padded) return false;
    anchor.holdOffset(() => scrollEl.toggleAttribute("data-search-pad", padded), { flush: false });
    return true;
  };

  const searchViewport = () => {
    const scrollEl = options.scrollEl();
    if (!scrollEl) return { top: 0, bottom: 0 };
    const scrollRect = scrollEl.getBoundingClientRect();
    const top = measureTopOverlaysBottom(scrollEl, { barEl, scrollRect });
    return {
      top: top + SEARCH_REVEAL_GAP_PX,
      bottom: scrollRect.bottom - options.bottomInset() - SEARCH_REVEAL_GAP_PX,
    };
  };

  const scrollToRange = (range: Range) => {
    const resolveTop = () => {
      const scrollEl = options.scrollEl();
      return range.collapsed || !scrollEl
        ? null
        : resolveRevealTop(range.getBoundingClientRect(), searchViewport(), scrollEl.scrollTop);
    };
    const top = resolveTop();
    const padded = (top ?? 0) < 0 && setSearchPad(true);
    anchor.revealTop(padded ? resolveTop : () => top, !prefersReducedMotion());
  };

  const search = createTimelineSearch({
    threadId: options.threadId,
    search: options.search,
    view: {
      anchorSeq: () => {
        const columnEl = options.columnEl();
        if (!columnEl) return null;
        const { top } = searchViewport();
        const byKey = new Map(options.items().map((item) => [item.key, item]));
        for (const row of columnEl.querySelectorAll<HTMLElement>("[data-timeline-key]")) {
          if (row.getBoundingClientRect().bottom <= top) continue;
          const item = byKey.get(row.dataset.timelineKey ?? "");
          if (item?.seqStart !== undefined) return item.seqStart;
        }
        return null;
      },
      ensureLoaded: session.ensureLoaded,
      measure: (location, { query, epoch }) => {
        const pattern = patternFor(query);
        const item = findLocationItem(options.items(), epoch, location);
        const row = item && rowFor(item.key);
        const ranges = pattern && row ? findRowRanges(row, pattern) : [];
        return {
          count: ranges.length,
          scrollTo: (occurrence) => {
            const range = ranges[occurrence];
            if (range) scrollToRange(range);
          },
        };
      },
      stopScroll: () => anchor.cancelReveal(),
    },
  });

  const collectSearchRanges = (
    { locations, epoch, query }: SearchResults,
    activeSeq: number | undefined,
  ) => {
    const ranges = new Map<number, Range[]>();
    const pattern = patternFor(query);
    const columnEl = options.columnEl();
    if (!pattern || !columnEl) return ranges;
    const locateItem = createLocationItemIndex(options.items(), epoch);
    const rows = new Map(
      Array.from(columnEl.querySelectorAll<HTMLElement>("[data-timeline-key]"), (row) => [
        row.dataset.timelineKey,
        row,
      ]),
    );
    const activeIndex = locations.findIndex(({ seq }) => seq === activeSeq);
    const nearestFirst = locations
      .map((location, index) => ({ location, distance: Math.abs(index - activeIndex) }))
      .sort((a, b) => a.distance - b.distance);
    let total = 0;
    for (const { location } of nearestFirst) {
      if (total >= SEARCH_MAX_RANGES) break;
      const key = locateItem(location)?.key;
      const row = key ? rows.get(key) : undefined;
      if (!row) continue;
      const found = findRowRanges(row, pattern);
      total += found.length;
      ranges.set(location.seq, found);
    }
    return ranges;
  };

  const paintSearch = () => {
    const { results, active } = search.state();
    if (!options.open() || !results) {
      searchPaint = null;
      setActiveSearchKey(undefined);
      clearSearchHighlights();
      return;
    }
    if (searchPaint?.results !== results || (active && !searchPaint.ranges.has(active.seq))) {
      const ranges = collectSearchRanges(results, active?.seq);
      search.reconcile(new Map(Array.from(ranges, ([seq, { length }]) => [seq, length])));
      searchPaint = {
        results: untrack(search.state).results,
        ranges,
        allRanges: Array.from(ranges.values()).flat(),
      };
    }
    const current = untrack(search.state).active;
    const range = current ? searchPaint.ranges.get(current.seq)?.[current.occurrence] : undefined;
    const node = range?.startContainer;
    const el = node instanceof HTMLElement ? node : node?.parentElement;
    setActiveSearchKey(el?.closest<HTMLElement>("[data-timeline-key]")?.dataset.timelineKey);
    paintSearchHighlights(searchPaint.allRanges, range);
  };

  bindTimelineSearchEffects({
    state: search.state,
    open: options.open,
    blocks: options.blocks,
    historyVersion: options.historyVersion,
    threadId: options.threadId,
    columnEl: options.columnEl,
    repaintMs: SEARCH_REPAINT_MS,
    paint: () => untrack(paintSearch),
    invalidatePaint: () => {
      searchPaint = null;
    },
    onSuspend: () => {
      search.suspend();
      setSearchPad(false);
    },
    onResume: () => search.resume(),
    onRefresh: () => search.refresh(),
    onReset: () => search.reset(),
    onCleanup: () => {
      search.suspend();
      clearSearchHighlights();
    },
  });

  const isActiveRow = createKeyMatcher(activeSearchKey);
  return {
    search,
    barRef: (el: HTMLElement) => {
      barEl = el;
    },
    isActiveRow,
  };
}
