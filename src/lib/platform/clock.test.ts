import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAnimationFrames,
  createInterval,
  createSharedClock,
  createTimeouts,
  scheduleAnimationFrame,
} from "./clock";

describe("createInterval", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("ticks on the schedule and clears the timer on owner disposal", () => {
    vi.useFakeTimers();
    const ticks: number[] = [];
    const dispose = createRoot((d) => {
      createInterval(() => ticks.push(Date.now()), 1_000);
      return d;
    });
    flush();

    expect(ticks).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(2_500);
    expect(ticks).toHaveLength(2);

    dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(ticks).toHaveLength(2);
  });

  it("gates execution on when, runs immediately when requested, and does not track signals read inside callback", () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const [active, setActive] = createSignal(false);
    const [count, setCount] = createSignal(0);
    const calls: number[] = [];

    const dispose = createRoot((d) => {
      createInterval(
        () => {
          calls.push(count());
        },
        1_000,
        { when: active, immediate: true },
      );
      return d;
    });
    flush();

    expect(calls).toEqual([]);
    expect(setIntervalSpy).toHaveBeenCalledTimes(0);

    setActive(true);
    flush();
    expect(calls).toEqual([0]);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    setCount(1);
    flush();
    expect(calls).toEqual([0]);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_000);
    expect(calls).toEqual([0, 1]);

    setActive(false);
    flush();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(3_000);
    expect(calls).toEqual([0, 1]);

    setActive(true);
    flush();
    expect(calls).toEqual([0, 1, 1]);
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);

    dispose();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refreshes immediately and resets the interval when when switches between distinct active values including 0", () => {
    vi.useFakeTimers({ now: 10_000 });
    const [start, setStart] = createSignal<number | null>(0);
    const ticks: number[] = [];

    const dispose = createRoot((d) => {
      createInterval(() => ticks.push(Date.now()), 1_000, { when: start, immediate: true });
      return d;
    });
    flush();

    expect(ticks).toEqual([10_000]);

    vi.advanceTimersByTime(600);
    setStart(5_600);
    flush();
    expect(ticks).toEqual([10_000, 10_600]);

    vi.advanceTimersByTime(999);
    expect(ticks).toEqual([10_000, 10_600]);
    vi.advanceTimersByTime(1);
    expect(ticks).toEqual([10_000, 10_600, 11_600]);

    setStart(null);
    flush();
    expect(vi.getTimerCount()).toBe(0);
    dispose();
  });
});

describe("createSharedClock", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shares one interval across subscribers, stops at zero, and refreshes on resubscribe", () => {
    vi.useFakeTimers();
    const t0 = Date.parse("2026-12-25T10:00:00.000Z");
    vi.setSystemTime(t0);
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

    const useClock = createSharedClock(30_000);
    expect(setIntervalSpy).toHaveBeenCalledTimes(0);

    const first = createRoot((dispose) => ({ now: useClock(), dispose }));
    expect(first.now()).toBe(t0);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(0);

    const second = createRoot((dispose) => ({ now: useClock(), dispose }));
    expect(second.now()).toBe(t0);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(30_000);
    expect(first.now()).toBe(t0 + 30_000);
    expect(second.now()).toBe(t0 + 30_000);

    first.dispose();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(1);

    second.dispose();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    vi.setSystemTime(t0 + 5 * 60_000);
    const third = createRoot((dispose) => ({ now: useClock(), dispose }));
    expect(third.now()).toBe(t0 + 5 * 60_000);
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);

    third.dispose();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createAnimationFrames & scheduleAnimationFrame", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("cancels scheduled and replaced frames on owner disposal", () => {
    let nextId = 1;
    const queue = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      cancelled.push(id);
      queue.delete(id);
    });

    const ran: string[] = [];
    const { frames, dispose } = createRoot((dispose) => ({
      frames: createAnimationFrames(),
      dispose,
    }));

    frames.schedule(() => ran.push("a"));
    frames.schedule(() => ran.push("b"));
    frames.replace(() => ran.push("r1"));
    frames.replace(() => ran.push("r2"));
    expect(cancelled).toEqual([3]);

    const first = queue.get(1)!;
    queue.delete(1);
    first(16);
    expect(ran).toEqual(["a"]);

    dispose();
    expect(cancelled).toEqual([3, 2, 4]);
    expect(queue.size).toBe(0);

    frames.schedule(() => ran.push("after-dispose"));
    expect(queue.size).toBe(0);
  });

  it("cancels scheduleAnimationFrame on effect re-run and disposal", () => {
    let nextId = 1;
    const queue = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      cancelled.push(id);
      queue.delete(id);
    });

    const ran: number[] = [];
    const [tick, setTick] = createSignal(1);
    const dispose = createRoot((d) => {
      createEffect(
        () => tick(),
        (current) => scheduleAnimationFrame(() => ran.push(current)),
      );
      return d;
    });
    flush();

    setTick(2);
    flush();
    expect(cancelled).toEqual([1]);
    dispose();
    expect(cancelled).toEqual([1, 2]);
    expect(ran).toEqual([]);
  });
});

describe("createTimeouts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("supports schedule, replace, and cancels pending timers on disposal", () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    const { timers, dispose } = createRoot((dispose) => ({
      timers: createTimeouts(),
      dispose,
    }));

    timers.schedule(() => ran.push("a"), 50);
    timers.replace(() => ran.push("r1"), 100);
    timers.replace(() => ran.push("r2"), 100);
    vi.advanceTimersByTime(60);
    expect(ran).toEqual(["a"]);

    dispose();
    vi.advanceTimersByTime(200);
    expect(ran).toEqual(["a"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
