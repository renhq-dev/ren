import { describe, expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import { findRowRanges } from "./searchHighlight";
import { buildSearchPattern, findTextMatches } from "./timelineSearch";

const REF_BLOCK_SELECTOR =
  "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, [data-search-text]";

function referenceFindRowRanges(row: Element, pattern: RegExp): Range[] {
  const ranges: Range[] = [];
  for (const root of row.querySelectorAll("[data-search-text]")) {
    if (root.parentElement?.closest("[data-search-text]")) continue;
    const blocks: Node[][] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let current: Element | null = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || parent.closest("[data-search-skip]")) {
        current = null;
        continue;
      }
      const block = parent.closest(REF_BLOCK_SELECTOR);
      if (block !== current) {
        current = block;
        blocks.push([]);
      }
      blocks[blocks.length - 1]?.push(node);
    }
    for (const nodes of blocks) {
      for (const { start, end } of findTextMatches(
        nodes.map((node) => node.nodeValue ?? ""),
        pattern,
      )) {
        const startNode = nodes[start.chunk];
        const endNode = nodes[end.chunk];
        if (!startNode || !endNode) continue;
        const range = document.createRange();
        range.setStart(startNode, start.offset);
        range.setEnd(endNode, end.offset);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

const serializeRanges = (ranges: readonly Range[]) =>
  ranges.map((r) => ({
    startContainer: r.startContainer,
    startOffset: r.startOffset,
    endContainer: r.endContainer,
    endOffset: r.endOffset,
    text: r.toString(),
  }));

describe("searchHighlight fuzzing", () => {
  it("never creates ranges spanning across inline [data-search-skip] elements and matches reference block collection", async () => {
    const row = document.createElement("div");
    row.innerHTML =
      "<p data-search-text>foo<span data-search-skip>XXX</span>bar <span>foobar</span></p>";
    const pattern = buildSearchPattern("foobar");
    if (!pattern) throw new Error("expected search pattern");
    const ranges = findRowRanges(row, pattern);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.toString()).toBe("foobar");

    const skippedAncestor = document.createElement("div");
    skippedAncestor.innerHTML =
      "<div data-search-skip><p data-search-text>foobar</p></div><div data-search-text data-search-skip>foobar</div>";
    expect(findRowRanges(skippedAncestor, pattern)).toEqual([]);

    const emptySkip = document.createElement("div");
    emptySkip.innerHTML = "<p data-search-text>foo<span data-search-skip></span>bar</p>";
    expect(serializeRanges(findRowRanges(emptySkip, pattern))).toEqual(
      serializeRanges(referenceFindRowRanges(emptySkip, pattern)),
    );
    expect(findRowRanges(emptySkip, pattern)).toHaveLength(1);

    const iconSkip = document.createElement("div");
    iconSkip.innerHTML = "<p data-search-text>foo<span data-search-skip><svg></svg></span>bar</p>";
    expect(serializeRanges(findRowRanges(iconSkip, pattern))).toEqual(
      serializeRanges(referenceFindRowRanges(iconSkip, pattern)),
    );
    expect(findRowRanges(iconSkip, pattern)).toHaveLength(1);

    await runSeeded("search-highlight-fuzz", 0x5ea2_0427, (rng) => {
      const words = ["foo", "bar", "baz", "alpha", "beta", "😀", "a\u0301", "123", "   "];
      const tags = [
        "span",
        "em",
        "strong",
        "p",
        "code",
        "li",
        "h2",
        "pre",
        "blockquote",
        "td",
        "th",
      ];
      for (let i = 0; i < 120; i++) {
        const container = document.createElement("div");
        const block = document.createElement("div");
        block.setAttribute("data-search-text", "");
        const parts = 2 + rng.int(8);
        for (let p = 0; p < parts; p++) {
          const el = document.createElement(rng.pick(tags));
          const isSkip = rng.bool(0.35);
          if (isSkip) el.setAttribute("data-search-skip", "");
          if (rng.bool(0.2)) el.setAttribute("data-search-text", "");
          if (isSkip && rng.bool(0.5)) {
            if (rng.bool(0.5)) {
              el.append(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
            }
          } else {
            el.textContent = rng.pick(words) + (rng.bool(0.3) ? rng.pick(words) : "");
            if (rng.bool(0.35)) {
              const inner = document.createElement(rng.pick(tags));
              inner.textContent = rng.pick(words);
              el.append(inner);
            }
          }
          block.append(el);
        }
        container.append(block);
        const query = rng.pick(words).trim() || "foo";
        const pat = buildSearchPattern(rng.bool() ? query : `${query}${rng.pick(words).trim()}`);
        if (!pat) continue;
        const found = findRowRanges(container, pat);
        const expected = referenceFindRowRanges(container, pat);
        expect(serializeRanges(found)).toEqual(serializeRanges(expected));
        for (const range of found) {
          const startParent = range.startContainer.parentElement;
          const endParent = range.endContainer.parentElement;
          expect(startParent?.closest("[data-search-skip]")).toBeNull();
          expect(endParent?.closest("[data-search-skip]")).toBeNull();
          const ancestor = range.commonAncestorContainer;
          const intersectedTextSkips =
            ancestor instanceof Element
              ? Array.from(ancestor.querySelectorAll("[data-search-skip]")).filter(
                  (skip) =>
                    range.intersectsNode(skip) &&
                    document.createTreeWalker(skip, NodeFilter.SHOW_TEXT).nextNode() !== null,
                )
              : [];
          expect(intersectedTextSkips).toEqual([]);
        }
      }
    });
  });
});
