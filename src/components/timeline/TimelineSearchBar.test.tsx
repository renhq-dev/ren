import { flush as flushSync, createRoot, createSignal, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindOverlay } from "../../lib/interaction/overlay";
import { clearSearchHighlights, paintSearchHighlights } from "../../lib/timeline/searchHighlight";
import { SEARCH_DEBOUNCE_MS, type TimelineSearch } from "../../lib/timeline/timelineSearch";
import { stubMatchMedia } from "../../test/domStubs";
import { TimelineSearchBar } from "./TimelineSearchBar";
import { measureTopOverlaysBottom } from "../../lib/timeline/timelineEffects";
import { createTimelineSearchView } from "./timelineSearchView";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

function fakeSearch(): TimelineSearch {
  const [query, setQuery] = createSignal("");
  const [state, setState] = createSignal<ReturnType<TimelineSearch["state"]>>({ phase: "idle" });
  return {
    query,
    setQuery,
    state,
    step: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(() => setState({ phase: "idle" })),
    resume: vi.fn(),
    suspend: vi.fn(),
    refresh: vi.fn(),
    refreshLive: vi.fn(),
    reconcile: vi.fn(),
  };
}

function TestTransientMenu(props: { onClose: () => void }) {
  bindOverlay({
    modal: false,
    contains: () => false,
    onClose: () => props.onClose(),
  });
  return <div data-test-menu="" />;
}

