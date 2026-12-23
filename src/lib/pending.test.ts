import { batch, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS, createDelayedPending } from "./pending";

describe("createDelayedPending", () => {
  let dispose = () => {};

  const setup = (initial: boolean, delayMs?: number) => {
    const [busy, setBusy] = createSignal(initial);
    const pending = createRoot((d) => {
      dispose = d;
      return createDelayedPending(busy, delayMs);
    });
    return { pending, setBusy };
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
  });

  it("stays off until the delay has passed", () => {
    const { pending, setBusy } = setup(false);
    setBusy(true);
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(pending()).toBe(true);
  });

  it("turns off at once when the work ends", () => {
    const { pending, setBusy } = setup(true);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
    expect(pending()).toBe(true);
    setBusy(false);
    expect(pending()).toBe(false);
  });

  it("never shows for work that ends early, and starts the next wait from zero", () => {
    const { pending, setBusy } = setup(true);
    vi.advanceTimersByTime(200);
    setBusy(false);
    expect(vi.getTimerCount()).toBe(0);
    setBusy(true);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(pending()).toBe(true);
  });

  it("keeps one wait going while one kind of work hands over to the next", () => {
    const [switching, setSwitching] = createSignal(true);
    const [loading, setLoading] = createSignal(false);
    const pending = createRoot((d) => {
      dispose = d;
      return createDelayedPending(() => switching() || loading());
    });
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 10);
    batch(() => {
      setSwitching(false);
      setLoading(true);
    });
    vi.advanceTimersByTime(10);
    expect(pending()).toBe(true);
  });

  it("accepts a longer delay", () => {
    const { pending } = setup(true, 650);
    vi.advanceTimersByTime(649);
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(pending()).toBe(true);
  });

  describe("with a wait that began earlier", () => {
    const setupFrom = (initial: boolean, waitedMs: number) => {
      const startedAt = performance.now();
      vi.advanceTimersByTime(waitedMs);
      const [busy, setBusy] = createSignal(initial);
      const pending = createRoot((d) => {
        dispose = d;
        return createDelayedPending(busy, ACTION_PENDING_DELAY_MS, startedAt);
      });
      return { pending, setBusy };
    };

    it("waits only for what is left of the delay", () => {
      const { pending } = setupFrom(true, 200);
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 201);
      expect(pending()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(pending()).toBe(true);
    });

    it("shows at once when the delay has already passed", () => {
      const { pending } = setupFrom(true, 900);
      expect(pending()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("gives every later wait the full delay", () => {
      const { pending, setBusy } = setupFrom(true, 900);
      setBusy(false);
      setBusy(true);
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
      expect(pending()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(pending()).toBe(true);
    });

    it("ignores the earlier start when nothing is loading yet", () => {
      const { pending, setBusy } = setupFrom(false, 900);
      setBusy(true);
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
      expect(pending()).toBe(false);
    });
  });

  it("leaves no timer behind", () => {
    const { pending } = setup(true);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(pending()).toBe(false);
  });
});
