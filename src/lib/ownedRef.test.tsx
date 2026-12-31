import { render } from "@solidjs/web";
import { createSignal, flush, Show } from "solid-js";
import { expect, it } from "vitest";
import { ownedRef } from "./ownedRef";

function mount() {
  const host = document.createElement("div");
  const [shown, setShown] = createSignal(true);
  const [current, setCurrent] = createSignal<HTMLButtonElement>();
  const released: HTMLElement[] = [];
  const dispose = render(
    () => (
      <Show when={shown()}>
        <button
          ref={ownedRef((el) => {
            setCurrent(el);
            return () => {
              released.push(el);
              setCurrent(undefined);
            };
          })}
        >
          Action
        </button>
      </Show>
    ),
    host,
  );
  return { host, setShown, current, released, dispose };
}

it("releases each ref on removal and can update the parent while unmounting", () => {
  const { host, setShown, current, released, dispose } = mount();
  flush();
  const first = host.querySelector("button");
  expect(current()).toBe(first);
  setShown(false);
  flush();
  expect(current()).toBeUndefined();
  expect(released).toEqual([first]);
  setShown(true);
  flush();
  const second = host.querySelector("button");
  expect(current()).toBe(second);
  dispose();
  flush();
  expect(released).toEqual([first, second]);
  expect(current()).toBeUndefined();
});

it("still releases bindings when disposed before onSettled flushes and tolerates unowned calls", async () => {
  const host = document.createElement("div");
  const released: HTMLElement[] = [];
  const dispose = render(
    () => (
      <button
        ref={ownedRef((el) => {
          return () => released.push(el);
        })}
      >
        Early
      </button>
    ),
    host,
  );
  const button = host.querySelector("button");
  dispose();
  await Promise.resolve();
  expect(released).toEqual([button]);

  const unownedEl = document.createElement("div");
  let unownedReleased = 0;
  const unownedRef = ownedRef<HTMLDivElement>(() => () => {
    unownedReleased += 1;
  });
  expect(() => unownedRef(unownedEl)).not.toThrow();
  expect(unownedReleased).toBe(0);
});
