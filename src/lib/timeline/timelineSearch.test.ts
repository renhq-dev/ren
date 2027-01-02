import { makeToolItem } from "../../test/builders";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEffect, createRoot, createSignal, flush as flushSync } from "solid-js";
import { PRESENCE_EXIT_MS } from "../motion/presence";
import type { TimelineItem } from "./timeline";
import {
  applyRenderedCounts,
  buildSearchPattern,
  canRetrySearch,
  collectSearchResults,
  createLocationItemIndex,
  createSearchBarPresence,
  createTimelineSearch,
  findLocationItem,
  findTextMatches,
  formatMatchStatus,
  nearestMatch,
  resolveRevealTop,
  retainMatch,
  retryStep,
  searchActiveOf,
  searchResultsOf,
  SEARCH_DEBOUNCE_MS,
  SEARCH_LIVE_REFRESH_MS,
  stepMatch,
  type SearchLocation,
  type SearchMatch,
} from "./timelineSearch";
import { must } from "../../test/assert";

const at = (seq: number, count = 1, role: SearchLocation["role"] = "assistant") => ({
  seq,
  role,
  count,
});
const page = (
  locations: { seq: number; role: "user" | "assistant"; count?: number }[],
  nextCursor: number | null = null,
  epoch = "e1",
) => ({
  requestId: "r",
  agentId: "a",
  epoch,
  locations,
  nextCursor,
  error: null,
});
const item = (
  key: string,
  type: "assistant_message" | "user_message" | "tool_call",
  seqStart?: number,
  seqEnd = seqStart,
  epoch = "e1",
): TimelineItem => ({
  ...(type === "tool_call" ? makeToolItem(key) : { type, text: key }),
  key,
  epoch,
  ...(seqStart !== undefined ? { seqStart } : {}),
  ...(seqEnd !== undefined ? { seqEnd } : {}),
});

