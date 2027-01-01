import { afterEach, expect, it, vi } from "vitest";
import { observeSize } from "./observeSize";

afterEach(() => vi.unstubAllGlobals());

it("measures connected targets immediately by default even without ResizeObserver", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const measure = vi.fn();
  const detached = document.createElement("div");
  observeSize([detached], measure)();
  expect(measure).not.toHaveBeenCalled();
  const stop = observeSize([detached, document.body], measure);
  expect(measure).toHaveBeenCalledExactlyOnceWith();
  stop();
});

it("defers measurement until delivery and keeps each target's box through registration and cleanup", () => {
  const observe = vi.fn();
  const unobserve = vi.fn();
  const disconnect = vi.fn();
  let deliver!: (entries: Pick<ResizeObserverEntry, "target">[]) => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: typeof deliver) {
        deliver = callback;
      }
      observe = observe;
      unobserve = unobserve;
      disconnect = disconnect;
    },
  );
  const measure = vi.fn();
  const panel = document.createElement("div");
  const stop = observeSize([document.body], measure, { immediate: false });
  stop.observe(panel, { box: "border-box" });
  expect(observe.mock.calls).toEqual([[document.body], [panel, { box: "border-box" }]]);
  expect(measure).not.toHaveBeenCalled();
  const entries = [{ target: panel }, { target: document.body }];
  deliver(entries);
  expect(measure).toHaveBeenCalledExactlyOnceWith(entries);
  stop.unobserve(panel);
  expect(unobserve).toHaveBeenCalledExactlyOnceWith(panel);
  stop();
  expect(disconnect).toHaveBeenCalledOnce();

  observe.mockClear();
  const borders = observeSize([panel], measure, { box: "border-box", immediate: false });
  borders.observe(document.body);
  expect(observe.mock.calls).toEqual([
    [panel, { box: "border-box" }],
    [document.body, { box: "border-box" }],
  ]);
  borders();
});
