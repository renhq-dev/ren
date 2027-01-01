import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { HarnessOption } from "../../lib/harnesses/options";
import { OptionButtons, OptionsPicker } from "./OptionsPicker";
import { stubMatchMedia } from "../../test/domStubs";

const FAST: HarnessOption = {
  key: "fast",
  type: "toggle",
  label: "Fast mode",
  defaultValue: false,
};

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("OptionsPicker", () => {
  it("shows plugin descriptions inline and keeps described choices selectable without hovering", () => {
    const description = "Provider details. ".repeat(80).trim();
    const onChange = vi.fn();
    dispose = render(
      () => (
        <OptionsPicker
          options={[
            { ...FAST, tooltip: "Toggle fast mode", description: "Lower latency" },
            {
              key: "mode",
              type: "select",
              label: "Mode",
              choices: [
                { value: "a", label: "A" },
                { value: "b", label: "B", description },
              ],
            },
          ]}
          values={{ mode: "a" }}
          defaults={null}
          onChange={onChange}
          pending={false}
          applying={[]}
          disabled={false}
          open
          onOpenChange={() => {}}
        />
      ),
      document.body,
    );
    const panel = document.querySelector('[data-picker-popover="options"]')!;
    expect(panel.querySelector("[data-tooltip]")).toBeNull();
    const radios = panel.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const second = must(radios[1]);
    expect(second.closest("label")?.textContent).toContain(description);
    second.click();
    expect(onChange).toHaveBeenCalledWith({ mode: "b" });
  });

  it.each([
    [true, "1 on"],
    [false, "Default"],
  ])("keeps the summary on the trigger and out of the open header (fast: %s)", (fast, summary) => {
    dispose = render(
      () => (
        <OptionsPicker
          options={[FAST]}
          values={{ fast }}
          defaults={{ fast: false }}
          onChange={() => {}}
          pending={false}
          applying={[]}
          disabled={false}
          open
          onOpenChange={() => {}}
        />
      ),
      document.body,
    );
    const trigger = document.querySelector('[aria-haspopup="dialog"]')!;
    expect(trigger.getAttribute("data-tooltip-detail")).toBe(summary);
    expect(trigger.getAttribute("aria-label")).toBe(`Options: ${summary}`);
    expect(trigger.querySelector("[data-live-dot]")).toBeNull();
    expect(trigger.querySelectorAll("span")).toHaveLength(1);
    const popover = document.querySelector('[data-picker-popover="options"]')!;
    expect(popover.getAttribute("aria-label")).toBe("Options");
    expect(popover.textContent).toBe("OptionsFast mode");
  });

  it("browses SelectButton options with arrows without closing, preserves option description, and commits on click", async () => {
    const verbosity = {
      key: "verbosity",
      type: "select",
      label: "Verbosity",
      description: "Higher levels use more tokens.",
      choices: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ],
    } as HarnessOption;
    const onChange = vi.fn();
    const [openKey, setOpenKey] = createSignal<string | null>(null);
    dispose = render(
      () => (
        <OptionButtons
          options={[verbosity]}
          values={{ verbosity: "medium" }}
          defaults={{ verbosity: "low" }}
          onChange={onChange}
          pending={false}
          applying={[]}
          disabled={false}
          openKey={openKey()}
          onOpenChange={(key, open) => setOpenKey(open ? key : null)}
        />
      ),
      document.body,
    );
    document.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!.focus();
    setOpenKey("verbosity");
    flush();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.querySelector('[data-picker-popover="option"]')?.textContent).toContain(
      "Higher levels use more tokens.",
    );
    const options = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-picker-popover="option"] [role="option"]',
      ),
    ];
    expect(options).toHaveLength(3);
    expect(document.activeElement).toBe(options[1]);
    expect(options.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);

    must(options[1], "second option").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(
      document.querySelector('[data-picker-popover="option"]')?.getAttribute("data-state"),
    ).toBe("open");
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(options[2]);
    expect(options.map((el) => el.tabIndex)).toEqual([-1, -1, 0]);

    must(options[2], "third option").click();
    flush();
    expect(onChange).toHaveBeenCalledWith({ verbosity: "high" });
    expect(document.querySelector('[aria-haspopup="dialog"]')?.getAttribute("aria-expanded")).toBe(
      "false",
    );
  });
});