describe("search helpers", () => {
  it("builds literal whitespace-flexible patterns and matches across text chunks", () => {
    expect(buildSearchPattern("  \n ")).toBeNull();
    const find = (chunks: string[], query: string) =>
      findTextMatches(chunks, buildSearchPattern(query)!).map(({ start, end }) => [
        start.chunk,
        start.offset,
        end.chunk,
        end.offset,
      ]);
    expect(find(["Deploy deploy"], "deploy")).toHaveLength(2);
    expect(find(["cost $5 [x]"], "$5 [x]")).toEqual([[0, 5, 0, 11]]);
    expect(find(["open\n  the door"], " open the ")).toEqual([[0, 0, 0, 10]]);
    expect(find(["say ", "hel", "lo", " there"], "hello")).toEqual([[1, 0, 2, 2]]);
  });

  it("collects paginated search results, caps truncation, stops on stalled cursor, and rejects epoch changes", async () => {
    const pages = [page([{ seq: 1, role: "user" }], 1), page([at(9, 4)])];
    expect(
      await collectSearchResults(
        "x",
        async () => pages.shift()!,
        () => true,
      ),
    ).toEqual({
      query: "x",
      epoch: "e1",
      locations: [at(1, 1, "user"), at(9, 4)],
      truncated: false,
    });
    expect(
      (
        await collectSearchResults(
          "x",
          async (c = 0) => page([at(c + 1)], c + 1),
          () => true,
          3,
        )
      )?.truncated,
    ).toBe(true);
    const stalled = vi.fn(async () => page([at(5)], 5));
    expect((await collectSearchResults("x", stalled, () => true))?.truncated).toBe(false);
    expect(stalled).toHaveBeenCalledTimes(2);
    expect(
      await collectSearchResults(
        "x",
        async () => page([at(1)], 1),
        () => false,
      ),
    ).toBeNull();
    const mismatch = [page([at(1)], 1), page([at(2)], null, "e2")];
    await expect(
      collectSearchResults(
        "x",
        async () => mismatch.shift()!,
        () => true,
      ),
    ).rejects.toThrow("History changed");
  });

  it("finds a location's row by role, epoch, and position, including a steered reply's", () => {
    const rows = [
      item("a", "assistant_message", 1, 3),
      item("reply", "assistant_message", 4, 9),
      item("steer", "user_message", 6),
      item("call:1", "tool_call", 2, 9),
    ];
    expect(findLocationItem(rows, "e1", at(4))?.key).toBe("reply");
    expect(findLocationItem(rows, "e1", at(9))?.key).toBe("reply");
    expect(findLocationItem(rows, "e1", at(6, 1, "user"))?.key).toBe("steer");
    expect(findLocationItem(rows, "e1", at(12))).toBeUndefined();
    expect(
      findLocationItem([item("old", "user_message", 3, 3, "e0")], "e1", at(3, 1, "user")),
    ).toBeUndefined();

    const indexed = createLocationItemIndex(rows, "e1");
    expect(indexed(at(4))?.key).toBe("reply");
    expect(indexed(at(9))?.key).toBe("reply");
    expect(indexed(at(6, 1, "user"))?.key).toBe("steer");
    expect(indexed(at(12))).toBeUndefined();
    expect(
      createLocationItemIndex([item("old", "user_message", 3, 3, "e0")], "e1")(at(3, 1, "user")),
    ).toBeUndefined();

    const overlapping = [
      item("first", "assistant_message", 1, 5),
      item("second", "assistant_message", 3, 4),
    ];
    expect(createLocationItemIndex(overlapping, "e1")(at(3))?.key).toBe("first");
  });

  it("addresses matches by the row that stays put while a message grows", async () => {
    const steered = {
      ...page([]),
      locations: [
        { seq: 9, seqStart: 4, role: "assistant" as const, count: 2 },
        { seq: 6, seqStart: 6, role: "user" as const, count: 1 },
      ],
    };
    expect(
      (
        await collectSearchResults(
          "x",
          async () => steered,
          () => true,
        )
      )?.locations,
    ).toEqual([at(4, 2), at(6, 1, "user")]);
  });

  it("handles match navigation, retention, retries, rendered count updates, status labels, and reveal math", () => {
    const locations = [at(1, 2), at(5, 1), at(9, 3)];
    expect(nearestMatch(locations, 4)).toEqual({ seq: 5, occurrence: 0 });
    expect(nearestMatch(locations, null)).toEqual({ seq: 9, occurrence: 0 });
    expect(stepMatch(locations, { seq: 9, occurrence: 2 }, 1)).toEqual({ seq: 1, occurrence: 0 });
    expect(stepMatch(locations, { seq: 1, occurrence: 0 }, -1)).toEqual({ seq: 9, occurrence: 2 });
    expect(retainMatch([at(9, 1)], { seq: 9, occurrence: 2 })).toEqual({ seq: 9, occurrence: 0 });
    expect(retainMatch([at(9, 1, "user"), at(14, 5)], { seq: 8, occurrence: 2 })).toEqual({
      seq: 9,
      occurrence: 0,
    });
    expect(retryStep([at(1), at(9, 5)], { seq: 9, occurrence: 2 }, -1, true)).toEqual({
      seq: 9,
      occurrence: 4,
    });
    expect(retryStep([at(1, 2), at(12, 3)], { seq: 9, occurrence: 2 }, -1, true)).toEqual({
      seq: 1,
      occurrence: 1,
    });
    expect(
      applyRenderedCounts(
        locations,
        new Map([
          [1, 4],
          [5, 0],
        ]),
      ),
    ).toEqual([at(1, 4), at(9, 3)]);
    expect(applyRenderedCounts(locations, new Map([[9, 3]]))).toBe(locations);

    const results = { query: "x", epoch: "e1", locations: [at(1, 2), at(5, 10)], truncated: true };
    expect(
      formatMatchStatus({
        phase: "ready",
        results,
        active: { seq: 5, occurrence: 0 },
      }),
    ).toBe("3 of 12+");
    expect(formatMatchStatus({ phase: "ready", results, active: null })).toBe("No matches");
    expect(
      formatMatchStatus({
        phase: "load-error",
        results,
        active: { seq: 5, occurrence: 0 },
        error: "",
      }),
    ).toBe("Couldn't load match");
    expect(formatMatchStatus({ phase: "search-error", error: "" })).toBe("Search failed");

    const viewport = { top: 100, bottom: 500 };
    expect(resolveRevealTop({ top: 100, bottom: 120 }, viewport, 50)).toBeNull();
    expect(resolveRevealTop({ top: 900, bottom: 920 }, viewport, 50)).toBe(717);
    expect(resolveRevealTop({ top: 600, bottom: 1200 }, viewport, 0)).toBe(500);
  });
});

