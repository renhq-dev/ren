import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PaneResizer } from "./PaneResizer";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

let dispose = () => {};

beforeEach(() => {
  stubMatchMedia();
});
afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(side: "left" | "right") {
  const [width, setWidth] = createSignal(300);
  const layout = { draggingPane: () => null, startPaneResize: vi.fn(), resetPaneWidth: vi.fn() };
  dispose = render(
    () => (
      <PaneResizer
        side={side}
        layout={layout}
        min={200}
        max={500}
        width={width()}
        onResizeBy={(delta) => setWidth((w) => w + delta)}
      />
    ),
    document.body,
  );
  const separator = document.body.querySelector<HTMLElement>('[role="separator"]')!;
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    separator.dispatchEvent(event);
    flushSync();
    return { value: separator.getAttribute("aria-valuenow"), prevented: event.defaultPrevented };
  };
  return { separator, layout, press };
}

it.each([
  { side: "left" as const, right: "316", shiftRight: "364" },
  { side: "right" as const, right: "284", shiftRight: "236" },
])(
  "moves the $side divider with Arrow, Shift+Arrow, Home, and End",
  ({ side, right, shiftRight }) => {
    const { press } = mount(side);
    expect(press("ArrowRight")).toEqual({ value: right, prevented: true });
    expect(press("ArrowLeft")).toEqual({ value: "300", prevented: true });
    expect(press("ArrowRight", { shiftKey: true })).toEqual({ value: shiftRight, prevented: true });
    expect(press("Home")).toEqual({ value: "200", prevented: true });
    expect(press("End")).toEqual({ value: "500", prevented: true });
    expect(press("ArrowRight", { metaKey: true })).toEqual({ value: "500", prevented: false });
    expect(press("ArrowLeft", { ctrlKey: true })).toEqual({ value: "500", prevented: false });
    expect(press("ArrowLeft", { altKey: true })).toEqual({ value: "500", prevented: false });
    expect(press("Home", { shiftKey: true })).toEqual({ value: "500", prevented: false });
    expect(press("a")).toEqual({ value: "500", prevented: false });
  },
);

it("drags and resets its own pane by double-click, Enter, or 0", () => {
  const { separator, layout, press } = mount("right");
  separator.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 400, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("pointermove", { bubbles: true, clientX: 440, clientY: 200 }),
  );
  separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  flushSync();
  expect(layout.startPaneResize).toHaveBeenCalledWith("right", expect.any(Event));
  expect(layout.resetPaneWidth).toHaveBeenNthCalledWith(1, "right", { fromDoubleClick: true });

  expect(press("Enter")).toEqual({ value: "300", prevented: true });
  expect(press("0")).toEqual({ value: "300", prevented: true });
  expect(press("Enter", { repeat: true })).toEqual({ value: "300", prevented: true });
  expect(layout.resetPaneWidth).toHaveBeenCalledTimes(3);
  expect(layout.resetPaneWidth).toHaveBeenNthCalledWith(2, "right");
  expect(layout.resetPaneWidth).toHaveBeenNthCalledWith(3, "right");
});

it("ignores IME keyCode 229 keyboard events", () => {
  const { separator } = mount("left");
  const ev = new KeyboardEvent("keydown", {
    key: "ArrowRight",
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(ev, "keyCode", { value: 229 });
  separator.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(false);
  expect(separator.getAttribute("aria-valuenow")).toBe("300");
});

it("offers a single-pointer width step and reset menu on click/contextmenu without opening after a drag or double-click", async () => {
  vi.useFakeTimers();
  const { separator, layout } = mount("left");

  separator.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 260, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("pointermove", { bubbles: true, clientX: 290, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("click", { bubbles: true, detail: 1, clientX: 290, clientY: 200 }),
  );
  await vi.advanceTimersByTimeAsync(300);
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).toBeNull();

  separator.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 260, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("click", { bubbles: true, detail: 1, clientX: 260, clientY: 200 }),
  );
  flushSync();
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).toBeNull();
  await vi.advanceTimersByTimeAsync(350);
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).toBeNull();
  separator.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 260, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("click", { bubbles: true, detail: 2, clientX: 260, clientY: 200 }),
  );
  separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(600);
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).toBeNull();
  expect(layout.resetPaneWidth).toHaveBeenCalledWith("left", { fromDoubleClick: true });
  layout.resetPaneWidth.mockClear();

  separator.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 260, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("click", { bubbles: true, detail: 1, clientX: 260, clientY: 200 }),
  );
  await vi.advanceTimersByTimeAsync(150);
  document.body.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 40, clientY: 40 }),
  );
  await vi.advanceTimersByTimeAsync(500);
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).toBeNull();

  separator.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, clientX: 260, clientY: 200 }),
  );
  separator.dispatchEvent(
    new MouseEvent("click", { bubbles: true, detail: 1, clientX: 260, clientY: 200 }),
  );
  await vi.advanceTimersByTimeAsync(520);
  const menu = document.querySelector<HTMLElement>('[role="menu"][data-pane-resize-menu="left"]');
  expect(menu).not.toBeNull();
  const items = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(items.map((el) => el.textContent?.trim())).toEqual(["Wider", "Narrower", "Reset width"]);

  must(items[0], "Wider").click();
  flushSync();
  expect(separator.getAttribute("aria-valuenow")).toBe("332");
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).not.toBeNull();

  must(items[1], "Narrower").click();
  flushSync();
  expect(separator.getAttribute("aria-valuenow")).toBe("300");

  must(items[2], "Reset width").click();
  flushSync();
  expect(layout.resetPaneWidth).toHaveBeenCalledWith("left");
  expect(menu!.dataset.state).toBe("closed");

  await vi.advanceTimersByTimeAsync(500);
  expect(document.querySelector('[role="menu"][data-pane-resize-menu="left"]')).toBeNull();

  separator.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
  flushSync();
  const keyboardMenu = document.querySelector<HTMLElement>(
    '[role="menu"][data-pane-resize-menu="left"]',
  );
  expect(keyboardMenu).not.toBeNull();
  expect(keyboardMenu?.dataset.state).toBe("open");
});

it("keeps focus inside the width menu when Wider or Narrower reaches its limit", () => {
  const [width, setWidth] = createSignal(480);
  const layout = { draggingPane: () => null, startPaneResize: vi.fn(), resetPaneWidth: vi.fn() };
  dispose = render(
    () => (
      <PaneResizer
        side="left"
        layout={layout}
        min={200}
        max={500}
        width={width()}
        onResizeBy={(delta) => setWidth((w) => Math.max(200, Math.min(500, w + delta)))}
      />
    ),
    document.body,
  );
  const separator = document.body.querySelector<HTMLElement>('[role="separator"]')!;
  separator.focus();
  separator.dispatchEvent(
    new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
  );
  flushSync();
  const menu = document.querySelector<HTMLElement>('[role="menu"][data-pane-resize-menu="left"]')!;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const wider = must(items[0], "Wider");
  const narrower = must(items[1], "Narrower");
  wider.focus();
  wider.click();
  flushSync();
  expect(separator.getAttribute("aria-valuenow")).toBe("500");
  expect(wider.disabled).toBe(true);
  expect(document.activeElement).toBe(narrower);

  const heldEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  narrower.dispatchEvent(heldEnter);
  expect(heldEnter.defaultPrevented).toBe(true);
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));

  narrower.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
  );
  flushSync();
  expect(document.activeElement).toBe(items[2]);
});
