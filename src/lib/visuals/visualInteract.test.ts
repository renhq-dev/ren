import { describe, expect, it, vi } from "vitest";
import { createVisualRevealGate, VISUAL_SRCDOC_REVEAL_FALLBACK_MS } from "./visualInteract";

function createFakeRevealTimers() {
  let nextTimerId = 1;
  let nextFrameId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const frames = new Map<number, () => void>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextTimerId++;
        timers.set(id, { fn, ms });
        return id;
      },
      clearTimeout: (id: number) => {
        timers.delete(id);
      },
      requestAnimationFrame: (fn: () => void) => {
        const id = nextFrameId++;
        frames.set(id, fn);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        frames.delete(id);
      },
    },
    pendingTimers: () => Array.from(timers.values()).map((t) => t.ms),
    pendingFrames: () => frames.size,
    flushTimers: () => {
      const pending = Array.from(timers.entries());
      timers.clear();
      for (const [, entry] of pending) entry.fn();
    },
    flushFrames: () => {
      const pending = Array.from(frames.entries());
      frames.clear();
      for (const [, fn] of pending) fn();
    },
  };
}

describe("createVisualRevealGate", () => {
  it("guarantees reveal via immediate onLoad, a 350ms srcdoc mount fallback, and slow-URL src loading retention", () => {
    const fake = createFakeRevealTimers();
    const onReady = vi.fn();
    const srcdocGate = createVisualRevealGate(onReady, fake.timers);
    srcdocGate.onFrameMount(true);
    expect(fake.pendingTimers()).toEqual([VISUAL_SRCDOC_REVEAL_FALLBACK_MS]);
    expect(srcdocGate.isReady()).toBe(false);
    fake.flushTimers();
    expect(fake.pendingFrames()).toBe(1);
    fake.flushFrames();
    expect(srcdocGate.isReady()).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(1);

    const urlFake = createFakeRevealTimers();
    const onUrlReady = vi.fn();
    const urlGate = createVisualRevealGate(onUrlReady, urlFake.timers);
    urlGate.onFrameMount(false);
    expect(urlFake.pendingTimers()).toEqual([]);
    expect(urlGate.isReady()).toBe(false);
    urlGate.reveal();
    expect(urlFake.pendingFrames()).toBe(1);
    urlFake.flushFrames();
    expect(urlGate.isReady()).toBe(true);
    expect(onUrlReady).toHaveBeenCalledTimes(1);

    const replaceFake = createFakeRevealTimers();
    const onReplacedReady = vi.fn();
    const replacedGate = createVisualRevealGate(onReplacedReady, replaceFake.timers);
    replacedGate.onFrameMount(true);
    expect(replaceFake.pendingTimers()).toEqual([VISUAL_SRCDOC_REVEAL_FALLBACK_MS]);
    replacedGate.dispose();
    expect(replaceFake.pendingTimers()).toEqual([]);
    replaceFake.flushTimers();
    replaceFake.flushFrames();
    expect(replacedGate.isReady()).toBe(false);
    expect(onReplacedReady).not.toHaveBeenCalled();
  });
});
