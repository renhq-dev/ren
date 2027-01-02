import { flush as flushSync, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFrames } from "../../test/domStubs";
import { runSeeded } from "../../test/prng";
import {
  buildRowOffsets,
  computeLineRangeScrollTop,
  computeUniformVirtualWindow,
  computeVirtualWindow,
  countTextLines,
  createVirtualLineScroller,
  DIFF_META_HEIGHT_PX,
  LINE_HEIGHT_PX,
  lineColumns,
  maxTextColumns,
  shouldVirtualizeLines,
  VIRTUAL_OVERSCAN_LINES,
} from "./virtualLines";
import { must } from "../../test/assert";

const evenOffsets = (count: number) =>
  buildRowOffsets(Array.from({ length: count }, () => LINE_HEIGHT_PX));

describe("shouldVirtualizeLines", () => {
  it("keeps files at or below 2500 lines non-virtualized and enables above 2500", () => {
    expect(shouldVirtualizeLines(0)).toBe(false);
    expect(shouldVirtualizeLines(1)).toBe(false);
    expect(shouldVirtualizeLines(2500)).toBe(false);
    expect(shouldVirtualizeLines(2501)).toBe(true);
    expect(shouldVirtualizeLines(5000)).toBe(true);
  });
});

describe("computeVirtualWindow", () => {
  it("handles an empty list", () => {
    expect(
      computeVirtualWindow({ offsets: evenOffsets(0), scrollTop: 0, viewportHeight: 600 }),
    ).toEqual({
      start: 0,
      end: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    });
  });

  it("computes exact slice and spacer heights across 301 and 5000 lines", () => {
    const top = computeVirtualWindow({
      offsets: evenOffsets(5000),
      scrollTop: 0,
      viewportHeight: 600,
    });
    expect(top).toEqual({
      start: 0,
      end: 30 + VIRTUAL_OVERSCAN_LINES,
      topSpacerPx: 0,
      bottomSpacerPx: (5000 - 70) * LINE_HEIGHT_PX,
      totalHeightPx: 5000 * LINE_HEIGHT_PX,
    });

    const mid = computeVirtualWindow({
      offsets: evenOffsets(5000),
      scrollTop: 412 * LINE_HEIGHT_PX,
      viewportHeight: 600,
    });
    expect(mid.start).toBe(412 - VIRTUAL_OVERSCAN_LINES);
    expect(mid.end).toBe(442 + VIRTUAL_OVERSCAN_LINES);
    expect(mid.topSpacerPx + (mid.end - mid.start) * LINE_HEIGHT_PX + mid.bottomSpacerPx).toBe(
      mid.totalHeightPx,
    );

    const end = computeVirtualWindow({
      offsets: evenOffsets(301),
      scrollTop: 301 * LINE_HEIGHT_PX - 600,
      viewportHeight: 600,
    });
    expect(end.end).toBe(301);
    expect(end.bottomSpacerPx).toBe(0);
    expect(end.topSpacerPx + (end.end - end.start) * LINE_HEIGHT_PX).toBe(301 * LINE_HEIGHT_PX);
  });

  it("clamps negative and past-end scroll offsets and renders initial overscan when viewportHeight is 0", () => {
    const neg = computeVirtualWindow({
      offsets: evenOffsets(500),
      scrollTop: -120,
      viewportHeight: 400,
    });
    expect(neg.start).toBe(0);
    expect(neg.topSpacerPx).toBe(0);

    const over = computeVirtualWindow({
      offsets: evenOffsets(500),
      scrollTop: 50_000,
      viewportHeight: 400,
    });
    expect(over.end).toBe(500);
    expect(over.bottomSpacerPx).toBe(0);
    expect(over.start).toBe(500 - 20 - VIRTUAL_OVERSCAN_LINES);

    const zeroHeight = computeVirtualWindow({
      offsets: evenOffsets(500),
      scrollTop: 0,
      viewportHeight: 0,
    });
    expect(zeroHeight.start).toBe(0);
    expect(zeroHeight.end).toBe(1 + VIRTUAL_OVERSCAN_LINES);

    const fractional = computeVirtualWindow({
      offsets: evenOffsets(500),
      scrollTop: 1,
      viewportHeight: 600,
      overscan: 0,
    });
    expect(fractional.start).toBe(0);
    expect(fractional.end).toBe(31);
  });

  it("fills a tall viewport immediately when a shorter diff clamps its scroll position", () => {
    const [items, setItems] = createSignal(Array.from({ length: 5000 }, (_, i) => i));
    const { scroller, dispose } = createRoot((dispose) => ({
      scroller: createVirtualLineScroller({ items, paddingTop: 8 }),
      dispose,
    }));
    try {
      scroller.setViewportHeight(1200);
      flushSync();
      scroller.scrollTo(90_000);
      setItems((rows) => rows.slice(0, 3000));
      flushSync();
      expect(scroller.visibleItems()).toContain(2940);
      expect(scroller.visibleItems().at(-1)).toBe(2999);
    } finally {
      dispose();
    }
  });

  it("preserves exact total height with mixed code and diff meta row heights", () => {
    const heights = Array.from({ length: 600 }, (_, i) =>
      i % 100 === 0 ? DIFF_META_HEIGHT_PX : LINE_HEIGHT_PX,
    );
    const offsets = buildRowOffsets(heights);
    const totalHeight = heights.reduce((sum, h) => sum + h, 0);
    expect(offsets[offsets.length - 1]).toBe(totalHeight);

    const win = computeVirtualWindow({ offsets, scrollTop: 4000, viewportHeight: 500 });
    expect(win.totalHeightPx).toBe(totalHeight);
    expect(win.topSpacerPx).toBe(offsets[win.start]);
    expect(win.bottomSpacerPx).toBe(totalHeight - must(offsets[win.end]));
    expect(
      win.topSpacerPx + (must(offsets[win.end]) - must(offsets[win.start])) + win.bottomSpacerPx,
    ).toBe(totalHeight);

    const bottom = computeVirtualWindow({ offsets, scrollTop: totalHeight, viewportHeight: 500 });
    expect(bottom.end).toBe(600);
    expect(bottom.bottomSpacerPx).toBe(0);

    const empty = computeVirtualWindow({
      offsets: buildRowOffsets([]),
      scrollTop: 0,
      viewportHeight: 500,
    });
    expect(empty).toEqual({
      start: 0,
      end: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    });
  });

  it("retains the previous window while the viewport stays within the overscan safety margin and recenters past it", () => {
    const offsets = evenOffsets(5000);
    const initial = computeVirtualWindow({ offsets, scrollTop: 0, viewportHeight: 600 });
    expect(initial.start).toBe(0);
    expect(initial.end).toBe(70);

    const withinMargin = computeVirtualWindow({
      offsets,
      scrollTop: 600,
      viewportHeight: 600,
      previous: initial,
    });
    expect(withinMargin).toBe(initial);

    const pastMargin = computeVirtualWindow({
      offsets,
      scrollTop: 620,
      viewportHeight: 600,
      previous: initial,
    });
    expect(pastMargin).not.toBe(initial);
    expect(pastMargin.start).toBe(0);
    expect(pastMargin.end).toBe(101);
  });

  it("sanitizes NaN/Infinity scrollTop, viewportHeight, negative overscan, and singleton/inverted ranges", () => {
    const offsets = evenOffsets(100);
    expect(
      computeVirtualWindow({ offsets, scrollTop: Number.NaN, viewportHeight: 400, overscan: 0 }),
    ).toEqual({
      start: 0,
      end: 20,
      topSpacerPx: 0,
      bottomSpacerPx: 1600,
      totalHeightPx: 2000,
    });
    expect(
      computeVirtualWindow({ offsets, scrollTop: 200, viewportHeight: Number.NaN, overscan: 0 }),
    ).toMatchObject({ start: 10, end: 11 });
    expect(
      computeVirtualWindow({ offsets, scrollTop: 200, viewportHeight: 400, overscan: -10 }),
    ).toMatchObject({ start: 10, end: 30 });
    expect(
      computeVirtualWindow({
        offsets: evenOffsets(1),
        scrollTop: Number.POSITIVE_INFINITY,
        viewportHeight: Number.POSITIVE_INFINITY,
        overscan: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({
      start: 0,
      end: 1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: LINE_HEIGHT_PX,
    });
    expect(
      computeLineRangeScrollTop({ startLine: 50, endLine: 50, viewportHeight: Number.NaN }),
    ).toBeGreaterThanOrEqual(0);
    expect(computeLineRangeScrollTop({ startLine: 20, endLine: 10, viewportHeight: 600 })).toBe(
      computeLineRangeScrollTop({ startLine: 20, endLine: 20, viewportHeight: 600 }),
    );
  });
  it("computes identical uniform-height windows in O(1) without Float64Array and keeps window and maxCols stable on same-length item updates", () => {
    expect(
      computeUniformVirtualWindow({ totalCount: 0, scrollTop: 0, viewportHeight: 600 }),
    ).toEqual({
      start: 0,
      end: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    });

    for (const [count, scrollTop, viewportHeight, overscan] of [
      [5000, 0, 600, undefined],
      [5000, 412 * LINE_HEIGHT_PX, 600, undefined],
      [301, 301 * LINE_HEIGHT_PX - 600, 600, undefined],
      [500, -120, 400, undefined],
      [500, 50_000, 400, undefined],
      [500, 0, 0, undefined],
      [500, 1, 600, 0],
      [100, Number.NaN, 400, 0],
      [100, 200, Number.NaN, 0],
      [100, 200, 400, -10],
      [1, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    ] as const) {
      expect(
        computeUniformVirtualWindow({
          totalCount: count,
          scrollTop,
          viewportHeight,
          ...(overscan !== undefined ? { overscan } : {}),
        }),
      ).toEqual(
        computeVirtualWindow({
          offsets: evenOffsets(count),
          scrollTop,
          viewportHeight,
          ...(overscan !== undefined ? { overscan } : {}),
        }),
      );
    }

    const initial = computeUniformVirtualWindow({
      totalCount: 5000,
      scrollTop: 0,
      viewportHeight: 600,
    });
    expect(
      computeUniformVirtualWindow({
        totalCount: 5000,
        scrollTop: 600,
        viewportHeight: 600,
        previous: initial,
      }),
    ).toBe(initial);

    let float64Allocations = 0;
    const RealFloat64Array = globalThis.Float64Array;
    const TrackedFloat64Array = new Proxy(RealFloat64Array, {
      construct(target, args, newTarget) {
        float64Allocations++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal("Float64Array", TrackedFloat64Array);

    const [items, setItems] = createSignal(Array.from({ length: 3000 }, (_, i) => ({ id: i })));
    const readMaxCols = vi.fn(() => 80);
    const { scroller, dispose } = createRoot((dispose) => ({
      scroller: createVirtualLineScroller({
        items,
        paddingTop: 10,
        maxCols: readMaxCols,
      }),
      dispose,
    }));
    try {
      scroller.setViewportHeight(600);
      flushSync();
      const firstWin = scroller.window();
      expect(scroller.virtualized()).toBe(true);
      expect(scroller.maxCols()).toBe(84);
      expect(readMaxCols).toHaveBeenCalledTimes(1);
      expect(float64Allocations).toBe(0);

      setItems(Array.from({ length: 3000 }, (_, i) => ({ id: i })));
      flushSync();
      expect(scroller.window()).toBe(firstWin);
      expect(scroller.maxCols()).toBe(84);
      expect(readMaxCols).toHaveBeenCalledTimes(1);
      expect(float64Allocations).toBe(0);
    } finally {
      dispose();
      vi.unstubAllGlobals();
    }
  });
});

describe("countTextLines and maxTextColumns", () => {
  it("counts lines matching splitTokenLines semantics and measures column widths over sliced line ranges", () => {
    expect(countTextLines("")).toBe(1);
    expect(countTextLines("\n")).toBe(1);
    expect(countTextLines("a")).toBe(1);
    expect(countTextLines("a\n")).toBe(1);
    expect(countTextLines("a\nb")).toBe(2);
    expect(countTextLines("a\nb\n")).toBe(2);
    expect(countTextLines("a\r\nb\r\n")).toBe(2);
    expect(countTextLines("\n\n")).toBe(2);

    const sample = ["short", "x".repeat(40), "\tindented", "日本語line", "end"].join("\n") + "\n";
    expect(maxTextColumns(sample, 0, 5, 4)).toBe(40);
    expect(maxTextColumns(sample, 2, 5, 4)).toBe(12);
    expect(maxTextColumns(sample, 3, 4, 4)).toBe(10);
    expect(maxTextColumns(sample, 2, 2, 4)).toBe(0);
    expect(maxTextColumns("", 0, 1, 4)).toBe(0);
  });
});

describe("computeLineRangeScrollTop", () => {
  it("places short ranges a third from the top and long ranges two lines below the top", () => {
    const short = computeLineRangeScrollTop({
      startLine: 450,
      endLine: 450,
      viewportHeight: 600,
      paddingTop: 10,
    });
    expect(short).toBeCloseTo(10 + 449 * LINE_HEIGHT_PX - (600 - LINE_HEIGHT_PX) / 3, 5);

    const long = computeLineRangeScrollTop({
      startLine: 400,
      endLine: 440,
      viewportHeight: 600,
      paddingTop: 10,
    });
    expect(long).toBe(10 + 399 * LINE_HEIGHT_PX - LINE_HEIGHT_PX * 2);

    expect(
      computeLineRangeScrollTop({
        startLine: 1,
        endLine: 1,
        viewportHeight: 600,
        paddingTop: 10,
      }),
    ).toBe(0);
  });
});

describe("lineColumns", () => {
  it("expands tabs to tab stops, counts wide BMP CJK glyphs as 2 columns, and accumulates from startCol", () => {
    expect(lineColumns("abc", 4)).toBe(3);
    expect(lineColumns("\tx", 4)).toBe(5);
    expect(lineColumns("ab\tx", 4)).toBe(5);
    expect(lineColumns("\tx", 2)).toBe(3);
    expect(lineColumns("日本語", 4)).toBe(6);
    expect(lineColumns("あ".repeat(120), 4)).toBe(240);
    expect(lineColumns("한글", 4)).toBe(4);
    expect(lineColumns("ＡＢ", 4)).toBe(4);
    expect(lineColumns("abc", 2, 2)).toBe(5);
    expect(lineColumns("ab\tcd")).toBe(6);
  });
});

const VIRTUAL_SEEDS = Array.from({ length: 40 }, (_, i) => 0x7107_0001 + i * 4099);

function assertVirtualInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`VirtualLines fuzz invariant failed (${context}): ${detail}`);
  }
}

describe("virtualLines stateful and property fuzz", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maintains monotonic, bounded, visible-covering windows and exact spacer totals across arbitrary heights and viewports", async () => {
    let totalChecks = 0;

    for (const seed of VIRTUAL_SEEDS) {
      await runSeeded("virtualLines", seed, (rng) => {
        const count = rng.pick([0, 1, 2, 50, 2500, 2501, 2600 + rng.int(1200)]);
        const heights = Array.from({ length: count }, () =>
          rng.bool(0.15) ? DIFF_META_HEIGHT_PX : rng.bool(0.75) ? LINE_HEIGHT_PX : 1 + rng.int(80),
        );
        const offsets = buildRowOffsets(heights);
        const expectedTotal = heights.reduce((sum, h) => sum + h, 0);
        const baseCtx = `seed=${seed} count=${count}`;

        assertVirtualInvariant(
          offsets.length === count + 1 && offsets[0] === 0 && offsets[count] === expectedTotal,
          baseCtx,
          `offsets boundary mismatch: len=${offsets.length} start=${offsets[0]} end=${offsets[count]} expected=${expectedTotal}`,
        );
        for (let i = 0; i < count; i++) {
          assertVirtualInvariant(
            (offsets[i + 1] ?? 0) > (offsets[i] ?? 0),
            baseCtx,
            `non-monotonic offset at i=${i}`,
          );
        }

        assertVirtualInvariant(
          shouldVirtualizeLines(count) === count > 2500,
          baseCtx,
          `shouldVirtualizeLines threshold mismatch`,
        );

        const overscan = rng.pick([0, 4, 15, VIRTUAL_OVERSCAN_LINES]);
        const viewportHeight = rng.pick([0, 1, 40, 320, 600, 1400]);

        const scrollSamples = Array.from({ length: 18 }, () =>
          rng.bool(0.15)
            ? -1 - rng.int(200)
            : rng.bool(0.15)
              ? expectedTotal + rng.int(500)
              : rng.next() * Math.max(1, expectedTotal),
        ).sort((a, b) => a - b);

        let prevWin: ReturnType<typeof computeVirtualWindow> | null = null;
        for (const scrollTop of scrollSamples) {
          totalChecks++;
          const ctx = `${baseCtx} scrollTop=${scrollTop.toFixed(2)} vh=${viewportHeight} overscan=${overscan}`;
          const win = computeVirtualWindow({ offsets, scrollTop, viewportHeight, overscan });

          assertVirtualInvariant(
            win.start >= 0 && win.start <= win.end && win.end <= count,
            ctx,
            `out-of-bounds window [${win.start}, ${win.end}) for count=${count}`,
          );
          assertVirtualInvariant(
            win.totalHeightPx === expectedTotal,
            ctx,
            `totalHeightPx=${win.totalHeightPx} != ${expectedTotal}`,
          );
          const startPx = offsets[win.start] ?? 0;
          const endPx = offsets[win.end] ?? 0;
          assertVirtualInvariant(
            win.topSpacerPx === startPx && win.bottomSpacerPx === expectedTotal - endPx,
            ctx,
            `spacer mismatch top=${win.topSpacerPx} (${startPx}) bottom=${win.bottomSpacerPx} (${expectedTotal - endPx})`,
          );
          assertVirtualInvariant(
            win.topSpacerPx + (endPx - startPx) + win.bottomSpacerPx === win.totalHeightPx,
            ctx,
            `spacer + visible height conservation violated`,
          );

          if (count > 0) {
            const clamped = Math.max(0, Math.min(scrollTop, expectedTotal - viewportHeight));
            const bottom = clamped + Math.max(0, viewportHeight);
            if (clamped < expectedTotal && viewportHeight > 0) {
              assertVirtualInvariant(
                (offsets[win.start] ?? 0) <= clamped,
                ctx,
                `window start ${win.start} (${offsets[win.start]}px) misses top edge ${clamped}px`,
              );
              const coveredBottom = Math.min(expectedTotal, bottom);
              assertVirtualInvariant(
                (offsets[win.end] ?? 0) >= coveredBottom,
                ctx,
                `window end ${win.end} (${offsets[win.end]}px) misses bottom edge ${coveredBottom}px`,
              );
            }
          }

          if (prevWin) {
            assertVirtualInvariant(
              win.start >= prevWin.start && win.end >= prevWin.end,
              ctx,
              `non-monotonic window on increasing scrollTop: prev=[${prevWin.start},${prevWin.end}) next=[${win.start},${win.end})`,
            );
          }
          prevWin = win;
        }

        if (count > 0) {
          const s1 = 1 + rng.int(count);
          const s2 = s1 + rng.int(Math.min(50, count - s1 + 1));
          const top = computeLineRangeScrollTop({
            startLine: s1,
            endLine: s2,
            viewportHeight,
            paddingTop: rng.int(24),
          });
          assertVirtualInvariant(
            Number.isFinite(top) && top >= 0,
            baseCtx,
            `computeLineRangeScrollTop returned invalid ${top}`,
          );
        }
      });
    }

    expect(totalChecks).toBe(VIRTUAL_SEEDS.length * 18);
  });

  it("keeps createVirtualLineScroller window, visibleItems, and threshold transitions consistent across resizes and scroll jumps", async () => {
    stubFrames();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );

    let totalOps = 0;
    for (const seed of VIRTUAL_SEEDS.slice(0, 15)) {
      await runSeeded("virtualLineScroller", seed, (rng) => {
        const makeItems = (n: number) =>
          Array.from({ length: n }, (_, i) => ({
            idx: i,
            h: i % 50 === 0 ? DIFF_META_HEIGHT_PX : LINE_HEIGHT_PX,
          }));
        const [items, setItems] = createSignal(makeItems(2600));
        let scrollTopVal = 0;
        let clientHeightVal = 500;
        const listeners = new Map<string, Set<() => void>>();

        const fakeEl = {
          get scrollTop() {
            return scrollTopVal;
          },
          set scrollTop(v: number) {
            scrollTopVal = Math.max(0, v);
          },
          scrollLeft: 0,
          get clientHeight() {
            return clientHeightVal;
          },
          scrollHeight: 0,
          firstElementChild: null,
          dataset: {} as Record<string, string>,
          style: { setProperty() {}, removeProperty() {} },
          classList: { toggle() {}, add() {}, remove() {} },
          setAttribute() {},
          removeAttribute() {},
          addEventListener(type: string, fn: () => void) {
            const set = listeners.get(type) ?? listeners.set(type, new Set()).get(type)!;
            set.add(fn);
          },
          removeEventListener(type: string, fn: () => void) {
            listeners.get(type)?.delete(fn);
          },
        } as unknown as HTMLDivElement;

        const { scroller, dispose } = createRoot((d) => {
          const scroller = createVirtualLineScroller({
            items,
            rowHeight: (item) => item.h,
            paddingTop: 12,
            paddingBottom: 12,
          });
          scroller.ref(fakeEl);
          return { scroller, dispose: d };
        });

        const trace: string[] = [];
        let prevExpectedWin: ReturnType<typeof computeVirtualWindow> | null = null;
        try {
          for (let step = 0; step < 30; step++) {
            totalOps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);
            if (roll < 35) {
              const target = rng.int(70_000);
              trace.push(`scrollTo(${target})`);
              scroller.scrollTo(target);
            } else if (roll < 55) {
              const nextVh = rng.pick([0, 200, 500, 900]);
              if (nextVh !== clientHeightVal) prevExpectedWin = null;
              clientHeightVal = nextVh;
              trace.push(`viewport(${clientHeightVal})`);
              scroller.setViewportHeight(clientHeightVal);
              flushSync();
            } else if (roll < 80) {
              const nextCount = rng.pick([0, 120, 2500, 2501, 3200]);
              trace.push(`items(${nextCount})`);
              setItems(makeItems(nextCount));
              flushSync();
              prevExpectedWin = null;
            } else {
              trace.push("resetScroll");
              scroller.resetScroll();
            }

            flushSync();
            const list = untrack(items);
            const isVirt = scroller.virtualized();
            const win = scroller.window();
            const vis = scroller.visibleItems();
            assertVirtualInvariant(
              isVirt === list.length > 2500,
              ctx(),
              `virtualized=${isVirt} disagreed with count=${list.length}`,
            );
            if (!isVirt) {
              prevExpectedWin = null;
              assertVirtualInvariant(
                win === null && vis.length === list.length,
                ctx(),
                `non-virtualized state exposed window=${JSON.stringify(win)} or wrong visible count`,
              );
            } else {
              assertVirtualInvariant(win !== null, ctx(), `virtualized=true but window=null`);
              if (win) {
                const expectedWin = computeVirtualWindow({
                  offsets: buildRowOffsets(list.map((item) => item.h)),
                  scrollTop: Math.max(0, scrollTopVal - 12),
                  viewportHeight: clientHeightVal,
                  previous: prevExpectedWin,
                });
                prevExpectedWin = expectedWin;
                assertVirtualInvariant(
                  win.start === expectedWin.start &&
                    win.end === expectedWin.end &&
                    win.topSpacerPx === expectedWin.topSpacerPx &&
                    win.bottomSpacerPx === expectedWin.bottomSpacerPx &&
                    win.totalHeightPx === expectedWin.totalHeightPx,
                  ctx(),
                  `scroller window ${JSON.stringify(win)} drifted from expected ${JSON.stringify(expectedWin)}`,
                );
                assertVirtualInvariant(
                  vis.length === win.end - win.start,
                  ctx(),
                  `visibleItems length ${vis.length} != window span ${win.end - win.start}`,
                );
                if (vis.length > 0) {
                  assertVirtualInvariant(
                    vis[0]?.idx === win.start && vis[vis.length - 1]?.idx === win.end - 1,
                    ctx(),
                    `visibleItems slice indices [${vis[0]?.idx}..${vis[vis.length - 1]?.idx}] != [${win.start}..${win.end - 1}]`,
                  );
                }
              }
            }
          }
        } finally {
          dispose();
        }
      });
    }

    expect(totalOps).toBe(15 * 30);
  });
});
