import { describe, expect, it } from "vitest";
import {
  buildRowOffsets,
  computeLineRangeScrollTop,
  computeVirtualWindow,
  DIFF_META_HEIGHT_PX,
  LINE_HEIGHT_PX,
  lineColumns,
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
    expect(over.start).toBe(500 - VIRTUAL_OVERSCAN_LINES);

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
