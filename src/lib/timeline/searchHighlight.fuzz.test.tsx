import { describe, expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import { findRowRanges } from "./searchHighlight";
import { buildSearchPattern } from "./timelineSearch";

describe("searchHighlight fuzzing", () => {
  it("never creates ranges spanning across inline [data-search-skip] elements", async () => {
    const row = document.createElement("div");
    row.innerHTML =
      "<p data-search-text>foo<span data-search-skip>XXX</span>bar <span>foobar</span></p>";
    const pattern = buildSearchPattern("foobar");
    expect(pattern).not.toBeNull();
    const ranges = findRowRanges(row, pattern!);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.toString()).toBe("foobar");

    await runSeeded("search-highlight-fuzz", 0x5ea2_0427, (rng) => {
      const words = ["foo", "bar", "baz", "alpha", "beta", "😀", "a\u0301", "123", "   "];
      for (let i = 0; i < 120; i++) {
        const container = document.createElement("div");
        const block = document.createElement("div");
        block.setAttribute("data-search-text", "");
        const parts = 2 + rng.int(8);
        for (let p = 0; p < parts; p++) {
          const el = document.createElement(rng.pick(["span", "em", "strong", "p", "code"]));
          if (rng.bool(0.35)) el.setAttribute("data-search-skip", "");
          el.textContent = rng.pick(words) + (rng.bool(0.3) ? rng.pick(words) : "");
          block.append(el);
        }
        container.append(block);
        const query = rng.pick(words).trim() || "foo";
        const pat = buildSearchPattern(rng.bool() ? query : `${query}${rng.pick(words).trim()}`);
        if (!pat) continue;
        const found = findRowRanges(container, pat);
        for (const range of found) {
          const startParent = range.startContainer.parentElement;
          const endParent = range.endContainer.parentElement;
          expect(startParent?.closest("[data-search-skip]")).toBeNull();
          expect(endParent?.closest("[data-search-skip]")).toBeNull();
          const ancestor = range.commonAncestorContainer;
          const intersectedSkips =
            ancestor instanceof Element
              ? Array.from(ancestor.querySelectorAll("[data-search-skip]")).filter((skip) =>
                  range.intersectsNode(skip),
                )
              : [];
          expect(intersectedSkips).toEqual([]);
        }
      }
    });
  });
});
