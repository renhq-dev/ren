import { createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { createEnterPhase, createPresence, PRESENCE_EXIT_MS } from "../motion/presence";
import type { TimelineItem } from "./timeline";

export const SEARCH_DEBOUNCE_MS = 200;
export const SEARCH_LIVE_REFRESH_MS = 1000;
const SEARCH_MAX_PAGES = 20;

type SearchPage = Awaited<ReturnType<RoutedRenDaemonClient["searchThreadTimeline"]>>;

export interface SearchLocation {
  seq: number;
  role: "user" | "assistant";
  count: number;
}

export interface SearchMatch {
  seq: number;
  occurrence: number;
}

export interface SearchResults {
  query: string;
  epoch: string;
  locations: readonly SearchLocation[];
  truncated: boolean;
}

type SearchState =
  | { phase: "idle" }
  | { phase: "searching"; results: SearchResults | null; active: SearchMatch | null }
  | { phase: "loading"; results: SearchResults; active: SearchMatch }
  | { phase: "ready"; results: SearchResults; active: SearchMatch | null }
  | { phase: "search-error"; error: string }
  | { phase: "load-error"; results: SearchResults; active: SearchMatch; error: string };

interface TextPoint {
  chunk: number;
  offset: number;
}

interface TextMatch {
  start: TextPoint;
  end: TextPoint;
}

interface SearchView {
  anchorSeq: () => number | null;
  ensureLoaded: (
    location: SearchLocation,
    epoch: string,
    isCurrent: () => boolean,
  ) => boolean | Promise<boolean>;
  measure: (
    location: SearchLocation,
    results: SearchResults,
  ) => { count: number; scrollTo: (occurrence: number) => void };
  stopScroll: () => void;
}

interface TimelineSearchOptions {
  threadId: () => string | null;
  search: (threadId: string, query: string, cursor: number | undefined) => Promise<SearchPage>;
  view: SearchView;
}

const IDLE: SearchState = { phase: "idle" };

const ROLE_ITEM_TYPE = { user: "user_message", assistant: "assistant_message" } as const;

function compileRegExp(source: string, flags: string): RegExp | null {
  try {
    const pattern = new RegExp(source, flags);
    pattern.test("");
    pattern.lastIndex = 0;
    return pattern;
  } catch {
    return null;
  }
}

export function buildSearchPattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const source = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return compileRegExp(source, "giu");
}

function validCount(count: number | undefined): number {
  const value = count ?? 1;
  if (!Number.isFinite(value)) return 0;
  const floored = Math.floor(value);
  return floored > 0 ? floored : 0;
}

export function findTextMatches(chunks: readonly string[], pattern: RegExp): TextMatch[] {
  if (chunks.length === 0) return [];
  const re = pattern.global ? pattern : compileRegExp(pattern.source, `${pattern.flags}g`);
  if (!re) return [];
  re.lastIndex = 0;
  const matches: TextMatch[] = [];
  let chunk = 0;
  let chunkStart = 0;
  const locate = (at: number, isEnd: boolean): TextPoint => {
    while (chunk < chunks.length - 1) {
      const len = chunks[chunk]?.length ?? 0;
      if (!(isEnd ? at > chunkStart + len : at >= chunkStart + len)) break;
      chunkStart += len;
      chunk++;
    }
    return { chunk, offset: at - chunkStart };
  };
  try {
    const text = chunks.length === 1 ? (chunks[0] ?? "") : chunks.join("");
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (match[0].length === 0) {
        if (re.lastIndex >= text.length) break;
        re.lastIndex += re.unicode && (text.codePointAt(re.lastIndex) ?? 0) > 0xffff ? 2 : 1;
        continue;
      }
      const start = locate(match.index, false);
      matches.push({ start, end: locate(match.index + match[0].length, true) });
    }
  } catch {
    return [];
  } finally {
    re.lastIndex = 0;
  }
  return matches;
}

