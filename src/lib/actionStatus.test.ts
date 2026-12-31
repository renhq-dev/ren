import { flush, createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "./pending";
import { createAction } from "./actionStatus";

let dispose = () => {};

function mount<T>(setup: () => T): T {
  return createRoot((d) => {
    dispose = d;
    return setup();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
});

describe("createAction", () => {
  it("is busy at once, slow after a delay, and done for a moment", async () => {
    const work = Promise.withResolvers<boolean>();
    const run = vi.fn(() => work.promise);
    const action = mount(() => createAction(run));
    flush();
    void action.start();
    void action.start();
    flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect([action.busy(), action.slow(), action.done()]).toEqual([true, false, false]);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
    flush();
    expect(action.slow()).toBe(true);
    work.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect([action.busy(), action.slow(), action.done()]).toEqual([false, false, true]);
    vi.advanceTimersByTime(1600);
    flush();
    expect(action.done()).toBe(false);
  });

  it("has no done state for work that reports nothing", async () => {
    const action = mount(() => createAction(async () => {}));
    await action.start();
    expect([action.busy(), action.done()]).toEqual([false, false]);
  });

  it("starts no timer when the work ends after disposal", async () => {
    const work = Promise.withResolvers<boolean>();
    const action = mount(() => createAction(() => work.promise));
    flush();
    const run = action.start();
    dispose();
    work.resolve(true);
    await run;
    expect(vi.getTimerCount()).toBe(0);
    expect(action.done()).toBe(false);
  });

  it("returns to rest without a done state when the work fails", async () => {
    const work = Promise.withResolvers<boolean>();
    const action = mount(() => createAction(() => work.promise));
    flush();
    void action.start();
    flush();
    work.reject(new Error("no"));
    await vi.advanceTimersByTimeAsync(0);
    expect([action.busy(), action.done()]).toEqual([false, false]);
  });
});