describe("createTimelineSearch", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);

  function setup(initial = [at(1, 2), at(5, 1), at(9, 1)]) {
    let agentId: string | null = "a";
    let anchor: number | null = 9;
    let locations = initial;
    const rendered = new Map<number, number>();
    const loads: { seq: number; isCurrent: () => boolean; finish: (ok: boolean) => void }[] = [];
    const unloaded = new Set<number>();
    const scrolled: SearchMatch[] = [];
    const stopScroll = vi.fn();
    const request = vi.fn(async (_threadId: string, _query: string, _cursor?: number) =>
      page(locations),
    );
    const search = createTimelineSearch({
      threadId: () => agentId,
      search: request,
      view: {
        anchorSeq: () => anchor,
        ensureLoaded: ({ seq }, _epoch, isCurrent) =>
          unloaded.has(seq)
            ? new Promise((finish) => loads.push({ seq, isCurrent, finish }))
            : true,
        measure: ({ seq, count }) => ({
          count: rendered.get(seq) ?? count,
          scrollTo: (occurrence) => void scrolled.push({ seq, occurrence }),
        }),
        stopScroll,
      },
    });
    const type = async (query: string) => {
      search.setQuery(query);
      flushSync();
      await settle();
    };
    return {
      search,
      request,
      rendered,
      unloaded,
      loads,
      scrolled,
      stopScroll,
      type,
      status: () => formatMatchStatus(search.state()),
      setAgent: (next: string | null) => (agentId = next),
      setAnchor: (next: number | null) => (anchor = next),
      setLocations: (next: SearchLocation[]) => (locations = next),
    };
  }

  it("debounces typing, skips whitespace-only changes, and ignores stale/cleared/other-thread replies", async () => {
    const { search, request, scrolled, type, status } = setup();
    search.setQuery("de");
    flushSync();
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    search.setQuery("dep");
    flushSync();
    await settle();
    await type(" dep ");
    expect([request.mock.calls.length, scrolled[0], status()]).toEqual([
      1,
      { seq: 9, occurrence: 0 },
      "4 of 4",
    ]);

    const answers: ((value: ReturnType<typeof page>) => void)[] = [];
    request.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    await type("old");
    await type("new");
    must(answers[1])(page([at(5)]));
    await settle();
    must(answers[0])(page([at(1)]));
    await settle();
    expect(searchResultsOf(search.state())).toMatchObject({ query: "new", locations: [at(5)] });

    const other = setup();
    const otherAns: ((value: ReturnType<typeof page>) => void)[] = [];
    other.request.mockImplementation(() => new Promise((resolve) => otherAns.push(resolve)));
    await other.type("gone");
    other.setAgent("b");
    must(otherAns[0])(page([at(1)]));
    await settle();
    expect(searchResultsOf(other.search.state())).toBeNull();
  });

  it("handles unloaded match cancellation, load errors, and rendered count updates", async () => {
    const { search, unloaded, loads, scrolled, rendered, type, status } = setup();
    await type("x");
    unloaded.add(1).add(5);
    search.step(-1);
    flushSync();
    search.step(-1);
    flushSync();
    expect(loads.map(({ seq, isCurrent }) => [seq, isCurrent()])).toEqual([
      [5, false],
      [1, true],
    ]);
    rendered.set(1, 4).set(5, 0);
    must(loads[0]).finish(false);
    must(loads[1]).finish(true);
    await settle();
    expect([scrolled.at(-1), status()]).toEqual([{ seq: 1, occurrence: 3 }, "4 of 6"]);

    const disposed = createRoot((d) => {
      createEffect(search.state, () =>
        search.reconcile(
          new Map([
            [1, 2],
            [5, 0],
            [9, 0],
          ]),
        ),
      );
      return d;
    });
    flushSync();
    expect(status()).toBe("2 of 2");
    disposed();
  });

  it("refreshes live streaming in one search per interval, follows grown messages, suspends/resumes, and retries failed search", async () => {
    const { search, request, scrolled, stopScroll, setLocations, type, status } = setup([]);
    await type("x");
    expect(status()).toBe("No matches");
    setLocations([at(9, 3)]);
    for (let i = 0; i < 10; i++) search.refreshLive();
    await vi.advanceTimersByTimeAsync(SEARCH_LIVE_REFRESH_MS);
    expect([request.mock.calls.length, status(), scrolled.length]).toEqual([2, "1 of 3", 0]);

    search.step(1);
    setLocations([at(9, 5)]);
    search.refreshLive();
    await vi.advanceTimersByTimeAsync(SEARCH_LIVE_REFRESH_MS);
    expect([searchActiveOf(search.state()), status()]).toEqual([
      { seq: 9, occurrence: 1 },
      "2 of 5",
    ]);

    stopScroll.mockClear();
    search.suspend();
    expect(stopScroll).toHaveBeenCalledOnce();
    search.refresh();
    await vi.advanceTimersByTimeAsync(SEARCH_LIVE_REFRESH_MS);
    expect(request).toHaveBeenCalledTimes(3);
    search.resume();
    await settle();
    expect(request).toHaveBeenCalledTimes(4);

    request.mockRejectedValueOnce(new Error("Disconnected"));
    await type("fail");
    expect([status(), canRetrySearch(search.state())]).toEqual(["Search failed", true]);
    search.retry();
    await settle();
    expect([status(), canRetrySearch(search.state())]).toEqual(["1 of 5", false]);
  });

  it("holds refresh/load invariants when history overtakes an in-flight search or step", async () => {
    const { search, unloaded, loads, scrolled, setAnchor, setLocations, type, status } = setup([
      at(1, 3),
      at(9, 1),
    ]);
    setAnchor(4);
    unloaded.add(1);
    await type("x");
    search.step(-1);
    flushSync();
    setLocations([at(1, 4), at(9, 1), at(14, 1)]);
    search.refresh();
    await settle();
    expect(must(loads[0]).isCurrent()).toBe(false);
    loads.at(-1)!.finish(true);
    await settle();
    expect([scrolled.at(-1), status()]).toEqual([{ seq: 1, occurrence: 3 }, "4 of 6"]);
  });

  it("prunes large runs of unmatched locations in linear time while preserving wrap order", async () => {
    const locations = Array.from({ length: 4000 }, (_, i) => at(i + 1, 1));
    const { search, rendered, scrolled, setAnchor, status } = setup(locations);
    setAnchor(2000);
    for (let seq = 1; seq <= 4000; seq++) rendered.set(seq, 0);
    rendered.set(500, 2);

    search.setQuery("needle");
    flushSync();
    await settle();
    expect([scrolled.at(-1), status(), searchResultsOf(search.state())?.locations.length]).toEqual([
      { seq: 500, occurrence: 0 },
      "1 of 1,501",
      1500,
    ]);

    rendered.set(500, 0);
    search.step(-1);
    flushSync();
    await settle();
    expect([
      search.state().phase,
      searchActiveOf(search.state()),
      searchResultsOf(search.state())?.locations,
    ]).toEqual(["ready", null, []]);
  });
});

