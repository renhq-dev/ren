import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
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
    flush();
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
    flush();
    setBusy(true);
    flush();
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(1);
    flush();
    expect(pending()).toBe(true);
  });

  it("turns off at once when the work ends", () => {
    const { pending, setBusy } = setup(true);
    flush();
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
    flush();
    expect(pending()).toBe(true);
    setBusy(false);
    flush();
    expect(pending()).toBe(false);
  });

  it.each([0, PENDING_MIN_VISIBLE_MS])(
    "clears on the first idle render after a %d ms hold",
    (minVisibleMs) => {
      const [busy, setBusy] = createSignal(true);
      const seen: boolean[] = [];
      createRoot((d) => {
        dispose = d;
        const pending = createDelayedPending(busy, ACTION_PENDING_DELAY_MS, undefined, {
          minVisibleMs,
        });
        createRenderEffect(
          () => (busy() ? null : pending()),
          (value) => {
            if (value !== null) seen.push(value);
          },
        );
      });
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + minVisibleMs);
      flush();
      setBusy(false);
      flush();
      expect(seen).toEqual([false]);
    },
  );

  it("never shows for work that ends early, and starts the next wait from zero", () => {
    const { pending, setBusy } = setup(true);
    flush();
    vi.advanceTimersByTime(200);
    flush();
    setBusy(false);
    flush();
    expect(vi.getTimerCount()).toBe(0);
    setBusy(true);
    flush();
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(1);
    flush();
    expect(pending()).toBe(true);
  });

  it("keeps one wait going while one kind of work hands over to the next", () => {
    const [switching, setSwitching] = createSignal(true);
    const [loading, setLoading] = createSignal(false);
    const pending = createRoot((d) => {
      dispose = d;
      return createDelayedPending(() => switching() || loading());
    });
    flush();
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 10);
    flush();
    setSwitching(false);
    setLoading(true);
    flush();
    vi.advanceTimersByTime(10);
    flush();
    expect(pending()).toBe(true);
  });

  it("accepts a longer delay", () => {
    const { pending } = setup(true, 650);
    flush();
    vi.advanceTimersByTime(649);
    flush();
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(1);
    flush();
    expect(pending()).toBe(true);
  });

  describe("with a wait that began earlier", () => {
    const setupFrom = (initial: boolean, waitedMs: number) => {
      const startedAt = performance.now();
      vi.advanceTimersByTime(waitedMs);
      flush();
      const [busy, setBusy] = createSignal(initial);
      const pending = createRoot((d) => {
        dispose = d;
        return createDelayedPending(busy, ACTION_PENDING_DELAY_MS, startedAt);
      });
      flush();
      return { pending, setBusy };
    };

    it("waits only for what is left of the delay", () => {
      const { pending } = setupFrom(true, 200);
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 201);
      flush();
      expect(pending()).toBe(false);
      vi.advanceTimersByTime(1);
      flush();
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
      flush();
      setBusy(true);
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
      flush();
      expect(pending()).toBe(false);
      vi.advanceTimersByTime(1);
      flush();
      expect(pending()).toBe(true);
    });

    it("ignores the earlier start when nothing is loading yet", () => {
      const { pending, setBusy } = setupFrom(false, 900);
      setBusy(true);
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
      flush();
      expect(pending()).toBe(false);
    });
  });

  it("leaves no timer behind", () => {
    const { pending } = setup(true);
    flush();
    dispose();
    flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(pending()).toBe(false);
  });

  describe("with minVisibleMs", () => {
    it("skips the hold when work finishes before the show delay", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      flush();
      vi.advanceTimersByTime(180);
      flush();
      setBusy(false);
      flush();
      expect(pending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("holds a shown spinner until minVisibleMs has elapsed", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + 30);
      flush();
      expect(pending()).toBe(true);
      setBusy(false);
      flush();
      expect(pending()).toBe(true);
      vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS - 31);
      flush();
      expect(pending()).toBe(true);
      vi.advanceTimersByTime(1);
      flush();
      expect(pending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("turns off at once when work already lasted longer than minVisibleMs", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + PENDING_MIN_VISIBLE_MS);
      flush();
      setBusy(false);
      flush();
      expect(pending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("cancels the hold and keeps showing when new work starts mid-hold", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + 30);
      flush();
      setBusy(false);
      flush();
      vi.advanceTimersByTime(100);
      flush();
      setBusy(true);
      flush();
      vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS);
      flush();
      expect(pending()).toBe(true);
      setBusy(false);
      flush();
      expect(pending()).toBe(false);
    });

    it("clears a pending hold timer on disposal", () => {
      const { pending, setBusy } = setup(true, ACTION_PENDING_DELAY_MS, {
        minVisibleMs: PENDING_MIN_VISIBLE_MS,
      });
      flush();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS + 30);
      flush();
      setBusy(false);
      flush();
      expect(pending()).toBe(true);
      dispose();
      flush();
      expect(vi.getTimerCount()).toBe(0);
      expect(pending()).toBe(false);
    });
  });
});