export async function collectSearchResults(
  query: string,
  fetchPage: (cursor: number | undefined) => Promise<SearchPage>,
  isCurrent: () => boolean,
  maxPages = SEARCH_MAX_PAGES,
): Promise<SearchResults | null> {
  const locations: SearchLocation[] = [];
  let epoch = "";
  let cursor: number | undefined;
  for (let page = 0; page < maxPages; page++) {
    const next = await fetchPage(cursor);
    if (!isCurrent()) return null;
    if (page > 0 && next.epoch !== epoch) throw new Error(t("timeline.search.historyChanged"));
    epoch = next.epoch;
    for (const { seq, seqStart, role, count } of next.locations) {
      const resolvedCount = validCount(count);
      if (resolvedCount <= 0) continue;
      locations.push({ seq: seqStart ?? seq, role, count: resolvedCount });
    }
    if (
      next.nextCursor === null ||
      !Number.isFinite(next.nextCursor) ||
      next.nextCursor <= (cursor ?? -1)
    ) {
      return { query, epoch, locations, truncated: false };
    }
    cursor = next.nextCursor;
  }
  return { query, epoch, locations, truncated: true };
}

export function findLocationItem(
  items: readonly TimelineItem[],
  epoch: string,
  { seq, role }: Pick<SearchLocation, "seq" | "role">,
): TimelineItem | undefined {
  return items.find(
    (item) =>
      item.type === ROLE_ITEM_TYPE[role] &&
      (!item.epoch || item.epoch === epoch) &&
      item.seqStart !== undefined &&
      item.seqStart <= seq &&
      seq <= (item.seqEnd ?? item.seqStart),
  );
}

export function createLocationItemIndex(
  items: readonly TimelineItem[],
  epoch: string,
): (location: Pick<SearchLocation, "seq" | "role">) => TimelineItem | undefined {
  const build = (type: string) => {
    const exact = new Map<number, TimelineItem>();
    const list: TimelineItem[] = [];
    let orderedDisjoint = true;
    let prevEnd = Number.NEGATIVE_INFINITY;
    for (const item of items) {
      if (
        item.type !== type ||
        (item.epoch && item.epoch !== epoch) ||
        item.seqStart === undefined
      ) {
        continue;
      }
      const start = item.seqStart;
      const end = item.seqEnd ?? start;
      if (end < start) continue;
      if (!exact.has(start)) exact.set(start, item);
      if (start <= prevEnd) orderedDisjoint = false;
      prevEnd = Math.max(prevEnd, end);
      list.push(item);
    }
    return (seq: number): TimelineItem | undefined => {
      if (orderedDisjoint) {
        const direct = exact.get(seq);
        if (direct) return direct;
        let lo = 0;
        let hi = list.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const item = list[mid];
          if (item?.seqStart === undefined) break;
          const start = item.seqStart;
          const end = item.seqEnd ?? start;
          if (seq < start) hi = mid - 1;
          else if (seq > end) lo = mid + 1;
          else return item;
        }
        return undefined;
      }
      return list.find(
        (item) =>
          item.seqStart !== undefined &&
          item.seqStart <= seq &&
          seq <= (item.seqEnd ?? item.seqStart),
      );
    };
  };
  const byRole = {
    user: build(ROLE_ITEM_TYPE.user),
    assistant: build(ROLE_ITEM_TYPE.assistant),
  };
  return ({ seq, role }) => byRole[role](seq);
}

export function nearestMatch(
  locations: readonly SearchLocation[],
  anchorSeq: number | null,
): SearchMatch | null {
  const valid = locations.filter(({ count }) => validCount(count) > 0);
  const location =
    (anchorSeq === null ? undefined : valid.find(({ seq }) => seq >= anchorSeq)) ?? valid.at(-1);
  return location ? { seq: location.seq, occurrence: 0 } : null;
}

export function retainMatch(
  locations: readonly SearchLocation[],
  active: SearchMatch | null,
): SearchMatch | null {
  if (!active) return null;
  const location = locations.find(({ seq, count }) => seq === active.seq && validCount(count) > 0);
  if (!location) return nearestMatch(locations, active.seq);
  const occurrence = Number.isFinite(active.occurrence) ? Math.floor(active.occurrence) : 0;
  return {
    seq: active.seq,
    occurrence: Math.max(0, Math.min(occurrence, validCount(location.count) - 1)),
  };
}

