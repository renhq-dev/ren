import { createEffect, createRoot } from "solid-js";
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

  it("only notifies subscribers of the toggled key", () => {
    const state = createStepsGroupOpenState();
    const runs = { a: 0, b: 0, c: 0 };
    const values = { a: false, b: false, c: false };
    const dispose = createRoot((d) => {
      createEffect(() => {
        runs.a++;
        values.a = state.isOpen("t1:steps:a");
      });
      createEffect(() => {
        runs.b++;
        values.b = state.isOpen("t1:steps:b");
      });
      createEffect(() => {
        runs.c++;
        values.c = state.isOpen("t1:steps:c");
      });
      return d;
    });
    expect(runs).toEqual({ a: 1, b: 1, c: 1 });

    state.toggle("t1:steps:a");
    expect(values).toEqual({ a: true, b: false, c: false });
    expect(runs).toEqual({ a: 2, b: 1, c: 1 });

    state.toggle("t1:steps:a");
    expect(values).toEqual({ a: false, b: false, c: false });
    expect(runs).toEqual({ a: 3, b: 1, c: 1 });

    state.toggle("t1:steps:c");
    expect(values).toEqual({ a: false, b: false, c: true });
    expect(runs).toEqual({ a: 3, b: 1, c: 2 });
    dispose();
  });
});