describe("TimelineSearchBar overlay persistence and focus return", () => {
  it("stays open when a transient popover opens above it and closes top-first on Escape", async () => {
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const [open, setOpen] = createSignal(true);
    const [menuOpen, setMenuOpen] = createSignal(false);
    const search = fakeSearch();
    dispose = render(
      () => (
        <>
          <TimelineSearchBar
            open={open()}
            motion="none"
            search={search}
            onClose={() => setOpen(false)}
            barRef={() => {}}
          />
          <Show when={menuOpen()}>
            <TestTransientMenu onClose={() => setMenuOpen(false)} />
          </Show>
        </>
      ),
      document.body,
    );

    await frame();
    const searchEl = document.querySelector("search");
    expect(searchEl).not.toBeNull();
    expect(searchEl?.getAttribute("role")).toBeNull();
    expect(searchEl?.getAttribute("aria-label")).toBe("Search this thread");
    setMenuOpen(true);
    flushSync();
    expect(document.querySelector("search")).not.toBeNull();
    expect(document.querySelector("[data-test-menu]")).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(document.querySelector("[data-test-menu]")).toBeNull();
    expect(document.querySelector("search")).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(document.querySelector("search")).toBeNull();
  });

  it("returns focus to visible opener directly, falls back to timeline region when opener scrolled offscreen, and does not steal external focus", async () => {
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      const main = document.createElement("main");
      const scroll = document.createElement("div");
      scroll.tabIndex = 0;
      scroll.setAttribute("role", "region");
      scroll.setAttribute("aria-label", "Thread messages");
      scroll.setAttribute("data-timeline-scroll", "");
      vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));

      const opener = document.createElement("button");
      opener.textContent = "Message button";
      let openerRect = new DOMRect(40, 120, 100, 32);
      vi.spyOn(opener, "getBoundingClientRect").mockImplementation(() => openerRect);

      const outside = document.createElement("button");
      outside.textContent = "Composer button";

      const barHost = document.createElement("div");
      scroll.append(opener);
      main.append(barHost, scroll, outside);
      document.body.append(main);

      const [open, setOpen] = createSignal(false);
      const search = fakeSearch();
      dispose = render(
        () => (
          <TimelineSearchBar
            open={open()}
            motion="none"
            search={search}
            onClose={() => setOpen(false)}
            barRef={() => {}}
            scrollEl={() => scroll}
            bottomInset={() => 80}
          />
        ),
        barHost,
      );

      opener.focus();
      setOpen(true);
      flushSync();
      await frame();
      expect(document.activeElement?.tagName).toBe("INPUT");

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flushSync();
      expect(document.activeElement).toBe(opener);

      opener.focus();
      setOpen(true);
      flushSync();
      await frame();
      openerRect = new DOMRect(40, -240, 100, 32);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flushSync();
      expect(document.activeElement).toBe(scroll);

      const jumpBtn = document.createElement("button");
      jumpBtn.setAttribute("data-timeline-jump", "");
      vi.spyOn(jumpBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(382, 460, 36, 36));
      main.append(jumpBtn);
      openerRect = new DOMRect(360, 470, 80, 32);
      opener.focus();
      setOpen(true);
      flushSync();
      await frame();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flushSync();
      expect(document.activeElement).toBe(scroll);

      openerRect = new DOMRect(40, 470, 100, 32);
      opener.focus();
      setOpen(true);
      flushSync();
      await frame();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flushSync();
      expect(document.activeElement).toBe(opener);
      jumpBtn.remove();

      openerRect = new DOMRect(40, 120, 100, 32);
      opener.focus();
      setOpen(true);
      flushSync();
      await frame();
      outside.focus();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flushSync();
      expect(document.activeElement).toBe(outside);
    } finally {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
    }
  });

  it("accounts for overlaid FloatingNotice height in measureTopOverlaysBottom", () => {
    const main = document.createElement("main");
    const scroll = document.createElement("div");
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 800, 600));
    const notice = document.createElement("div");
    notice.setAttribute("data-floating-notice", "");
    vi.spyOn(notice, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 300, 44));
    main.append(notice, scroll);
    document.body.append(main);

    expect(measureTopOverlaysBottom(scroll)).toBe(104);
    notice.setAttribute("inert", "");
    expect(measureTopOverlaysBottom(scroll)).toBe(40);

    const globalHost = document.createElement("div");
    globalHost.setAttribute("data-global-notices", "");
    const globalNotice = document.createElement("div");
    globalNotice.setAttribute("data-floating-notice", "");
    vi.spyOn(globalNotice, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 300, 48));
    const transientWrap = document.createElement("div");
    transientWrap.setAttribute("data-transient-notice", "");
    const transientNotice = document.createElement("div");
    transientNotice.setAttribute("data-floating-notice", "");
    vi.spyOn(transientNotice, "getBoundingClientRect").mockReturnValue(
      new DOMRect(40, 120, 180, 40),
    );
    transientWrap.append(transientNotice);
    globalHost.append(globalNotice, transientWrap);
    document.body.append(globalHost);

    expect(measureTopOverlaysBottom(scroll)).toBe(108);
    globalNotice.setAttribute("inert", "");
    expect(measureTopOverlaysBottom(scroll)).toBe(40);
  });

  it("exposes search error reasons in accessible status text and returns focus to the input on Retry", async () => {
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const [query, setQuery] = createSignal("needle");
    const [state, setState] = createSignal<ReturnType<TimelineSearch["state"]>>({
      phase: "search-error",
      error: "Connection lost. " + "Retry later. ".repeat(80),
    });
    const retry = vi.fn(() => {
      setState({ phase: "searching", results: null, active: null });
    });
    const search: TimelineSearch = {
      query,
      setQuery,
      state,
      step: vi.fn(),
      retry,
      reset: vi.fn(),
      resume: vi.fn(),
      suspend: vi.fn(),
      refresh: vi.fn(),
      refreshLive: vi.fn(),
      reconcile: vi.fn(),
    };

    dispose = render(
      () => (
        <TimelineSearchBar
          open
          motion="none"
          search={search}
          onClose={() => {}}
          barRef={() => {}}
        />
      ),
      document.body,
    );

    const status = document.querySelector<HTMLElement>('[role="status"]')!;
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]')!;
    const retryBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Retry",
    )!;

    expect(status.textContent).toContain("Search failed");
    expect(status.textContent).toContain("Connection lost");
    expect(status.textContent).toContain("Retry later.");
    expect(status.getAttribute("data-tooltip-overflow")).toBe("true");
    expect(status.dataset.tooltip).not.toContain("Connection lost");
    expect(status.dataset.tooltipDetail).toBe("Connection lost");
    expect(retryBtn.hasAttribute("data-tooltip")).toBe(false);
    setState({ phase: "search-error", error: "a".repeat(400) });
    flushSync();
    expect(status.dataset.tooltipDetail!.length).toBeLessThanOrEqual(120);
    expect(input.getAttribute("aria-describedby")).toBe(status.id);
    expect(retryBtn.getAttribute("aria-describedby")).toBe(status.id);

    retryBtn.focus();
    retryBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    expect(retry).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(search.step).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
});

class FakeHighlight extends Set<AbstractRange> {
  constructor(...initial: AbstractRange[]) {
    super(initial);
  }
}