export function retryStep(
  locations: readonly SearchLocation[],
  target: SearchMatch,
  delta: 1 | -1,
  wasLast: boolean,
): SearchMatch | null {
  const valid = locations.filter(({ count }) => validCount(count) > 0);
  const kept = valid.find(({ seq }) => seq === target.seq);
  const location =
    kept ??
    (delta > 0
      ? (valid.find(({ seq }) => seq > target.seq) ?? valid[0])
      : (valid.findLast(({ seq }) => seq < target.seq) ?? valid.at(-1)));
  if (!location) return null;
  const last = validCount(location.count) - 1;
  if (delta < 0 && (!kept || wasLast)) return { seq: location.seq, occurrence: last };
  const occ = Number.isFinite(target.occurrence) ? Math.floor(target.occurrence) : 0;
  return { seq: location.seq, occurrence: kept ? Math.max(0, Math.min(occ, last)) : 0 };
}

export function stepMatch(
  locations: readonly SearchLocation[],
  active: SearchMatch,
  delta: 1 | -1,
): SearchMatch | null {
  const valid = locations.filter(({ count }) => validCount(count) > 0);
  const index = valid.findIndex(({ seq }) => seq === active.seq);
  if (index < 0) return nearestMatch(valid, active.seq);
  const current = valid[index];
  if (!current) return null;
  const currentCount = validCount(current.count);
  const occurrence = active.occurrence + delta;
  if (occurrence >= 0 && occurrence < currentCount) {
    return { seq: active.seq, occurrence };
  }
  const next = valid[(index + delta + valid.length) % valid.length];
  if (!next) return null;
  return { seq: next.seq, occurrence: delta > 0 ? 0 : validCount(next.count) - 1 };
}

export function applyRenderedCounts(
  locations: readonly SearchLocation[],
  counts: ReadonlyMap<number, number>,
): readonly SearchLocation[] {
  const next = locations.flatMap((location) => {
    const raw = counts.get(location.seq);
    const count = validCount(raw === undefined ? location.count : raw);
    if (count <= 0) return [];
    return [count === location.count ? location : { ...location, count }];
  });
  return next.length === locations.length && next.every((location, i) => location === locations[i])
    ? locations
    : next;
}

export function isSearchError(state: SearchState): boolean {
  return state.phase === "search-error" || state.phase === "load-error";
}

export function searchResultsOf(state: SearchState): SearchResults | null {
  return state.phase === "idle" || state.phase === "search-error" ? null : state.results;
}

export function searchActiveOf(state: SearchState): SearchMatch | null {
  return state.phase === "idle" || state.phase === "search-error" ? null : state.active;
}

export function canRetrySearch(state: SearchState): boolean {
  return state.phase === "search-error";
}

export function formatMatchStatus(state: SearchState): string {
  switch (state.phase) {
    case "idle":
    case "searching":
      return "";
    case "search-error":
      return t("timeline.search.searchFailed");
    case "load-error":
      return t("timeline.search.couldNotLoadMatch");
    case "loading":
    case "ready": {
      const { results, active } = state;
      if (!active) return t("timeline.search.noMatches");
      let total = 0;
      let position = 0;
      for (const { seq, count } of results.locations) {
        if (seq === active.seq) position = total + active.occurrence + 1;
        total += count;
      }
      return results.truncated
        ? t("timeline.search.matchPositionMore", { position, total })
        : t("timeline.search.matchPosition", { position, total });
    }
  }
}

export function resolveRevealTop(
  match: { top: number; bottom: number },
  viewport: { top: number; bottom: number },
  scrollTop: number,
): number | null {
  if (match.top >= viewport.top && match.bottom <= viewport.bottom) return null;
  const free = Math.max(0, viewport.bottom - viewport.top - (match.bottom - match.top));
  return Math.round(scrollTop + match.top - viewport.top - free * 0.35);
}

