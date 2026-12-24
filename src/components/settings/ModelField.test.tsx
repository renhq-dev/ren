import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { ModelField } from "./ModelField";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  resetRegisteredAlternateAccounts();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const catalog: HarnessCatalogEntry[] = [
  {
    provider: "claude",
    label: "Claude Code",
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: [] },
      { id: "claude-old", label: "Old Claude", legacy: true, thinkingOptions: [] },
    ],
    modes: [],
  },
  {
    provider: "claude-work",
    label: "Work",
    parentProvider: "claude",
    accountLabel: "Work",
    models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: [] }],
    modes: [],
  },
  {
    provider: "codex",
    label: "Codex",
    models: [{ id: "gpt-6", label: "GPT-6", thinkingOptions: [] }],
    modes: [],
  },
];

describe("ModelField", () => {
  it("shows model, muted harness, and AccountTag in combined mode and portals into its dialog", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ]);
    const onSelect = vi.fn();
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="combined"
            id="mf-combined"
            catalog={catalog}
            value={{ provider: "claude-work", model: "claude-opus-5-5" }}
            emptyLabel="Auto"
            emptyDetail="Fastest available"
            onSelect={onSelect}
          />
        </div>
      ),
      document.body,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const trigger = document.querySelector<HTMLButtonElement>("#mf-combined")!;
    expect(trigger.textContent).toContain("Opus 5.5");
    expect(trigger.textContent).toContain("Claude Code");
    expect(trigger.textContent).toContain("Work");
    expect(trigger.textContent).not.toContain("·");

    trigger.click();
    const popover = dialog.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover).toBeTruthy();
    expect(popover.querySelector('[role="tablist"]')).toBeTruthy();
    expect(popover.querySelector('[role="radiogroup"]')).toBeTruthy();

    popover
      .querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Auto"] [role="option"]')!
      .click();
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("renders Harness default and earlier models disclosure in single-harness mode", () => {
    const onSelect = vi.fn();
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="single"
            id="mf-single"
            harnessId="claude"
            entry={catalog[0]}
            catalog={catalog}
            value=""
            onSelect={onSelect}
          />
        </div>
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("#mf-single")!;
    expect(trigger.textContent).toContain("Harness default");
    trigger.click();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.querySelector('[role="tablist"]')).toBeNull();
    expect(popover.textContent).toContain("Harness default");
    expect(popover.textContent).toContain("Earlier models (1)");

    const opus = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("Opus 5.5"),
    )!;
    opus.click();
    expect(onSelect).toHaveBeenCalledWith("claude-opus-5-5");
  });

  it("keeps disabled account display on the closed trigger without re-enabling it in the picker rail", () => {
    const enabledOnly = catalog.filter((entry) => entry.provider !== "claude-work");
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: false },
    ]);
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="combined"
            id="mf-disabled-acct"
            catalog={enabledOnly}
            value={{ provider: "claude-work", model: "claude-opus-5-5" }}
            emptyLabel="Auto"
            onSelect={() => {}}
          />
        </div>
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("#mf-disabled-acct")!;
    expect(trigger.textContent).toContain("Opus 5.5");
    expect(trigger.textContent).toContain("Claude Code");
    expect(trigger.textContent).toContain("Work");

    trigger.click();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.querySelector('[role="radiogroup"]')).toBeNull();
    expect(popover.textContent).not.toContain("Work");
  });

  it("uses zero-motion on keyboard open and instantOpen on pointer click", () => {
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="single"
            id="mf-motion"
            harnessId="claude"
            entry={catalog[0]}
            catalog={catalog}
            value=""
            onSelect={() => {}}
          />
        </div>
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("#mf-motion")!;
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    let popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
    expect(popover.hasAttribute("data-motion")).toBe(false);

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.getAttribute("data-motion")).toBe("none");
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
  });
});
