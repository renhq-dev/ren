import { flush as flushSync, For, Show, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodePaneFindBar } from "./CodePaneFindBar";
import { stubMatchMedia } from "../../test/domStubs";
import { attachOverlay, bindDialogScrim } from "../../lib/interaction/overlay";
import { ownedRef } from "../../lib/ownedRef";
import {
  clearPaneHighlights,
  collectRowMatchRanges,
  createCodePaneFind,
  findPaneMatches,
  paintPaneHighlights,
  PANE_ACTIVE_HIGHLIGHT,
  PANE_MATCH_HIGHLIGHT,
  preparePaneLines,
} from "../../lib/timeline/codePaneFind";
import { clearSearchHighlights, paintSearchHighlights } from "../../lib/timeline/searchHighlight";
import { createVirtualLineScroller, LINE_HEIGHT_PX } from "../../lib/timeline/virtualLines";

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
  vi.stubGlobal("Highlight", TrackedHighlight);
  vi.stubGlobal("CSS", { escape: (v: string) => v, highlights: map });
  return { map, constructs: () => constructs };
}

function dispatchFindShortcut() {
  const isMac = /^(Mac|iPhone|iPad|iPod)/i.test(navigator.platform);
  const event = new KeyboardEvent("keydown", {
    key: "f",
    code: "KeyF",
    metaKey: isMac,
    ctrlKey: !isMac,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
}

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia((q) => q.includes("reduce"));
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  clearSearchHighlights();
  host.remove();
  vi.unstubAllGlobals();
});

describe("codePaneFind real DOM ranges and highlight isolation", () => {
  it("builds real DOM Ranges across token spans and inline diff marks without mutating DOM", () => {
    const row = document.createElement("div");
    const kw = document.createElement("span");
    kw.textContent = "const";
    const plain = document.createTextNode(" alpha");
    const mark = document.createElement("mark");
    mark.textContent = "Beta";
    const tail = document.createTextNode(" = 1;");
    row.append(kw, plain, mark, tail);
    host.append(row);

    const prepared = preparePaneLines(["const alphaBeta = 1;"]);
    const matches = findPaneMatches(prepared, "alphaBeta");
    const ranges: Range[] = [];
    const active = collectRowMatchRanges({
      firstChild: row.firstChild,
      matches,
      matchFrom: 0,
      matchTo: 1,
      activeIndex: 0,
      outRanges: ranges,
    });

    expect(ranges).toHaveLength(1);
    expect(active).toBe(ranges[0]);
    expect(active?.toString()).toBe("alphaBeta");
    expect(active?.startContainer).toBe(plain);
    expect(active?.startOffset).toBe(1);
    expect(active?.endContainer).toBe(mark.firstChild);
    expect(active?.endOffset).toBe(4);
    expect(row.querySelector("span")).toBe(kw);
    expect(row.querySelector("mark")).toBe(mark);
  });

  it("keeps pane highlights isolated from live timeline search repaints and supports nested pane stacking", () => {
    const { map, constructs } = stubCssHighlights();
    const p = document.createElement("p");
    p.textContent = "one two three four five";
    host.append(p);
    const textNode = p.firstChild;
    if (!textNode) throw new Error("missing text node");
    const mkRange = (start: number, end: number) => {
      const r = document.createRange();
      r.setStart(textNode, start);
      r.setEnd(textNode, end);
      return r;
    };

    const t1 = mkRange(0, 3);
    const t2 = mkRange(4, 7);
    const t3 = mkRange(8, 13);
    const p1 = mkRange(14, 18);
    const p2 = mkRange(19, 23);

    paintSearchHighlights([t1, t2], t1);

    const paneA = Symbol("pane-a");
    const paneB = Symbol("pane-b");
    const paneARanges = [p1, p2];
    paintPaneHighlights(paneA, paneARanges, p1);
    expect(map.get(PANE_ACTIVE_HIGHLIGHT)?.has(p1)).toBe(true);
    expect(map.get(PANE_MATCH_HIGHLIGHT)?.has(p2)).toBe(true);

    paintSearchHighlights([t1, t2, t3], t3);
    expect(map.get(PANE_ACTIVE_HIGHLIGHT)?.has(p1)).toBe(true);
    expect(map.get(PANE_MATCH_HIGHLIGHT)?.has(p2)).toBe(true);
    expect(map.get("ren-search-active")?.has(t3)).toBe(true);

    const beforeStep = constructs();
    paintPaneHighlights(paneA, paneARanges, p2);
    expect(constructs()).toBe(beforeStep);
    expect(map.get(PANE_ACTIVE_HIGHLIGHT)?.has(p2)).toBe(true);
    expect(map.get(PANE_MATCH_HIGHLIGHT)?.has(p1)).toBe(true);

    paintPaneHighlights(paneB, [t1], t1);
    expect(map.get(PANE_ACTIVE_HIGHLIGHT)?.has(t1)).toBe(true);
    clearPaneHighlights(paneB);
    expect(map.get(PANE_ACTIVE_HIGHLIGHT)?.has(p2)).toBe(true);

    clearPaneHighlights(paneA);
    expect(map.has(PANE_MATCH_HIGHLIGHT)).toBe(false);
    expect(map.has(PANE_ACTIVE_HIGHLIGHT)).toBe(false);
    expect(map.get("ren-search-active")?.has(t3)).toBe(true);
    expect(map.get("ren-search")?.has(t1)).toBe(true);
    expect(map.get("ren-search")?.has(t2)).toBe(true);
  });
});