describe("createSearchBarPresence", () => {
  let dispose = () => {};
  let frames = new Map<number, () => void>();
  const flushFrames = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((run) => run());
  };

  beforeEach(() => {
    vi.useFakeTimers();
    frames = new Map();
    let next = 0;
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
      frames.set(++next, run);
      return next;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
  });
  afterEach(() => {
    dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("holds last query/status across exit and reopens cleanly mid-exit", async () => {
    const [open, setOpen] = createSignal(false);
    const search = createTimelineSearch({
      threadId: () => "a",
      search: async () => page([at(1, 2), at(5, 2)]),
      view: {
        anchorSeq: () => 5,
        ensureLoaded: () => true,
        measure: ({ count }) => ({ count, scrollTo: () => {} }),
        stopScroll: () => {},
      },
    });
    const bar = createRoot((d) => {
      dispose = d;
      return createSearchBarPresence(open, search);
    });
    setOpen(true);
    flushSync();
    flushFrames();
    flushFrames();
    search.setQuery("hello");
    flushSync();
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    setOpen(false);
    flushSync();
    search.reset();
    expect([bar.mounted(), bar.exiting(), bar.query(), formatMatchStatus(bar.state())]).toEqual([
      true,
      true,
      "hello",
      "3 of 4",
    ]);

    vi.advanceTimersByTime(Math.floor(PRESENCE_EXIT_MS / 2));
    setOpen(true);
    flushSync();
    expect([bar.mounted(), bar.exiting(), bar.entered(), bar.query()]).toEqual([
      true,
      false,
      true,
      "",
    ]);
  });

  it("mounts entered immediately and exits in 0ms when instant is true", () => {
    const [open, setOpen] = createSignal(false);
    const search = createTimelineSearch({
      threadId: () => "a",
      search: async () => page([]),
      view: {
        anchorSeq: () => null,
        ensureLoaded: () => true,
        measure: () => ({ count: 0, scrollTo: () => {} }),
        stopScroll: () => {},
      },
    });
    const bar = createRoot((d) => {
      dispose = d;
      return createSearchBarPresence(open, search, () => true);
    });
    setOpen(true);
    flushSync();
    expect([bar.mounted(), bar.entered(), bar.exiting()]).toEqual([true, true, false]);
    setOpen(false);
    flushSync();
    expect([bar.mounted(), bar.entered(), bar.exiting()]).toEqual([false, false, false]);
  });

  it("handles huge queries, non-global/zero-length regexes, stale lastIndex, and fractional/non-positive counts", async () => {
    const hugeQuery = "a".repeat(40_000);
    expect(buildSearchPattern(hugeQuery)).toBeNull();
    expect(findTextMatches(["a", hugeQuery], new RegExp(hugeQuery, "giu"))).toEqual([]);
    expect(findTextMatches(["hello", " world"], /world/i)).toEqual([
      { start: { chunk: 1, offset: 1 }, end: { chunk: 1, offset: 6 } },
    ]);
    const pat = buildSearchPattern("alpha")!;
    pat.lastIndex = 10;
    expect(findTextMatches(["alpha beta"], pat)).toEqual([
      { start: { chunk: 0, offset: 0 }, end: { chunk: 0, offset: 5 } },
    ]);
    expect(findTextMatches([], /(?:)/g)).toEqual([]);
    expect(findTextMatches(["abc"], /(?:)/g)).toEqual([]);
    expect(findTextMatches(["aba"], /a*/g)).toEqual([
      { start: { chunk: 0, offset: 0 }, end: { chunk: 0, offset: 1 } },
      { start: { chunk: 0, offset: 2 }, end: { chunk: 0, offset: 3 } },
    ]);

    expect(nearestMatch([{ seq: 1, role: "assistant", count: 0 }], 1)).toBeNull();
    expect(nearestMatch([{ seq: 1, role: "assistant", count: 0.5 }], 1)).toBeNull();
    expect(
      retainMatch([{ seq: 1, role: "assistant", count: 2 }], { seq: 1, occurrence: -3 }),
    ).toEqual({ seq: 1, occurrence: 0 });
    expect(
      retainMatch(
        [
          { seq: 1, role: "assistant", count: 0.5 },
          { seq: 2, role: "assistant", count: 2 },
        ],
        { seq: 1, occurrence: 0 },
      ),
    ).toEqual({ seq: 2, occurrence: 0 });

    const collected = await collectSearchResults(
      "q",
      async () => ({
        requestId: "r",
        agentId: "a",
        epoch: "e1",
        locations: [
          { seq: 1, role: "assistant" as const, count: 0 },
          { seq: 2, role: "assistant" as const, count: 0.5 },
          { seq: 3, role: "assistant" as const, count: 2.9 },
        ],
        nextCursor: Number.NaN,
        error: null,
      }),
      () => true,
    );
    expect(collected).toEqual({
      query: "q",
      epoch: "e1",
      locations: [{ seq: 3, role: "assistant", count: 2 }],
      truncated: false,
    });
  });
});
