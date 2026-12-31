import { flush as flushSync, createEffect, createRoot } from "solid-js";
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
    flushSync();
    expect(state.isOpen("t1:steps:a")).toBe(true);
    expect(state.isOpen("t1:steps:a")).toBe(true);
    state.toggle("t1:steps:a");
    flushSync();
    expect(state.isOpen("t1:steps:a")).toBe(false);
  });

  it("keys each group on its own", () => {
    const state = createStepsGroupOpenState();
    state.toggle("t1:steps:a");
    flushSync();
    expect(state.isOpen("t1:steps:b")).toBe(false);
    expect(state.isOpen("t2:steps:a")).toBe(false);
  });

  it("only notifies subscribers of the toggled key", () => {
    const state = createStepsGroupOpenState();
    const runs = { a: 0, b: 0, c: 0 };
    const values = { a: false, b: false, c: false };
    const dispose = createRoot((d) => {
      createEffect(
        () => state.isOpen("t1:steps:a"),
        (open) => {
          runs.a++;
          values.a = open;
        },
      );
      createEffect(
        () => state.isOpen("t1:steps:b"),
        (open) => {
          runs.b++;
          values.b = open;
        },
      );
      createEffect(
        () => state.isOpen("t1:steps:c"),
        (open) => {
          runs.c++;
          values.c = open;
        },
      );
      return d;
    });
    flushSync();
    expect(runs).toEqual({ a: 1, b: 1, c: 1 });

    state.toggle("t1:steps:a");
    flushSync();
    expect(values).toEqual({ a: true, b: false, c: false });
    expect(runs).toEqual({ a: 2, b: 1, c: 1 });

    state.toggle("t1:steps:a");
    flushSync();
    expect(values).toEqual({ a: false, b: false, c: false });
    expect(runs).toEqual({ a: 3, b: 1, c: 1 });

    state.toggle("t1:steps:c");
    flushSync();
    expect(values).toEqual({ a: false, b: false, c: true });
    expect(runs).toEqual({ a: 3, b: 1, c: 2 });
    dispose();
  });
});
