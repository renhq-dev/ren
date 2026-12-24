import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preloadSoon } from "./idle";

const disposers: Array<() => void> = [];

function register(load: () => Promise<unknown>): () => void {
  let dispose!: () => void;
  createRoot((d) => {
    dispose = d;
    preloadSoon(load);
  });
  disposers.push(dispose);
  return dispose;
}

function stubIdleCallback() {
  let nextId = 1;
  const pending = new Map<number, IdleRequestCallback>();
  const requestIdleCallback = vi.fn((cb: IdleRequestCallback) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });
  const cancelIdleCallback = vi.fn((id: number) => {
    pending.delete(id);
  });
  vi.stubGlobal("requestIdleCallback", requestIdleCallback);
  vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);
  const runNext = async () => {
    const first = pending.entries().next();
    if (first.done) return false;
    const [id, cb] = first.value;
    pending.delete(id);
    cb({ didTimeout: false, timeRemaining: () => 50 });
    for (let i = 0; i < 4; i++) await Promise.resolve();
    return true;
  };
  return { pending, requestIdleCallback, cancelIdleCallback, runNext };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("preloadSoon", () => {
  it("runs queued loaders sequentially in FIFO order after 1500ms, yielding with requestIdleCallback between loaders", async () => {
    const idle = stubIdleCallback();
    const order: string[] = [];
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();

    register(() => {
      order.push("first");
      return first.promise;
    });
    register(() => {
      order.push("second");
      return second.promise;
    });
    register(async () => {
      order.push("third");
    });

    await vi.advanceTimersByTimeAsync(1499);
    expect(order).toEqual([]);
    expect(idle.requestIdleCallback).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(["first"]);
    expect(idle.requestIdleCallback).not.toHaveBeenCalled();

    first.resolve();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(idle.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["first"]);

    await idle.runNext();
    expect(order).toEqual(["first", "second"]);
    expect(idle.requestIdleCallback).toHaveBeenCalledTimes(1);

    second.resolve();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(idle.requestIdleCallback).toHaveBeenCalledTimes(2);

    await idle.runNext();
    expect(order).toEqual(["first", "second", "third"]);
    expect(idle.pending.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("falls back to a 50ms timeout between loaders when requestIdleCallback is unavailable", async () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.stubGlobal("cancelIdleCallback", undefined);
    const order: string[] = [];

    register(async () => {
      order.push("a");
    });
    register(async () => {
      order.push("b");
    });

    await vi.advanceTimersByTimeAsync(1500);
    expect(order).toEqual(["a"]);

    await vi.advanceTimersByTimeAsync(49);
    expect(order).toEqual(["a"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(["a", "b"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels queued entries on cleanup and leaves zero active timers or idle callbacks when emptied", async () => {
    const idle = stubIdleCallback();
    const ran: string[] = [];

    const disposeA = register(async () => {
      ran.push("a");
    });
    expect(vi.getTimerCount()).toBe(1);
    disposeA();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(ran).toEqual([]);

    register(async () => {
      ran.push("first");
    });
    const disposeSecond = register(async () => {
      ran.push("second");
    });

    await vi.advanceTimersByTimeAsync(1500);
    expect(ran).toEqual(["first"]);
    expect(idle.pending.size).toBe(1);

    disposeSecond();
    expect(idle.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(idle.pending.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels only the disposed owner when the same loader function is registered twice", async () => {
    const idle = stubIdleCallback();
    const shared = vi.fn(async () => {});

    const disposeFirst = register(shared);
    register(shared);
    disposeFirst();

    await vi.advanceTimersByTimeAsync(1500);
    expect(shared).toHaveBeenCalledTimes(1);
    expect(idle.pending.size).toBe(0);
  });

  it("swallows sync throws and rejections without blocking subsequent loaders, and delays late batches again", async () => {
    const idle = stubIdleCallback();
    const ran: string[] = [];

    register(() => {
      ran.push("throw");
      throw new Error("boom");
    });
    register(async () => {
      ran.push("reject");
      throw new Error("nope");
    });
    register(async () => {
      ran.push("ok");
    });

    await vi.advanceTimersByTimeAsync(1500);
    expect(ran).toEqual(["throw"]);

    await idle.runNext();
    expect(ran).toEqual(["throw", "reject"]);

    await idle.runNext();
    expect(ran).toEqual(["throw", "reject", "ok"]);
    expect(idle.pending.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    register(async () => {
      ran.push("late");
    });
    await vi.advanceTimersByTimeAsync(1499);
    expect(ran).toEqual(["throw", "reject", "ok"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(ran).toEqual(["throw", "reject", "ok", "late"]);
  });
});
