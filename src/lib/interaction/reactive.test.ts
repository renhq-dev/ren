import { createRoot, createSignal, flush, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindDeferredFocus,
  bindEvent,
  bindObserver,
  bindScrollReset,
  createKeyedSignal,
} from "./reactive";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createKeyedSignal", () => {
  it("resets synchronously when the key changes, including when returning to a previous key", () => {
    const { value, setKey, setValue, dispose } = createRoot((dispose) => {
      const [key, setKey] = createSignal("a");
      const [value, setValue] = createKeyedSignal<string | null, string>(key, () => null);
      return { value, setKey, setValue, dispose };
    });

    expect(value()).toBeNull();
    setValue("draft-a");
    flush();
    expect(value()).toBe("draft-a");

    setKey("b");
    flush();
    expect(value()).toBeNull();

    setValue("draft-b");
    flush();
    expect(value()).toBe("draft-b");

    setKey("a");
    flush();
    expect(value()).toBeNull();

    dispose();
  });

  it("supports functional updates and resets cleanly before subsequent writes on a new key", () => {
    const { count, setKey, setCount, dispose } = createRoot((dispose) => {
      const [key, setKey] = createSignal("k1");
      const [count, setCount] = createKeyedSignal(key, (k) => k.length);
      return { count, setKey, setCount, dispose };
    });

    expect(count()).toBe(2);
    setCount((prev) => prev + 3);
    flush();
    expect(count()).toBe(5);

    setKey("next");
    flush();
    setCount((prev) => prev + 10);
    flush();
    expect(count()).toBe(14);

    dispose();
  });

  it("does not subscribe resets to signals read inside initial", () => {
    const { value, setKey, setValue, setFallback, dispose } = createRoot((dispose) => {
      const [key, setKey] = createSignal("a");
      const [fallback, setFallback] = createSignal("init-1");
      const [value, setValue] = createKeyedSignal(key, () => fallback());
      return { value, setKey, setValue, setFallback, dispose };
    });

    expect(value()).toBe("init-1");
    setValue("edited");
    setFallback("init-2");
    flush();
    expect(value()).toBe("edited");

    setKey("b");
    flush();
    expect(value()).toBe("init-2");

    dispose();
  });
});

describe("bindEvent", () => {
  it("attaches, rebinds on target change, and removes listeners on cleanup", () => {
    const a = new EventTarget();
    const b = new EventTarget();
    const received: string[] = [];
    const onEvent = (e: Event) => received.push(e.type);

    const { setTarget, dispose } = createRoot((stop) => {
      const [target, setTarget] = createSignal<EventTarget | null>(a);
      bindEvent(target, "ping", onEvent);
      return { setTarget, dispose: stop };
    });
    flush();

    a.dispatchEvent(new Event("ping"));
    expect(received).toEqual(["ping"]);

    setTarget(b);
    flush();
    a.dispatchEvent(new Event("ping"));
    b.dispatchEvent(new Event("ping"));
    expect(received).toEqual(["ping", "ping"]);

    setTarget(null);
    flush();
    b.dispatchEvent(new Event("ping"));
    expect(received).toEqual(["ping", "ping"]);

    setTarget(a);
    flush();
    dispose();
    a.dispatchEvent(new Event("ping"));
    expect(received).toEqual(["ping", "ping"]);
  });
});

