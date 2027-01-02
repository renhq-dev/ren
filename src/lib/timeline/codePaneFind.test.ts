import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPaneHighlights,
  collectRowMatchRanges,
  findNearestMatchIndex,
  findPaneMatches,
  lowerBoundMatchRow,
  paintPaneHighlights,
  preparePaneLines,
  splitCodeLines,
} from "./codePaneFind";
import { clearSearchHighlights, paintSearchHighlights } from "./searchHighlight";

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

describe("codePaneFind pure search engine", () => {
  it("splits code lines matching splitTokenLines semantics", () => {
    expect(splitCodeLines("", 0, 1)).toEqual([""]);
    expect(splitCodeLines("a\nb\n", 0, 2)).toEqual(["a", "b"]);
    expect(splitCodeLines("a\nb\nc\nd\n", 1, 3)).toEqual(["b", "c"]);
  });

  it("matches case-insensitively across rows, skips null gap rows, and handles non-overlapping occurrences", () => {
    const prepared = preparePaneLines([
      "const Foo = foo + FOO;",
      null,
      "nothing here",
      null,
      "aaa aaaa",
      "İSTANBUL needle",
    ]);

    const foo = findPaneMatches(prepared, "FOO");
    expect(foo.count).toBe(3);
    expect([...foo.rows]).toEqual([0, 0, 0]);
    expect([...foo.starts]).toEqual([6, 12, 18]);
    expect([...foo.ends]).toEqual([9, 15, 21]);

    const aa = findPaneMatches(prepared, "aa");
    expect(aa.count).toBe(3);
    expect([...aa.rows]).toEqual([4, 4, 4]);
    expect([...aa.starts]).toEqual([0, 4, 6]);
    expect([...aa.ends]).toEqual([2, 6, 8]);

    const unicode = findPaneMatches(prepared, "needle");
    expect(unicode.count).toBe(1);
    expect(unicode.rows[0]).toBe(5);
    const rawLine = prepared.raw[5]!;
    expect(rawLine.slice(unicode.starts[0], unicode.ends[0])).toBe("needle");

    expect(findPaneMatches(prepared, "").count).toBe(0);
    expect(lowerBoundMatchRow(foo, 0)).toBe(0);
    expect(lowerBoundMatchRow(foo, 1)).toBe(3);
    expect(findNearestMatchIndex(aa, 0)).toBe(0);
    expect(findNearestMatchIndex(aa, 4, 5)).toBe(2);
    expect(findNearestMatchIndex(aa, 5)).toBe(0);
  });

  it("scans 5,000+ lines well under one frame budget", () => {
    const lines = Array.from(
      { length: 5500 },
      (_, i) =>
        `export function handler_${i}(value: string): boolean { return value === "needle_${i % 250}"; }`,
    );
    const prepared = preparePaneLines(lines);
    const start = performance.now();
    const matches = findPaneMatches(prepared, "needle_42");
    const elapsedMs = performance.now() - start;
    expect(matches.count).toBe(22);
    expect(elapsedMs).toBeLessThan(20);
  });
});

describe("codePaneFind highlight layering", () => {
  afterEach(() => {
    clearSearchHighlights();
    vi.unstubAllGlobals();
  });

  it("preserves underlying timeline highlights and supports nested modal stacking", () => {
    const { map, constructs } = stubCssHighlights();
    const fakeRange = (id: number) => ({ id }) as unknown as Range;
    const base1 = fakeRange(1);
    const base2 = fakeRange(2);
    paintSearchHighlights([base1, base2], base1);
    const baseMatch = map.get("ren-search")!;
    const baseActive = map.get("ren-search-active")!;

    const paneA = Symbol("pane-a");
    const paneB = Symbol("pane-b");
    const a1 = fakeRange(10);
    const a2 = fakeRange(11);
    const b1 = fakeRange(20);
    const paneARanges = [a1, a2];

    paintPaneHighlights(paneA, paneARanges, a1);
    expect(map.get("ren-search")?.has(a2)).toBe(true);
    expect(map.get("ren-search-active")?.has(a1)).toBe(true);

    const beforeStep = constructs();
    paintPaneHighlights(paneA, paneARanges, a2);
    expect(constructs()).toBe(beforeStep);
    expect(map.get("ren-search")?.has(a1)).toBe(true);
    expect(map.get("ren-search-active")?.has(a2)).toBe(true);

    paintPaneHighlights(paneB, [b1], b1);
    expect(map.get("ren-search-active")?.has(b1)).toBe(true);
    expect(map.get("ren-search")?.size).toBe(0);

    clearPaneHighlights(paneB);
    expect(map.get("ren-search")?.has(a1)).toBe(true);
    expect(map.get("ren-search-active")?.has(a2)).toBe(true);

    clearPaneHighlights(paneA);
    expect(map.get("ren-search")).toBe(baseMatch);
    expect(map.get("ren-search-active")).toBe(baseActive);
  });

  it("creates non-mutating DOM ranges across token spans and inline diff marks", () => {
    const prepared = preparePaneLines(["const alphaBeta = 1;"]);
    const matches = findPaneMatches(prepared, "alphaBeta");
    const container = {
      firstChild: null as ChildNode | null,
    };
    const fakeDoc = {
      createRange() {
        const range = {
          startContainer: null as Node | null,
          startOffset: 0,
          endContainer: null as Node | null,
          endOffset: 0,
          setStart(n: Node, o: number) {
            range.startContainer = n;
            range.startOffset = o;
          },
          setEnd(n: Node, o: number) {
            range.endContainer = n;
            range.endOffset = o;
          },
        };
        return range as unknown as Range;
      },
    };
    const textNode = (value: string, nextSibling: ChildNode | null = null) =>
      ({
        nodeType: 3,
        nodeValue: value,
        ownerDocument: fakeDoc,
        firstChild: null,
        nextSibling,
      }) as unknown as ChildNode;
    const elemNode = (firstChild: ChildNode, nextSibling: ChildNode | null = null) =>
      ({
        nodeType: 1,
        ownerDocument: fakeDoc,
        firstChild,
        nextSibling,
      }) as unknown as ChildNode;

    const tail = textNode(" = 1;");
    const markText = textNode("Beta");
    const mark = elemNode(markText, tail);
    const plainAlpha = textNode(" alpha", mark);
    const kwText = textNode("const");
    const kwSpan = elemNode(kwText, plainAlpha);
    container.firstChild = kwSpan;

    const ranges: Range[] = [];
    const active = collectRowMatchRanges({
      firstChild: container.firstChild,
      matches,
      matchFrom: 0,
      matchTo: 1,
      activeIndex: 0,
      outRanges: ranges,
      maxRanges: 100,
    });
    expect(ranges).toHaveLength(1);
    expect(active).toBe(ranges[0]);
    expect(active?.startContainer).toBe(plainAlpha);
    expect(active?.startOffset).toBe(1);
    expect(active?.endContainer).toBe(markText);
    expect(active?.endOffset).toBe(4);
  });
});
