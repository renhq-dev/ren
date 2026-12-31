import {
  flush,
  createEffect,
  Errored,
  untrack,
  createRoot,
  createSignal,
  onCleanup,
} from "solid-js";
import { expect, it, vi } from "vitest";
import { observeHosts } from "./observeHosts";

it("tracks key and client independently of metadata, order and setup reads", () => {
  const client = {};
  const a = { key: "a", client, label: "A" };
  const b = { key: "b", client, label: "B" };
  const [entries, setEntries] = createSignal([a, b]);
  const [tick, setTick] = createSignal(0);
  const read = vi.fn();
  const opened = vi.fn();
  const released = vi.fn();
  const updates = vi.fn();
  const dispose = createRoot((dispose) => {
    observeHosts(
      () => {
        read();
        return entries();
      },
      ({ key }, _current, setup) => {
        opened(key);
        untrack(tick);
        setup(() =>
          createEffect(tick, (n) => {
            updates(key, n);
          }),
        );
        return () => released(key);
      },
    );
    return dispose;
  });
  flush();

  setTick(1);
  flush();
  expect(read).toHaveBeenCalledOnce();
  setEntries([b, { ...a, label: "New" }]);
  flush();
  expect(opened.mock.calls).toEqual([["a"], ["b"]]);
  expect(released).not.toHaveBeenCalled();
  setEntries([a]);
  flush();
  expect(released.mock.calls).toEqual([["b"]]);
  updates.mockClear();
  setTick(2);
  flush();
  expect(updates.mock.calls).toEqual([["a", 2]]);
  dispose();
  flush();
  expect(released.mock.calls).toEqual([["b"], ["a"]]);
});

it("invalidates each opening before release and ignores late work even on same-client rejoin", async () => {
  const first = { key: "a", client: {} };
  const next = { key: "a", client: {} };
  const [entries, setEntries] = createSignal([first]);
  const released: boolean[] = [];
  const applied: number[] = [];
  const work: Promise<void>[] = [];
  const dispose = createRoot((dispose) => {
    observeHosts(entries, (_, current) => {
      const index = work.length;
      work.push(
        Promise.resolve().then(() => {
          if (current()) applied.push(index);
        }),
      );
      return () => released.push(current());
    });
    return dispose;
  });
  flush();

  setEntries([next]);
  flush();
  setEntries([]);
  flush();
  setEntries([next]);
  flush();
  await Promise.all(work);
  expect(applied).toEqual([2]);
  expect(released).toEqual([false, false]);
  dispose();
  flush();
  expect(released).toEqual([false, false, false]);
});

it("invalidates and releases a partially opened host before propagating its error", () => {
  const released = vi.fn();
  const caught = vi.fn();
  const [entries, setEntries] = createSignal<{ key: string; client: object }[]>([]);
  const dispose = createRoot((dispose) => {
    Errored({
      get children() {
        observeHosts(entries, (_, current, setup) => {
          setup(() => onCleanup(() => released(current())));
          throw new Error("open failed");
        });
        return null;
      },
      fallback: (error) => {
        caught(error());
        return null;
      },
    });
    return dispose;
  });
  flush();
  setEntries([{ key: "a", client: {} }]);
  flush();
  expect(caught).toHaveBeenCalledWith(new Error("open failed"));
  expect(released.mock.calls).toEqual([[false]]);
  dispose();
  flush();
  expect(released).toHaveBeenCalledOnce();
});