describe("bindObserver", () => {
  it("attaches when truthy, cleans up when switching or falsy, and ignores reads inside attach", () => {
    const events: string[] = [];
    const [inner, setInner] = createSignal(0);

    const { setSource, dispose } = createRoot((stop) => {
      const [source, setSource] = createSignal<string | null | false>(null);
      bindObserver(source, (value) => {
        events.push(`attach:${value}:${inner()}`);
        return () => events.push(`detach:${value}`);
      });
      return { setSource, dispose: stop };
    });
    flush();

    expect(events).toEqual([]);
    setSource("one");
    flush();
    expect(events).toEqual(["attach:one:0"]);

    setInner(1);
    flush();
    expect(events).toEqual(["attach:one:0"]);

    setSource("two");
    flush();
    expect(events).toEqual(["attach:one:0", "detach:one", "attach:two:1"]);

    setSource(false);
    flush();
    expect(events).toEqual(["attach:one:0", "detach:one", "attach:two:1", "detach:two"]);

    setSource("three");
    flush();
    dispose();
    expect(events).toEqual([
      "attach:one:0",
      "detach:one",
      "attach:two:1",
      "detach:two",
      "attach:three:1",
      "detach:three",
    ]);
  });

  it("supports deferred binding to skip the initial value", () => {
    const seen: string[] = [];
    const { setSource, dispose } = createRoot((stop) => {
      const [source, setSource] = createSignal<string | null>("initial");
      bindObserver(
        source,
        (value) => {
          seen.push(value);
        },
        { defer: true },
      );
      return { setSource, dispose: stop };
    });
    flush();

    expect(seen).toEqual([]);
    setSource("next");
    flush();
    expect(seen).toEqual(["next"]);
    dispose();
  });

  it("does not re-attach when upstream signals change without changing the resolved value", () => {
    const attach = vi.fn();
    const { setDetail, dispose } = createRoot((stop) => {
      const [connected] = createSignal(true);
      const [detail, setDetail] = createSignal({ id: 1, ready: true });
      bindObserver(
        () => connected() && detail().ready,
        () => {
          attach();
        },
      );
      return { setDetail, dispose: stop };
    });
    flush();

    expect(attach).toHaveBeenCalledTimes(1);
    setDetail({ id: 2, ready: true });
    flush();
    expect(attach).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("ignores non-function return values from void-typed callbacks such as signal setters", () => {
    const { setTrigger, state, dispose } = createRoot((stop) => {
      const [trigger, setTrigger] = createSignal(false);
      const [state, setState] = createSignal({ value: 0 });
      const callback: () => void = () => setState({ value: 1 });
      bindObserver(trigger, callback);
      return { setTrigger, state, dispose: stop };
    });
    flush();

    setTrigger(true);
    flush();
    expect(untrack(state)).toEqual({ value: 1 });
    expect(() => {
      setTrigger(false);
      flush();
    }).not.toThrow();
    expect(() => dispose()).not.toThrow();
  });
});

describe("bindDeferredFocus", () => {
  it("schedules focus on change and cancels superseded or disposed frames", () => {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      queue.push(cb);
      return queue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      queue[id - 1] = () => {};
    });

    const first = { focus: vi.fn() } as unknown as HTMLElement;
    const second = { focus: vi.fn() } as unknown as HTMLElement;

    const { setDepth, dispose } = createRoot((stop) => {
      const [depth, setDepth] = createSignal(0);
      bindDeferredFocus(depth, (next, prev) =>
        next > (prev ?? 0) ? (next === 1 ? first : second) : null,
      );
      return { setDepth, dispose: stop };
    });
    flush();

    expect(queue).toHaveLength(0);
    setDepth(1);
    flush();
    expect(queue).toHaveLength(1);
    setDepth(2);
    flush();
    expect(queue).toHaveLength(2);

    for (const cb of queue) cb(0);
    expect(first.focus).not.toHaveBeenCalled();
    expect(second.focus).toHaveBeenCalledWith({ preventScroll: true });

    setDepth(3);
    flush();
    dispose();
    queue.at(-1)?.(0);
    expect(second.focus).toHaveBeenCalledTimes(1);
  });
});

describe("bindScrollReset", () => {
  it("resets scrollTop to 0 when the key changes", () => {
    const el = { scrollTop: 120 } as unknown as HTMLElement;
    const { setKey, dispose } = createRoot((stop) => {
      const [key, setKey] = createSignal("c1");
      bindScrollReset(() => el, key);
      return { setKey, dispose: stop };
    });
    flush();

    expect(el.scrollTop).toBe(120);
    setKey("c2");
    flush();
    expect(el.scrollTop).toBe(0);
    dispose();
  });
});
