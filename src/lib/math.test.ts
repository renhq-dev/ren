import { describe, expect, it } from "vitest";
import { clamp, clampUnit } from "./math";

describe("clamp / clampUnit", () => {
  it("lets the lower bound win when the bounds cross", () => {
    expect([clamp(5, 0, 10), clamp(-1, 0, 10), clamp(11, 0, 10)]).toEqual([5, 0, 10]);
    expect([clamp(5, 12, 8), clamp(20, 12, 8)]).toEqual([12, 12]);
    expect([clampUnit(-Infinity), clampUnit(0.4), clampUnit(Infinity)]).toEqual([0, 0.4, 1]);
    expect(clampUnit(Number.NaN)).toBeNaN();
  });
});
