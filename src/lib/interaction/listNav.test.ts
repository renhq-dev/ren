import { describe, expect, it } from "vitest";
import { moveListIndex } from "./listNav";

const on = (pattern: string) => Array.from(pattern, (char) => char === "x");

describe("moveListIndex", () => {
  it("steps to the next and previous enabled index, skipping disabled ones", () => {
    const enabled = on("x-x-x");
    expect(moveListIndex(enabled, 0, "next", false)).toBe(2);
    expect(moveListIndex(enabled, 2, "next", false)).toBe(4);
    expect(moveListIndex(enabled, 4, "previous", false)).toBe(2);
    expect(moveListIndex(enabled, 1, "previous", true)).toBe(0);
  });

  it("wraps past either end when asked", () => {
    const enabled = on("-xx-x-");
    expect(moveListIndex(enabled, 4, "next", true)).toBe(1);
    expect(moveListIndex(enabled, 1, "previous", true)).toBe(4);
  });

  it("clamps at either end without wrap", () => {
    const enabled = on("-xx-x-");
    expect(moveListIndex(enabled, 4, "next", false)).toBe(4);
    expect(moveListIndex(enabled, 1, "previous", false)).toBe(1);
  });

  it("jumps to the first and last enabled index", () => {
    const enabled = on("--xxx--");
    expect(moveListIndex(enabled, 3, "first", false)).toBe(2);
    expect(moveListIndex(enabled, 3, "last", true)).toBe(4);
  });

  it("enters from outside the list at the near end", () => {
    const enabled = on("-xxx-");
    expect(moveListIndex(enabled, -1, "next", true)).toBe(1);
    expect(moveListIndex(enabled, -1, "previous", true)).toBe(3);
    expect(moveListIndex(enabled, 9, "next", false)).toBe(1);
    expect(moveListIndex(enabled, 9, "previous", false)).toBe(3);
  });

  it("stays on a lone enabled index and moves off a disabled one", () => {
    expect(moveListIndex(on("-x-"), 1, "next", true)).toBe(1);
    expect(moveListIndex(on("x-x"), 1, "next", false)).toBe(2);
    expect(moveListIndex(on("x-x"), 1, "previous", false)).toBe(0);
  });

  it("returns -1 for an empty or fully disabled list", () => {
    expect(moveListIndex([], 0, "next", true)).toBe(-1);
    expect(moveListIndex(on("---"), 0, "first", false)).toBe(-1);
  });
});
