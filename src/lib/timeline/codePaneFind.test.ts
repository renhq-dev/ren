import { describe, expect, it } from "vitest";
import {
  findNearestMatchIndex,
  findPaneMatches,
  lowerBoundMatchRow,
  preparePaneLines,
  splitCodeLines,
} from "./codePaneFind";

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
    const rawLine = prepared.raw[5];
    expect(rawLine?.slice(unicode.starts[0], unicode.ends[0])).toBe("needle");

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
