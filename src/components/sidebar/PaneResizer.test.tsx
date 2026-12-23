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
  const press = (key: string) => {
    separator.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    return separator.getAttribute("aria-valuenow");
  };
  return { separator, layout, press };
}

it.each([
  { side: "left" as const, right: "316" },
  { side: "right" as const, right: "284" },
])("moves the $side divider the way the arrow points and ignores other keys", ({ side, right }) => {
  const { press } = mount(side);
  expect(press("ArrowRight")).toBe(right);
  expect(press("ArrowLeft")).toBe("300");
  expect(press("Home")).toBe("300");
});

it("drags and resets its own pane", () => {
  const { separator, layout } = mount("right");
  separator.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  expect(layout.startPaneResize).toHaveBeenCalledWith("right", expect.any(Event));
  expect(layout.resetPaneWidth).toHaveBeenCalledWith("right");
});
