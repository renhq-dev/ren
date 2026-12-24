import { batch, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTION_PENDING_DELAY_MS,
  createDelayedPending,
  PENDING_MIN_VISIBLE_MS,
  type DelayedPendingOptions,
} from "./pending";

describe("createDelayedPending", () => {
  let dispose = () => {};

  const setup = (initial: boolean, delayMs?: number, options?: DelayedPendingOptions) => {
    const [busy, setBusy] = createSignal(initial);
    const pending = createRoot((d) => {
      dispose = d;
      return createDelayedPending(busy, delayMs, undefined, options);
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

  it("clears synchronously for render observers when minVisibleMs is omitted", () => {
    const [busy, setBusy] = createSignal(true);
    const seen: boolean[] = [];
    createRoot((d) => {
      dispose = d;
      const pending = createDelayedPending(busy);
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
      createRenderEffect(() => {
        if (!busy()) seen.push(pending());
      });
      setBusy(false);
    });
    expect(seen).toEqual([false]);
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

  describe("with minVisibleMs", () => {
    it("skips the hold when work finishes before the show delay", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      vi.advanceTimersByTime(180);
      setBusy(false);
      expect(pending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("holds a shown spinner until minVisibleMs has elapsed", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + 30);
      expect(pending()).toBe(true);
      setBusy(false);
      expect(pending()).toBe(true);
      vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS - 31);
      expect(pending()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(pending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("turns off at once when work already lasted longer than minVisibleMs", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + PENDING_MIN_VISIBLE_MS);
      setBusy(false);
      expect(pending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("cancels the hold and keeps showing when new work starts mid-hold", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + 30);
      setBusy(false);
      vi.advanceTimersByTime(100);
      setBusy(true);
      vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS);
      expect(pending()).toBe(true);
      setBusy(false);
      expect(pending()).toBe(false);
    });

    it("clears a pending hold timer on disposal", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + 30);
      setBusy(false);
      expect(pending()).toBe(true);
      dispose();
      expect(vi.getTimerCount()).toBe(0);
      expect(pending()).toBe(false);
    });
  });
});