function stubCssHighlights() {
  const map = new Map<string, FakeHighlight>();
  let constructs = 0;
  class TrackedHighlight extends FakeHighlight {
    constructor(...initial: AbstractRange[]) {
      super(...initial);
      constructs++;
    }
  }
  const setSpy = vi.spyOn(map, "set");
  vi.stubGlobal("Highlight", TrackedHighlight);
  vi.stubGlobal("CSS", {
    escape: (v: string) => v,
    highlights: map,
  });
  return {
    map,
    setSpy,
    constructs: () => constructs,
  };
}

describe("paintSearchHighlights and timelineSearchView efficiency", () => {
  afterEach(() => {
    clearSearchHighlights();
    vi.useRealTimers();
  });

  it("mutates Highlight sets in place when active moves within unchanged ranges and rebuilds on new ranges or clear", () => {
    const { map, setSpy, constructs } = stubCssHighlights();
    const p = document.createElement("p");
    p.textContent = "one two three four";
    document.body.append(p);
    const makeRange = (start: number, end: number) => {
      const r = document.createRange();
      r.setStart(p.firstChild!, start);
      r.setEnd(p.firstChild!, end);
      return r;
    };
    const [r1, r2, r3, external] = [
      makeRange(0, 3),
      makeRange(4, 7),
      makeRange(8, 13),
      makeRange(14, 18),
    ];
    const ranges = [r1, r2, r3];

    paintSearchHighlights(ranges, r1);
    const matchH = map.get("ren-search")!;
    const activeH = map.get("ren-search-active")!;
    expect(constructs()).toBe(2);
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect([...matchH]).toEqual([r2, r3]);
    expect([...activeH]).toEqual([r1]);

    paintSearchHighlights(ranges, r1);
    expect(constructs()).toBe(2);
    expect(setSpy).toHaveBeenCalledTimes(2);

    paintSearchHighlights(ranges, r2);
    expect(constructs()).toBe(2);
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(map.get("ren-search")).toBe(matchH);
    expect(map.get("ren-search-active")).toBe(activeH);
    expect(matchH.has(r1)).toBe(true);
    expect(matchH.has(r2)).toBe(false);
    expect(matchH.has(r3)).toBe(true);
    expect([...activeH]).toEqual([r2]);

    paintSearchHighlights(ranges, external);
    expect(matchH.has(r2)).toBe(true);
    expect(matchH.has(external)).toBe(false);
    expect([...activeH]).toEqual([external]);

    paintSearchHighlights(ranges, undefined);
    expect(matchH.has(external)).toBe(false);
    expect(matchH.size).toBe(3);
    expect(activeH.size).toBe(0);

    paintSearchHighlights(ranges, r3);
    expect(matchH.has(r3)).toBe(false);
    expect(matchH.size).toBe(2);
    expect([...activeH]).toEqual([r3]);

    const nextRanges = [r1, r2, r3];
    paintSearchHighlights(nextRanges, r1);
    expect(constructs()).toBe(4);
    expect(setSpy).toHaveBeenCalledTimes(4);
    expect(map.get("ren-search")).not.toBe(matchH);

    clearSearchHighlights();
    expect(map.size).toBe(0);
    paintSearchHighlights(nextRanges, r1);
    expect(constructs()).toBe(6);
  });

  it("keeps Highlight sets intact across match steps and measures overlays once when search pad does not change", async () => {
    vi.useFakeTimers();
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const { map, setSpy, constructs } = stubCssHighlights();

    const main = document.createElement("main");
    const scrollEl = document.createElement("div");
    const columnEl = document.createElement("div");
    const barEl = document.createElement("div");
    const overlay = document.createElement("div");
    overlay.setAttribute("data-floating-notice", "");

    const row1 = document.createElement("div");
    row1.dataset.timelineKey = "m1";
    const text1 = document.createElement("p");
    text1.setAttribute("data-search-text", "");
    text1.textContent = "anchor first and anchor second";
    row1.append(text1);

    const row2 = document.createElement("div");
    row2.dataset.timelineKey = "m2";
    const text2 = document.createElement("p");
    text2.setAttribute("data-search-text", "");
    text2.textContent = "anchor third";
    row2.append(text2);

    columnEl.append(row1, row2);
    scrollEl.append(columnEl);
    main.append(barEl, overlay, scrollEl);
    document.body.append(main);

    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const barRectSpy = vi
      .spyOn(barEl, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 400, 40));
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 400, 20));
    vi.spyOn(row1, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 120, 600, 40));
    vi.spyOn(row2, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 900, 600, 40));

    let nextRangeRect = new DOMRect(0, 900, 60, 20);
    const origRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => nextRangeRect,
    });
    try {
      const holdOffset = vi.fn((update: () => void) => {
        update();
        nextRangeRect = new DOMRect(0, 200, 60, 20);
      });
      const revealedTops: Array<number | null> = [];
      const revealTop = vi.fn((resolveTop: () => number | null) => {
        revealedTops.push(resolveTop());
      });

      const open = () => true;
      let view!: ReturnType<typeof createTimelineSearchView>;
      dispose = createRoot((d) => {
        view = createTimelineSearchView({
          scrollEl: () => scrollEl,
          columnEl: () => columnEl,
          items: () => [
            { key: "m1", type: "assistant_message", text: "", epoch: "e1", seqStart: 1, seqEnd: 1 },
            { key: "m2", type: "assistant_message", text: "", epoch: "e1", seqStart: 2, seqEnd: 2 },
          ],
          blocks: () => [],
          historyVersion: () => "v1",
          threadId: () => "t1",
          open,
          bottomInset: () => 0,
          search: async () => ({
            requestId: "r",
            agentId: "t1",
            epoch: "e1",
            locations: [
              { seq: 1, role: "assistant", count: 2 },
              { seq: 2, role: "assistant", count: 1 },
            ],
            nextCursor: null,
            error: null,
          }),
          session: { ensureLoaded: () => true },
          anchor: {
            holdOffset,
            revealTop,
            cancelReveal: vi.fn(),
          },
        });
        view.barRef(barEl);
        return d;
      });

      flushSync();
      view.search.setQuery("anchor");
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);

      const initialConstructs = constructs();
      const initialSets = setSpy.mock.calls.length;
      const matchH = map.get("ren-search")!;
      expect(matchH.size).toBe(2);
      expect(map.get("ren-search-active")?.size).toBe(1);

      barRectSpy.mockClear();
      holdOffset.mockClear();
      revealedTops.length = 0;
      nextRangeRect = new DOMRect(0, 900, 60, 20);
      view.search.step(1);
      flushSync();

      expect(constructs()).toBe(initialConstructs);
      expect(setSpy).toHaveBeenCalledTimes(initialSets);
      expect(barRectSpy).toHaveBeenCalledTimes(1);
      expect(holdOffset).not.toHaveBeenCalled();
      expect(revealedTops).toHaveLength(1);
      expect(revealedTops[0]).toBeGreaterThan(0);

      barRectSpy.mockClear();
      holdOffset.mockClear();
      revealedTops.length = 0;
      nextRangeRect = new DOMRect(0, 10, 60, 20);
      view.search.step(1);
      flushSync();

      expect(constructs()).toBe(initialConstructs);
      expect(setSpy).toHaveBeenCalledTimes(initialSets);
      expect(holdOffset).toHaveBeenCalledTimes(1);
      expect(scrollEl.hasAttribute("data-search-pad")).toBe(true);
      expect(barRectSpy).toHaveBeenCalledTimes(2);

      barRectSpy.mockClear();
      holdOffset.mockClear();
      nextRangeRect = new DOMRect(0, 10, 60, 20);
      view.search.step(1);
      flushSync();

      expect(holdOffset).not.toHaveBeenCalled();
      expect(barRectSpy).toHaveBeenCalledTimes(1);

      const row1QuerySpy = vi.spyOn(row1, "querySelectorAll");
      const row2QuerySpy = vi.spyOn(row2, "querySelectorAll");
      view.search.step(1);
      flushSync();
      view.search.step(-1);
      flushSync();
      expect(row1QuerySpy).not.toHaveBeenCalled();
      expect(row2QuerySpy).not.toHaveBeenCalled();

      view.search.setQuery("first");
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
      expect(row1QuerySpy).toHaveBeenCalledTimes(1);

      row1QuerySpy.mockClear();
      text1.textContent = "first updated and first again";
      await Promise.resolve();
      view.search.step(1);
      flushSync();
      expect(row1QuerySpy).toHaveBeenCalledTimes(1);
    } finally {
      if (origRangeRect) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", origRangeRect);
      } else {
        delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
      }
    }
  });
});