describe("codePaneFind reveal atomicity, top-docking, and visible viewport painting", () => {
  it("reveals the refined match instead of a stale index and re-reveals a sole match on Enter after scrolling away", async () => {
    stubCssHighlights();
    const lines = Array.from({ length: 350 }, (_, i) => {
      if (i === 25) return "const item_a = 1;";
      if (i === 150) return "const item_b = 2;";
      if (i === 310) return "const item_b = 3;";
      if (i === 200) return "const unique_sole_hit = 4;";
      return `const filler_${i} = ${i};`;
    });

    let scrollerEl: HTMLDivElement | undefined;
    let rowsContainer: HTMLDivElement | undefined;
    let scrollTop = 0;

    dispose = render(() => {
      const find = createCodePaneFind({
        resetKey: () => "doc",
        lines: () => lines,
        scrollerEl: () => scrollerEl,
        virtualized: () => false,
        virtualWindow: () => null,
        rowOffset: (i) => ({ top: i * LINE_HEIGHT_PX, height: LINE_HEIGHT_PX }),
        scrollTo: (top) => {
          scrollTop = top;
          if (scrollerEl) scrollerEl.scrollTop = top;
        },
        rowElementAt: (i) => rowsContainer?.children[i] ?? null,
        rowContentFirstChild: (rowEl) => rowEl.firstChild,
      });

      return (
        <div>
          <CodePaneFindBar
            find={find}
            regionLabel="Search this file"
            inputLabel="Find in file"
            placeholder="Find in file…"
          />
          <div
            ref={(el) => {
              scrollerEl = el;
              Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
            }}
            role="region"
            aria-label="Test pane"
          >
            <div
              ref={(el) => {
                rowsContainer = el;
              }}
            >
              <For each={lines}>
                {(line, index) => (
                  <div
                    ref={(el) => {
                      Object.defineProperty(el, "offsetTop", {
                        value: index() * LINE_HEIGHT_PX,
                        configurable: true,
                      });
                      Object.defineProperty(el, "offsetHeight", {
                        value: LINE_HEIGHT_PX,
                        configurable: true,
                      });
                    }}
                  >
                    {line}
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      );
    }, host);
    flushSync();

    dispatchFindShortcut();
    flushSync();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Find in file"]');
    if (!input) throw new Error("missing input");
    const status = host.querySelector<HTMLElement>('search [role="status"]');
    if (!status) throw new Error("missing status");

    input.value = "item";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(status.textContent).toBe("1 of 3");

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(status.textContent).toBe("2 of 3");
    const scrollAt151 = scrollTop;
    expect(scrollAt151).toBeGreaterThan(2500);
    expect(scrollAt151).toBeLessThan(3100);

    input.value = "item_b";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(status.textContent).toBe("1 of 2");
    expect(scrollTop).toBeGreaterThan(2500);
    expect(scrollTop).toBeLessThan(3100);

    input.value = "unique_sole_hit";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(status.textContent).toBe("1 of 1");
    expect(scrollTop).toBeGreaterThan(3500);

    scrollTop = 0;
    if (scrollerEl) scrollerEl.scrollTop = 0;
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(scrollTop).toBeGreaterThan(3500);
  });

  it("docks the find bar to bottom when active match overlaps the top bar zone and returns to top on lower matches", async () => {
    stubCssHighlights();
    const lines = Array.from({ length: 30 }, (_, i) => {
      if (i === 0) return "const flushChunks = 1;";
      if (i === 15) return "const flushChunks = 2;";
      return `const line_${i} = ${i};`;
    });

    let scrollerEl: HTMLDivElement | undefined;
    let rowsContainer: HTMLDivElement | undefined;

    dispose = render(() => {
      const find = createCodePaneFind({
        resetKey: () => "short",
        lines: () => lines,
        scrollerEl: () => scrollerEl,
        virtualized: () => false,
        virtualWindow: () => null,
        rowOffset: (i) => ({ top: i * LINE_HEIGHT_PX, height: LINE_HEIGHT_PX }),
        scrollTo: (top) => {
          if (scrollerEl) scrollerEl.scrollTop = top;
        },
        rowElementAt: (i) => rowsContainer?.children[i] ?? null,
        rowContentFirstChild: (rowEl) => rowEl.firstChild,
      });

      return (
        <div>
          <CodePaneFindBar
            find={find}
            regionLabel="Search this diff"
            inputLabel="Find in diff"
            placeholder="Find in diff…"
          />
          <div
            ref={(el) => {
              scrollerEl = el;
              Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
            }}
            role="region"
            aria-label="Short pane"
          >
            <div
              ref={(el) => {
                rowsContainer = el;
              }}
            >
              <For each={lines}>
                {(line, index) => (
                  <div
                    ref={(el) => {
                      Object.defineProperty(el, "offsetTop", {
                        value: index() * LINE_HEIGHT_PX,
                        configurable: true,
                      });
                      Object.defineProperty(el, "offsetHeight", {
                        value: LINE_HEIGHT_PX,
                        configurable: true,
                      });
                    }}
                  >
                    {line}
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      );
    }, host);
    flushSync();

    dispatchFindShortcut();
    flushSync();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const searchEl = host.querySelector<HTMLElement>("search");
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Find in diff"]');
    if (!searchEl || !input) throw new Error("missing search bar");

    input.value = "flushChunks";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(searchEl.getAttribute("data-dock")).toBe("bottom");

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(searchEl.getAttribute("data-dock")).toBeNull();
  });

  it("paints visible viewport matches without overscan starvation and updates highlights when scrolling within a retained virtual window", async () => {
    const { map } = stubCssHighlights();
    const denseRow = "aa ".repeat(50).trim();
    const denseLines = Array.from({ length: 600 }, () => denseRow);
    const items = () => denseLines;

    dispose = render(() => {
      const virtual = createVirtualLineScroller({
        items,
        paddingTop: 0,
      });
      const find = createCodePaneFind({
        resetKey: () => "dense",
        lines: items,
        scrollerEl: virtual.element,
        virtualized: virtual.virtualized,
        virtualWindow: virtual.window,
        rowOffset: virtual.rowOffset,
        scrollTo: virtual.scrollTo,
        rowElementAt: (index) => {
          const win = untrack(virtual.window);
          if (!win) return null;
          return virtual.rowsElement()?.children[index - win.start] ?? null;
        },
        rowContentFirstChild: (rowEl) => rowEl.firstChild,
      });

      return (
        <div>
          <CodePaneFindBar
            find={find}
            regionLabel="Search this file"
            inputLabel="Find in file"
            placeholder="Find in file…"
          />
          <div
            ref={(el) => {
              Object.defineProperty(el, "clientHeight", { value: 200, configurable: true });
              virtual.ref(el);
            }}
            role="region"
            aria-label="Dense pane"
          >
            <Show when={virtual.window()}>
              {(win) => (
                <div style={{ height: `${win().totalHeightPx}px` }}>
                  <div ref={virtual.rowsRef}>
                    <For keyed={false} each={virtual.visibleItems()}>
                      {(line) => <div>{line()}</div>}
                    </For>
                  </div>
                </div>
              )}
            </Show>
          </div>
        </div>
      );
    }, host);
    flushSync();

    const scroller = host.querySelector<HTMLDivElement>('[role="region"]');
    if (!scroller) throw new Error("missing scroller");
    scroller.scrollTop = 100 * LINE_HEIGHT_PX;
    scroller.dispatchEvent(new Event("scroll"));
    flushSync();

    dispatchFindShortcut();
    flushSync();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Find in file"]');
    if (!input) throw new Error("missing input");
    input.value = "aa";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const visibleMatchSet = map.get(PANE_MATCH_HIGHLIGHT);
    const activeMatchSet = map.get(PANE_ACTIVE_HIGHLIGHT);
    expect(activeMatchSet?.size).toBe(1);
    expect(visibleMatchSet?.size).toBeGreaterThanOrEqual(500);
    expect(visibleMatchSet?.size).toBeLessThan(1000);

    const beforeScrollRanges = new Set(visibleMatchSet);
    scroller.scrollTop = 105 * LINE_HEIGHT_PX;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    flushSync();

    const afterScrollRanges = [...(map.get(PANE_MATCH_HIGHLIGHT) ?? [])];
    expect(afterScrollRanges.length).toBeGreaterThanOrEqual(500);
    expect(afterScrollRanges.some((r) => !beforeScrollRanges.has(r))).toBe(true);
  });

  it("restricts highlight ranges on a long single line to viewport-intersecting offsets for both horizontal and wrapped layouts", () => {
    const longJson = Array.from({ length: 5000 }, (_, i) => `{"id":${i},"v":1}`).join(",");
    const row = document.createElement("div");
    const sign = document.createElement("span");
    sign.textContent = "+ ";
    const textNode = document.createTextNode(longJson);
    row.append(sign, textNode);
    host.append(row);

    const prepared = preparePaneLines([longJson]);
    const matches = findPaneMatches(prepared, "1");
    expect(matches.count).toBeGreaterThan(7000);

    const origRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
    const charWidthPx = 8;
    const signWidthPx = 32;
    let scrollLeft = 0;
    let scrollTop = 0;
    let wrappedMode = false;
    let degenerateWidth = false;
    const colsPerWrappedLine = 48;

    Object.defineProperty(row, "getBoundingClientRect", {
      configurable: true,
      value: () =>
        new DOMRect(-scrollLeft, 40, signWidthPx + longJson.length * 2 * charWidthPx, 20),
    });
    Object.defineProperty(row, "scrollWidth", {
      configurable: true,
      value: signWidthPx + longJson.length * 2 * charWidthPx,
    });
    Object.defineProperty(sign, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(-scrollLeft, 40, signWidthPx, 20),
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        if (this.startContainer === row && this.endContainer === row) {
          const left = this.startOffset > 0 ? signWidthPx - scrollLeft : -scrollLeft;
          const width = (this.startOffset > 0 ? 0 : signWidthPx) + longJson.length * charWidthPx;
          return new DOMRect(left, 40, width, 16);
        }
        if (degenerateWidth) {
          return new DOMRect(signWidthPx - scrollLeft, 40, 0, 16);
        }
        if (!wrappedMode) {
          const x = signWidthPx + this.startOffset * charWidthPx - scrollLeft;
          const w = Math.max(1, this.endOffset - this.startOffset) * charWidthPx;
          return new DOMRect(x, 40, w, 20);
        }
        const line = Math.floor(this.startOffset / colsPerWrappedLine);
        const col = this.startOffset % colsPerWrappedLine;
        return new DOMRect(col * charWidthPx, line * 20 - scrollTop, charWidthPx, 20);
      },
    });

    try {
      const viewport = new DOMRect(0, 0, 390, 400);

      const horizRanges: Range[] = [];
      const activeOffscreenIndex = matches.count - 5;
      const activeHoriz = collectRowMatchRanges({
        firstChild: textNode,
        matches,
        matchFrom: 0,
        matchTo: matches.count,
        activeIndex: activeOffscreenIndex,
        outRanges: horizRanges,
        scrollerRect: viewport,
      });
      expect(horizRanges.length).toBeGreaterThan(1);
      expect(horizRanges.length).toBeLessThan(80);
      expect(activeHoriz?.startOffset).toBe(matches.starts[activeOffscreenIndex]);

      scrollLeft = 40_000;
      const scrolledHorizRanges: Range[] = [];
      collectRowMatchRanges({
        firstChild: textNode,
        matches,
        matchFrom: 0,
        matchTo: matches.count,
        activeIndex: activeOffscreenIndex,
        outRanges: scrolledHorizRanges,
        scrollerRect: viewport,
      });
      expect(scrolledHorizRanges.length).toBeGreaterThan(1);
      expect(scrolledHorizRanges.length).toBeLessThan(80);
      expect(scrolledHorizRanges[0]?.startOffset).toBeGreaterThan(4800);
      expect(scrolledHorizRanges[0]?.startOffset).toBeLessThan(5100);

      degenerateWidth = true;
      const fallbackRanges: Range[] = [];
      const activeFallback = collectRowMatchRanges({
        firstChild: textNode,
        matches,
        matchFrom: 0,
        matchTo: matches.count,
        activeIndex: activeOffscreenIndex,
        outRanges: fallbackRanges,
        scrollerRect: viewport,
      });
      expect(fallbackRanges.length).toBeGreaterThan(1);
      expect(fallbackRanges.length).toBeLessThan(80);
      expect(fallbackRanges[0]?.startOffset).toBeGreaterThan(4800);
      expect(fallbackRanges[0]?.startOffset).toBeLessThan(5100);
      expect(activeFallback?.startOffset).toBe(matches.starts[activeOffscreenIndex]);
      degenerateWidth = false;

      wrappedMode = true;
      scrollTop = 10_000;
      const wrappedRanges: Range[] = [];
      const activeWrapped = collectRowMatchRanges({
        firstChild: textNode,
        matches,
        matchFrom: 0,
        matchTo: matches.count,
        activeIndex: 0,
        outRanges: wrappedRanges,
        scrollerRect: viewport,
      });
      expect(wrappedRanges.length).toBeGreaterThan(10);
      expect(wrappedRanges.length).toBeLessThan(200);
      expect(activeWrapped?.startOffset).toBe(matches.starts[0]);
      expect(wrappedRanges[0]?.startOffset).toBeGreaterThan(20_000);
    } finally {
      if (origRangeRect) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", origRangeRect);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("reveals the last match on a shorter long row onscreen when a wider sibling row stretches the container", async () => {
    stubCssHighlights();
    const line1 = Array.from({ length: 5000 }, (_, i) => `{"id":${i},"v":1}`).join(",");
    const line2 = "x".repeat(line1.length * 2);
    const lines = [line1, line2];
    const charWidthPx = 8;
    const gutterWidthPx = 62;
    const viewportWidth = 390;
    const origRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

    let scrollerEl: HTMLDivElement | undefined;
    let rowsContainer: HTMLDivElement | undefined;

    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        const scrollLeft = scrollerEl?.scrollLeft ?? 0;
        if (
          this.startContainer instanceof HTMLElement &&
          this.endContainer === this.startContainer
        ) {
          const textLen = this.startContainer.textContent?.length ?? 0;
          return new DOMRect(gutterWidthPx - scrollLeft, 40, textLen * charWidthPx, 16);
        }
        return new DOMRect(gutterWidthPx - scrollLeft, 40, 0, 16);
      },
    });

    try {
      dispose = render(() => {
        const find = createCodePaneFind({
          resetKey: () => "unequal",
          lines: () => lines,
          scrollerEl: () => scrollerEl,
          virtualized: () => false,
          virtualWindow: () => null,
          rowOffset: (i) => ({ top: i * LINE_HEIGHT_PX, height: LINE_HEIGHT_PX }),
          scrollTo: (top) => {
            if (scrollerEl) scrollerEl.scrollTop = top;
          },
          rowElementAt: (i) => rowsContainer?.children[i] ?? null,
          rowContentFirstChild: (rowEl) => rowEl.lastElementChild?.firstChild ?? null,
        });

        return (
          <div>
            <CodePaneFindBar
              find={find}
              regionLabel="Search this file"
              inputLabel="Find in file"
              placeholder="Find in file…"
            />
            <div
              ref={(el) => {
                scrollerEl = el;
                Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
                Object.defineProperty(el, "clientWidth", {
                  value: viewportWidth,
                  configurable: true,
                });
                Object.defineProperty(el, "scrollWidth", {
                  value: gutterWidthPx + line2.length * charWidthPx,
                  configurable: true,
                });
                Object.defineProperty(el, "getBoundingClientRect", {
                  configurable: true,
                  value: () => new DOMRect(0, 0, viewportWidth, 400),
                });
              }}
              role="region"
              aria-label="Unequal rows pane"
            >
              <div
                ref={(el) => {
                  rowsContainer = el;
                }}
              >
                <For each={lines}>
                  {(line, index) => (
                    <div
                      ref={(el) => {
                        Object.defineProperty(el, "offsetTop", {
                          value: index() * LINE_HEIGHT_PX,
                          configurable: true,
                        });
                        Object.defineProperty(el, "offsetHeight", {
                          value: LINE_HEIGHT_PX,
                          configurable: true,
                        });
                      }}
                    >
                      <span>{index() + 1}</span>
                      <span
                        ref={(textEl) => {
                          Object.defineProperty(textEl, "getBoundingClientRect", {
                            configurable: true,
                            value: () =>
                              new DOMRect(
                                gutterWidthPx - (scrollerEl?.scrollLeft ?? 0),
                                40 + index() * LINE_HEIGHT_PX,
                                line2.length * charWidthPx,
                                LINE_HEIGHT_PX,
                              ),
                          });
                        }}
                      >
                        {line}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </div>
        );
      }, host);
      flushSync();

      dispatchFindShortcut();
      flushSync();
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));

      const input = host.querySelector<HTMLInputElement>('input[aria-label="Find in file"]');
      if (!input || !scrollerEl) throw new Error("missing input or scroller");

      input.value = "1";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();

      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      flushSync();

      const lastMatchOffset = line1.lastIndexOf("1");
      const lastMatchScreenX =
        gutterWidthPx + lastMatchOffset * charWidthPx - scrollerEl.scrollLeft;
      expect(lastMatchScreenX).toBeGreaterThanOrEqual(24);
      expect(lastMatchScreenX).toBeLessThanOrEqual(viewportWidth - 24);
    } finally {
      if (origRangeRect) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", origRangeRect);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("keeps in-pane clicks working with Find open and dismisses Find then modal on consecutive backdrop clicks", async () => {
    stubCssHighlights();
    const lines = ["const alpha = 1;", "const beta = 2;"];
    const onModalClose = vi.fn();
    const onPaneClick = vi.fn();
    let modalHost: HTMLDivElement | undefined;
    let scrollerEl: HTMLDivElement | undefined;
    let rowsContainer: HTMLDivElement | undefined;
    let scrimEl: HTMLDivElement | undefined;
    let paneBtn: HTMLButtonElement | undefined;
    let findOpen: (() => boolean) | undefined;
    let detachModal: (() => void) | undefined;

    try {
      dispose = render(() => {
        const scrimRef = ownedRef<HTMLDivElement>(bindDialogScrim());
        const find = createCodePaneFind({
          resetKey: () => "backdrop-test",
          lines: () => lines,
          scrollerEl: () => scrollerEl,
          virtualized: () => false,
          virtualWindow: () => null,
          rowOffset: (i) => ({ top: i * LINE_HEIGHT_PX, height: LINE_HEIGHT_PX }),
          scrollTo: (top) => {
            if (scrollerEl) scrollerEl.scrollTop = top;
          },
          rowElementAt: (i) => rowsContainer?.children[i] ?? null,
          rowContentFirstChild: (rowEl) => rowEl.firstChild,
        });
        findOpen = find.open;

        return (
          <>
            <div
              ref={(el) => {
                scrimEl = el;
                scrimRef(el);
              }}
              data-dialog-backdrop=""
            />
            <div
              ref={(el) => {
                modalHost = el;
              }}
              role="dialog"
              aria-label="Preview dialog"
            >
              <button
                type="button"
                ref={(el) => {
                  paneBtn = el;
                }}
                onClick={onPaneClick}
              >
                Toggle wrap
              </button>
              <CodePaneFindBar
                find={find}
                regionLabel="Search this file"
                inputLabel="Find in file"
                placeholder="Find in file…"
              />
              <div
                ref={(el) => {
                  scrollerEl = el;
                }}
                tabindex={0}
              >
                <div
                  ref={(el) => {
                    rowsContainer = el;
                  }}
                >
                  <For each={lines}>{(line) => <div>{line}</div>}</For>
                </div>
              </div>
            </div>
          </>
        );
      }, host);
      flushSync();

      detachModal = attachOverlay({
        modal: true,
        host: () => modalHost,
        panel: () => modalHost,
        backdrop: { sheet: () => false, motion: () => "none", progress: () => 1 },
        onClose: onModalClose,
      });
      flushSync();

      dispatchFindShortcut();
      flushSync();
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));

      expect(findOpen?.()).toBe(true);
      expect(host.querySelector('input[aria-label="Find in file"]')).not.toBeNull();
      if (!paneBtn || !scrimEl) throw new Error("missing pane button or scrim");

      paneBtn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      paneBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      flushSync();
      expect(onPaneClick).toHaveBeenCalledTimes(1);
      expect(findOpen?.()).toBe(true);
      expect(onModalClose).not.toHaveBeenCalled();

      scrimEl.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      scrimEl.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      flushSync();
      expect(findOpen?.()).toBe(false);
      expect(host.querySelector('input[aria-label="Find in file"]')).toBeNull();
      expect(onModalClose).not.toHaveBeenCalled();

      scrimEl.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      scrimEl.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      flushSync();
      expect(onModalClose).toHaveBeenCalledTimes(1);
      expect(onModalClose).toHaveBeenCalledWith("dismiss");
    } finally {
      detachModal?.();
    }
  });
});
