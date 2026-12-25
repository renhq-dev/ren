import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PaneResizer } from "./PaneResizer";
import { stubMatchMedia } from "../../test/domStubs";

let dispose = () => {};

beforeEach(() => {
  stubMatchMedia();
});
afterEach(() => {
  dispose();
  document.body.replaceChildren();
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
  separator.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  expect(layout.startPaneResize).toHaveBeenCalledWith("right", expect.any(Event));
  expect(layout.resetPaneWidth).toHaveBeenCalledWith("right");

  expect(press("Enter")).toEqual({ value: "300", prevented: true });
  expect(press("0")).toEqual({ value: "300", prevented: true });
  expect(press("Enter", { repeat: true })).toEqual({ value: "300", prevented: true });
  expect(layout.resetPaneWidth).toHaveBeenCalledTimes(3);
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