export function createTimelineSearch({ threadId, search, view }: TimelineSearchOptions) {
  const [query, setQuerySignal] = createSignal("");
  const [state, setState] = createSignal<SearchState>(IDLE);
  let runId = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let requested = "";
  let historyVersion = 0;
  let searchedVersion = 0;
  let liveVersion = 0;
  let searchedLive = 0;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let fetchingRun = 0;
  let suspended = false;
  let pending: { anchorSeq: number | null; step?: 1 | -1 } | null = null;

  const beginSearching = () =>
    setState((prev) => ({
      phase: "searching",
      results: prev.phase === "idle" || prev.phase === "search-error" ? null : prev.results,
      active: prev.phase === "idle" || prev.phase === "search-error" ? null : prev.active,
    }));

  const invalidate = () => {
    clearTimeout(timer);
    runId++;
  };

  const cancel = () => {
    invalidate();
    clearTimeout(liveTimer);
    liveTimer = undefined;
    view.stopScroll();
  };

  const reset = () => {
    cancel();
    requested = "";
    pending = null;

    setQuerySignal("");
    setState(IDLE);
  };

  const beginRun = () => {
    invalidate();
    const id = runId;
    const forThread = untrack(threadId);
    return { forThread, isCurrent: () => id === runId && untrack(threadId) === forThread };
  };

  const reveal = async (
    found: SearchResults,
    from: SearchMatch | null,
    delta: 1 | -1,
    isCurrent: () => boolean,
  ) => {
    const counts = new Map<number, number>();
    const total = found.locations.length;
    let index = found.locations.findIndex(({ seq }) => seq === from?.seq);
    let occurrence = from?.occurrence ?? 0;
    let remaining = total;
    const currentResults = () => {
      if (counts.size === 0) return found;
      const locations = applyRenderedCounts(found.locations, counts);
      return locations === found.locations ? found : { ...found, locations };
    };
    while (index >= 0 && remaining > 0) {
      const location = found.locations[index];
      if (!location) break;
      const { seq } = location;
      const ready = view.ensureLoaded(location, found.epoch, isCurrent);
      if (ready !== true) {
        const active = { seq, occurrence };
        const loadingResults = currentResults();
        setState({ phase: "loading", results: loadingResults, active });
        const loaded = await ready;
        if (!isCurrent()) return;
        if (!loaded) {
          const error = t("timeline.search.matchLoadFailed");
          setState({ phase: "load-error", results: loadingResults, active, error });
          return;
        }
      }
      const { count, scrollTo } = view.measure(location, found);
      counts.set(seq, count);
      if (count > 0) {
        const fromEnd = delta < 0 && occurrence === location.count - 1;
        const settled = fromEnd ? count - 1 : Math.min(occurrence, count - 1);
        pending = null;
        setState({
          phase: "ready",
          results: currentResults(),
          active: { seq, occurrence: settled },
        });
        scrollTo(settled);
        return;
      }
      remaining--;
      if (remaining === 0) break;
      index = (index + delta + total) % total;
      const nextLoc = found.locations[index];
      occurrence = delta > 0 ? 0 : (nextLoc?.count ?? 1) - 1;
    }
    pending = null;
    setState({ phase: "ready", results: currentResults(), active: null });
  };

  const scheduleLiveRefresh = () => {
    if (suspended || untrack(state).phase === "idle") return;
    liveTimer ??= setTimeout(() => {
      liveTimer = undefined;
      const isStale = searchedLive !== liveVersion && fetchingRun !== runId;
      if (isStale && untrack(state).phase === "ready") void run(true);
    }, SEARCH_LIVE_REFRESH_MS);
  };

  const catchUp = async (isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    if (searchedVersion !== historyVersion) await run(untrack(state).phase === "ready");
    else if (searchedLive !== liveVersion) scheduleLiveRefresh();
  };

  const run = async (refreshing: boolean): Promise<void> => {
    const { forThread, isCurrent } = beginRun();
    const text = requested;
    if (!forThread || !text) {
      setState(IDLE);
      return;
    }
    const version = historyVersion;
    const live = liveVersion;
    const before = untrack(state);
    fetchingRun = runId;
    if (!refreshing) beginSearching();
    let results: SearchResults | null;
    try {
      results = await collectSearchResults(
        text,
        (cursor) => search(forThread, text, cursor),
        isCurrent,
      );
    } catch (err) {
      if (!isCurrent()) return;
      fetchingRun = 0;
      if (version !== historyVersion) {
        await run(refreshing);
        return;
      }
      pending = null;
      setState({ phase: "search-error", error: errorText(err) });
      return;
    }
    if (!results || !isCurrent()) return;
    fetchingRun = 0;
    if (version !== historyVersion) {
      await run(refreshing);
      return;
    }
    searchedVersion = version;
    searchedLive = live;
    const { locations } = results;
    const latest = untrack(state);
    const latestActive =
      latest.phase === "idle" || latest.phase === "search-error" ? null : latest.active;
    const beforeActive =
      before.phase === "idle" || before.phase === "search-error" ? null : before.active;
    const beforeResults =
      before.phase === "idle" || before.phase === "search-error" ? null : before.results;
    const current = (refreshing && latestActive) || beforeActive;
    const previous = beforeResults?.locations.find(({ seq }) => seq === current?.seq);
    if (refreshing) {
      let nextResults = results;
      let nextLocations = locations;
      const candidate = nextLocations.find(({ seq }) => seq === current?.seq);
      if (candidate) {
        const { count } = view.measure(candidate, nextResults);
        if (count > 0) {
          nextLocations = applyRenderedCounts(nextLocations, new Map([[candidate.seq, count]]));
          if (nextLocations !== nextResults.locations) {
            nextResults = { ...nextResults, locations: nextLocations };
          }
        }
      }
      const active = current
        ? retainMatch(nextLocations, current)
        : nearestMatch(nextLocations, view.anchorSeq());
      setState({ phase: "ready", results: nextResults, active });
    } else {
      pending ??= { anchorSeq: current?.seq ?? view.anchorSeq() };
      const { anchorSeq, step } = pending;
      const wasLast = current?.occurrence === (previous?.count ?? 0) - 1;
      const from =
        step && current
          ? retryStep(locations, current, step, wasLast)
          : nearestMatch(locations, anchorSeq);
      await reveal(results, from, step ?? 1, isCurrent);
    }
    await catchUp(isCurrent);
  };

  const refresh = () => {
    if (suspended) return;
    historyVersion++;
    const { phase } = untrack(state);
    if (phase !== "idle" && phase !== "searching") void run(phase === "ready");
  };

  return {
    query,
    state,
    reset,
    suspend() {
      suspended = true;
      if (untrack(state).phase === "ready") cancel();
      else reset();
    },
    resume() {
      suspended = false;
      refresh();
    },
    setQuery(next: string) {
      setQuerySignal(next);
      const text = next.trim().replace(/\s+/g, " ");
      if (text === requested) return;
      requested = text;
      if (pending) pending = { anchorSeq: pending.anchorSeq };
      cancel();
      if (!text) {
        pending = null;
        setState(IDLE);
        return;
      }
      beginSearching();
      timer = setTimeout(() => void run(false), SEARCH_DEBOUNCE_MS);
    },
    retry() {
      if (canRetrySearch(untrack(state))) void run(false);
    },
    step(delta: 1 | -1) {
      const current = untrack(state);
      if (current.phase === "search-error") {
        void run(false);
        return;
      }
      if (current.phase === "idle" || current.phase === "searching" || !current.active) return;
      const { results, active } = current;
      const { isCurrent } = beginRun();
      const next = stepMatch(results.locations, active, delta);
      pending = next && { anchorSeq: next.seq, step: delta };
      void reveal(results, next, delta, isCurrent).then(() => catchUp(isCurrent));
    },
    refresh,
    refreshLive() {
      liveVersion++;
      scheduleLiveRefresh();
    },
    reconcile(counts: ReadonlyMap<number, number>, onResult?: (next: SearchResults) => void): void {
      const current = untrack(state);
      if (current.phase !== "ready") return;
      const { results, active } = current;
      const locations = applyRenderedCounts(results.locations, counts);
      if (locations === results.locations) {
        onResult?.(results);
        return;
      }
      const nextResults = { ...results, locations };
      setState({
        phase: "ready",
        results: nextResults,
        active: retainMatch(locations, active),
      });
      onResult?.(nextResults);
    },
  };
}

export type TimelineSearch = ReturnType<typeof createTimelineSearch>;

export function createSearchBarPresence(
  open: Accessor<boolean>,
  search: Pick<TimelineSearch, "query" | "state">,
  instant?: Accessor<boolean>,
) {
  const presence = createPresence(open, () => (instant?.() ? 0 : PRESENCE_EXIT_MS));
  const entered = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => !presence.animated() || Boolean(instant?.()),
  });
  const query = createMemo<string>((prev = untrack(search.query)) =>
    open() ? search.query() : prev,
  );
  const state = createMemo<SearchState>((prev = untrack(search.state)) =>
    open() ? search.state() : prev,
  );
  return {
    mounted: presence.mounted,
    exiting: presence.exiting,
    animated: presence.animated,
    entered,
    query,
    state,
  };
}
