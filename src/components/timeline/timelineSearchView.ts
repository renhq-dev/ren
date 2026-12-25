import { createEffect, createSelector, createSignal, on, onCleanup, untrack } from "solid-js";
import { prefersReducedMotion } from "../../lib/platform/media";
import {
  clearSearchHighlights,
  findRowRanges,
  paintSearchHighlights,
} from "../../lib/timeline/searchHighlight";
import type { TimelineItem } from "../../lib/timeline/timeline";
import {
  buildSearchPattern,
  createTimelineSearch,
  findLocationItem,
  resolveRevealTop,
} from "../../lib/timeline/timelineSearch";
import type { TimelineSession } from "../../lib/timeline/timelineSession";
import type { TimelineBlock } from "../../lib/timeline/turns";

const SEARCH_MAX_RANGES = 4000;
const SEARCH_REPAINT_MS = 120;
const SEARCH_REVEAL_GAP_PX = 16;
const TOP_OVERLAY_SELECTOR =
  "[data-worktree-setup]:not([inert]), [data-floating-notice]:not([inert])";

export function measureTopOverlaysBottom(
  scrollEl: HTMLElement,
  options?: { barEl?: HTMLElement | undefined; exclude?: HTMLElement | undefined },
): number {
  const scrollRect = scrollEl.getBoundingClientRect();
  let covered = scrollRect.top;
  const { barEl, exclude } = options ?? {};
  if (barEl && barEl !== exclude) {
    const barRect = barEl.getBoundingClientRect();
    if (barRect.height > 0) covered = Math.max(covered, barRect.bottom);
  }
  const scope = scrollEl.closest("main") ?? scrollEl.parentElement;
  if (!scope) return covered;
  for (const el of scope.querySelectorAll<HTMLElement>(TOP_OVERLAY_SELECTOR)) {
    if (
      el === exclude ||
      exclude?.contains(el) ||
      el.closest("[data-worktree-setup-inline], [data-offstage], [inert]")
    ) {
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

type TimelineSearch = ReturnType<typeof createTimelineSearch>;
type SearchResults = NonNullable<ReturnType<TimelineSearch["state"]>["results"]>;

interface TimelineSearchViewOptions {
  scrollEl: () => HTMLDivElement;
  columnEl: () => HTMLDivElement;
  items: () => readonly TimelineItem[];
  blocks: () => readonly TimelineBlock[];
  historyVersion: () => string;
  threadId: () => string | null;
  open: () => boolean;
  bottomInset: () => number;
  search: Parameters<typeof createTimelineSearch>[0]["search"];
  session: Pick<TimelineSession, "ensureLoaded">;
  anchor: {
    holdOffset: (update: () => void) => void;
    revealTop: (resolveTop: () => number | null, smooth: boolean) => void;
    cancelReveal: () => void;
  };
}

export function createTimelineSearchView(options: TimelineSearchViewOptions) {
  const { session, anchor } = options;
  const [activeSearchKey, setActiveSearchKey] = createSignal<string>();
  let barEl: HTMLDivElement | undefined;
  let searchPaint: { results: unknown; ranges: Map<number, Range[]> } | null = null;
  let repaintTimer = 0;

  const rowFor = (key: string) =>
    options.columnEl().querySelector(`[data-timeline-key="${CSS.escape(key)}"]`);

  const setSearchPad = (padded: boolean) => {
    const scrollEl = options.scrollEl();
    if (scrollEl.hasAttribute("data-search-pad") === padded) return;
    anchor.holdOffset(() => scrollEl.toggleAttribute("data-search-pad", padded));
  };

  const searchViewport = () => {
    const { bottom } = options.scrollEl().getBoundingClientRect();
    const top = measureTopOverlaysBottom(options.scrollEl(), { barEl });
    return {
      top: top + SEARCH_REVEAL_GAP_PX,
      bottom: bottom - options.bottomInset() - SEARCH_REVEAL_GAP_PX,
    };
  };

  const scrollToRange = (range: Range) => {
    const resolveTop = () =>
      range.collapsed
        ? null
        : resolveRevealTop(
            range.getBoundingClientRect(),
            searchViewport(),
            options.scrollEl().scrollTop,
          );
    if ((resolveTop() ?? 0) < 0) setSearchPad(true);
    anchor.revealTop(resolveTop, !prefersReducedMotion());
  };

  const search = createTimelineSearch({
    threadId: options.threadId,
    search: options.search,
    view: {
      anchorSeq: () => {
        const { top } = searchViewport();
        for (const row of options.columnEl().querySelectorAll<HTMLElement>("[data-timeline-key]")) {
          if (row.getBoundingClientRect().bottom <= top) continue;
          const item = options.items().find(({ key }) => key === row.dataset.timelineKey);
          if (item?.seqStart !== undefined) return item.seqStart;
        }
        return null;
      },
      ensureLoaded: session.ensureLoaded,
      measure: (location, { query, epoch }) => {
        const pattern = buildSearchPattern(query);
        const item = findLocationItem(options.items(), epoch, location);
        const row = item && rowFor(item.key);
        const ranges = pattern && row ? findRowRanges(row, pattern) : [];
        return {
          count: ranges.length,
          scrollTo: (occurrence) => scrollToRange(ranges[occurrence]),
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
    const pattern = buildSearchPattern(query);
    if (!pattern) return ranges;
    const messages = options.items().filter(({ type }) => type.endsWith("_message"));
    const rows = new Map(
      Array.from(options.columnEl().querySelectorAll<HTMLElement>("[data-timeline-key]"), (row) => [
        row.dataset.timelineKey,
        row,
      ]),
    );
    const activeIndex = locations.findIndex(({ seq }) => seq === activeSeq);
    const nearestFirst = locations
      .map((location, index) => ({ location, distance: Math.abs(index - activeIndex) }))
      .slice()
      .sort((a, b) => a.distance - b.distance);
    let total = 0;
    for (const { location } of nearestFirst) {
      if (total >= SEARCH_MAX_RANGES) break;
      const row = rows.get(findLocationItem(messages, epoch, location)?.key);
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
      searchPaint = { results: untrack(search.state).results, ranges };
    }
    const current = untrack(search.state).active;
    const range = current ? searchPaint.ranges.get(current.seq)?.[current.occurrence] : undefined;
    const node = range?.startContainer;
    const el = node instanceof HTMLElement ? node : node?.parentElement;
    setActiveSearchKey(el?.closest<HTMLElement>("[data-timeline-key]")?.dataset.timelineKey);
    paintSearchHighlights(Array.from(searchPaint.ranges.values()).flat(), range);
  };

  const scheduleRepaint = () => {
    repaintTimer ||= window.setTimeout(() => {
      repaintTimer = 0;
      searchPaint = null;
      untrack(paintSearch);
    }, SEARCH_REPAINT_MS);
  };

  createEffect(on([search.state, options.open], paintSearch));
  createEffect(() => {
    if (!options.open()) {
      search.suspend();
      setSearchPad(false);
      return;
    }
    untrack(() => search.resume());
    createEffect(on(options.blocks, scheduleRepaint, { defer: true }));
    const observer = new MutationObserver((records) => {
      const inText = records.some(({ target }) => {
        const el = target instanceof Element ? target : target.parentElement;
        return el?.closest("[data-search-text]");
      });
      if (inText) scheduleRepaint();
    });
    observer.observe(options.columnEl(), { childList: true, characterData: true, subtree: true });
    onCleanup(() => {
      observer.disconnect();
      window.clearTimeout(repaintTimer);
      repaintTimer = 0;
    });
  });
  createEffect(on(options.historyVersion, () => search.refresh(), { defer: true }));
  createEffect(on(options.threadId, () => search.reset(), { defer: true }));
  onCleanup(() => {
    search.suspend();
    clearSearchHighlights();
  });

  const isActiveRow = createSelector(activeSearchKey);
  return {
    search,
    barRef: (el: HTMLDivElement) => {
      barEl = el;
    },
    isActiveRow,
  };
}
