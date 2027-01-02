import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readTooltipContent } from "../../lib/interaction/tooltip";
import { stubMatchMedia } from "../../test/domStubs";
import { ContextMeter } from "./ContextMeter";

let dispose: (() => void) | undefined;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const used = (percent: number) => ({
  contextWindowMaxTokens: 200_000,
  contextWindowUsedTokens: percent * 2_000,
});
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

function mount(percent: number | null) {
  const [usage, setUsage] = createSignal(percent === null ? undefined : used(percent));
  const [open, setOpen] = createSignal(false);
  dispose = render(
    () => (
      <>
        <ContextMeter lastUsage={usage()} open={open()} onOpenChange={setOpen} />
        <p>Outside</p>
      </>
    ),
    document.body,
  );
  return {
    open,
    setUsage,
    trigger: () => document.querySelector<HTMLButtonElement>("button"),
    dialog: () => document.querySelector<HTMLElement>('[role="dialog"]:not([aria-hidden="true"])'),
  };
}

describe("ContextMeter", () => {
  it("follows usage through hidden, normal, warn, and danger as a ring-only control with tooltip and ARIA counts", () => {
    const meter = mount(null);
    expect(meter.trigger()).toBeNull();
    const at = (percent: number) => {
      meter.setUsage(used(percent));
      flush();
      return [
        meter.trigger()!.dataset.tone,
        readTooltipContent(meter.trigger()!)?.tone,
        meter.trigger()!.textContent,
      ];
    };
    expect(at(42)).toEqual([undefined, null, ""]);
    expect(at(74)).toEqual([undefined, null, ""]);
    expect(at(75)).toEqual(["warn", "warn", ""]);
    expect(at(89)).toEqual(["warn", "warn", ""]);
    expect(at(90)).toEqual(["danger", "danger", ""]);
    expect(meter.trigger()!.getAttribute("aria-label")).toBe("Context: 180k of 200k tokens, 90%");
    expect(readTooltipContent(meter.trigger()!)?.detail).toBe("180k / 200k (90%)");
  });

  it("opens a read-only popover that reports usage and warns only near the limit", () => {
    const meter = mount(78);
    meter.trigger()!.click();
    flush();
    expect(meter.dialog()!.querySelector("button")).toBeNull();
    expect(
      meter.dialog()!.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow"),
    ).toBe("78");
    expect(meter.dialog()!.querySelector("svg")).not.toBeNull();
    expect(meter.dialog()!.textContent).not.toContain("Near limit");
    meter.setUsage(used(93));
    flush();
    expect(
      meter.dialog()!.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow"),
    ).toBe("93");
    expect(meter.dialog()!.querySelector("svg")).not.toBeNull();
    expect(meter.dialog()!.textContent).toContain("Near limit");
    meter.setUsage(used(42));
    flush();
    expect(meter.dialog()!.querySelector("svg")).toBeNull();
  });

  it.each([
    [
      "Escape",
      () =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
    ],
    [
      "an outside press",
      () => {
        const outside = document.querySelector("p")!;
        outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
        outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        outside.click();
      },
    ],
    [
      "a press on the trigger",
      () => {
        const trigger = document.querySelector<HTMLButtonElement>("button")!;
        if (trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })))
          trigger.focus();
        trigger.click();
      },
    ],
  ])("closes on %s and returns focus to the trigger", async (_name, close) => {
    const meter = mount(45);
    meter.trigger()!.focus();
    meter.trigger()!.click();
    await frame();
    expect(meter.dialog()!.contains(document.activeElement)).toBe(true);
    close();
    await frame();
    expect(meter.open()).toBe(false);
    expect(document.activeElement).toBe(meter.trigger());
  });

  it("closes when the usage it shows goes away", () => {
    const meter = mount(45);
    meter.trigger()!.click();
    flush();
    meter.setUsage(undefined);
    flush();
    expect([meter.open(), meter.trigger()]).toEqual([false, null]);
    meter.setUsage(used(46));
    flush();
    expect(meter.trigger()).not.toBeNull();
    expect(meter.dialog()).toBeNull();
  });

  it("sets motion=none when opened by keyboard and keeps pointer motion on mouse click", () => {
    const meter = mount(45);
    meter.trigger()!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    expect(meter.dialog()!.getAttribute("data-motion")).toBeNull();
    meter.trigger()!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    expect(meter.open()).toBe(false);

    meter.trigger()!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    expect(meter.dialog()!.getAttribute("data-motion")).toBe("none");
  });

  it("portals TopBarPopover into document.body with viewport top placement and an absorbing backdrop", () => {
    const meter = mount(45);
    const trigger = meter.trigger()!;
    trigger.style.width = "32px";
    trigger.style.height = "32px";
    trigger.getBoundingClientRect = () => new DOMRect(120, 14, 32, 32);
    trigger.click();
    flush();

    const dialog = meter.dialog()!;
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.style.top).toBe("54px");
    const backdrop = document.querySelector<HTMLElement>("[data-popover-backdrop]")!;
    expect(backdrop.parentElement).toBe(document.body);
    backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(meter.open()).toBe(true);
    backdrop.click();
    flush();
    expect(meter.open()).toBe(false);
  });
});
