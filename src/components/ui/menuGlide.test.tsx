import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Select } from "./Select";
import rows from "./MenuRows.module.css";
import { attachMenuGlide } from "./menuGlide";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  stubMatchMedia((query) => query === "(any-hover: hover)");
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 100, 30),
  );
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let at = 0;
const move = (el: Element) =>
  el.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      clientX: ++at,
      clientY: at,
      pointerType: "mouse",
    }),
  );
const shown = () =>
  document.querySelector("[data-hover-glide-plane]")?.hasAttribute("data-shown") ?? false;

it("glides over Select options, rests on the selected one, and hands off to the keyboard", async () => {
  dispose = render(
    () => (
      <Select
        value="b"
        options={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
          { value: "c", label: "C" },
          { value: "d", label: "D", disabled: true },
        ]}
        onChange={() => {}}
      />
    ),
    host,
  );
  const trigger = host.querySelector("button")!;
  trigger.click();
  flush();
  const list = document.querySelector<HTMLElement>('[role="listbox"]')!;
  const options = list.querySelectorAll('[role="option"]');
  const a = must(options[0], "option a");
  const b = must(options[1], "option b");
  const c = must(options[2], "option c");
  expect(list.getAttribute("data-hover-glide")).toBe("cursor");
  move(a);
  move(a);
  flush();
  await Promise.resolve();
  expect(shown()).toBe(true);
  expect(a.hasAttribute("data-hover-glide-row")).toBe(true);
  move(b);
  flush();
  await Promise.resolve();
  expect(shown()).toBe(false);
  move(c);
  flush();
  await Promise.resolve();
  expect(shown()).toBe(true);
  trigger.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
  );
  flush();
  await Promise.resolve();
  expect(shown()).toBe(false);
  expect(list.querySelector("[data-hover-glide-row]")).toBeNull();
  expect(b.getAttribute("data-active")).toBe("true");
});

it("turns danger when a menu row arms under the pointer", async () => {
  const list = document.createElement("div");
  const row = document.createElement("button");
  row.className = must(rows.row, "rows.row");
  list.append(row);
  host.append(list);
  const handle = attachMenuGlide(list);
  move(row);
  const plane = list.querySelector<HTMLElement>("[data-hover-glide-plane]")!;
  expect(plane.dataset.tone).toBeUndefined();
  row.classList.add(must(rows.rowDanger, "rows.rowDanger"));
  await Promise.resolve();
  expect(plane.dataset.tone).toBe("danger");
  handle.stop();
});
