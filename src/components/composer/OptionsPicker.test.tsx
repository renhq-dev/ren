import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    const popover = document.querySelector('[data-picker-popover="options"]')!;
    expect(popover.getAttribute("aria-label")).toBe("Options");
    expect(popover.textContent).toBe("OptionsFast mode");
  });

  it("moves focus from an option's trigger to its checked choice on open", async () => {
    const verbosity = {
      key: "verbosity",
      type: "select",
      label: "Verbosity",
      choices: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ],
    } as HarnessOption;
    const [openKey, setOpenKey] = createSignal<string | null>(null);
    dispose = render(
      () => (
        <OptionButtons
          options={[verbosity]}
          values={{ verbosity: "medium" }}
          defaults={{ verbosity: "low" }}
          onChange={() => {}}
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
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const checked = document.querySelector<HTMLElement>(
      '[data-picker-popover="option"] [aria-checked="true"], [data-picker-popover="option"] input:checked',
    );
    expect(checked).not.toBeNull();
    expect(document.activeElement).toBe(checked);
  });
});
