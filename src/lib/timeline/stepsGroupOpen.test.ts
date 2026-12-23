import { describe, expect, it } from "vitest";
import { createStepsGroupOpenState } from "./stepsGroupOpen";

describe("createStepsGroupOpenState", () => {
  it("starts every group closed", () => {
    const state = createStepsGroupOpenState();
    expect(state.isOpen("t1:steps:a")).toBe(false);
  });

  it("keeps an opened group open until it is toggled again", () => {
    const state = createStepsGroupOpenState();
    state.toggle("t1:steps:a");
    expect(state.isOpen("t1:steps:a")).toBe(true);
    expect(state.isOpen("t1:steps:a")).toBe(true);
    state.toggle("t1:steps:a");
    expect(state.isOpen("t1:steps:a")).toBe(false);
  });

  it("keys each group on its own", () => {
    const state = createStepsGroupOpenState();
    state.toggle("t1:steps:a");
    expect(state.isOpen("t1:steps:b")).toBe(false);
    expect(state.isOpen("t2:steps:a")).toBe(false);
  });
});
