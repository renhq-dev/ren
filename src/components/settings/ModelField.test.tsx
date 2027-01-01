import { createSignal, flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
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
    harnessId: "claude",
    label: "Claude Code",
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] },
      { id: "claude-old", label: "Old Claude", legacy: true, reasoningOptions: [] },
    ],
    permissions: [],
  },
  {
    harnessId: "claude-work",
    label: "Work",
    parentHarnessId: "claude",
    accountLabel: "Work",
    models: [{ id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] }],
    permissions: [],
  },
  {
    harnessId: "codex",
    label: "Codex",
    models: [{ id: "gpt-6", label: "GPT-6", reasoningOptions: [] }],
    permissions: [],
  },
];

describe("ModelField", () => {
  it("portals the combined model and account picker into its dialog and closes it when disabled", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ]);
    flushSync();
    const [disabled, setDisabled] = createSignal(false);
    const onSelect = vi.fn();
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="combined"
            id="mf-combined"
            disabled={disabled()}
            catalog={catalog}
            value={{ harnessId: "claude-work", model: "claude-opus-5-5" }}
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
    flushSync();
    const popover = dialog.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover).toBeTruthy();
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).toBe(popover);
    expect(popover.querySelector('[role="tablist"]')).toBeTruthy();
    expect(popover.querySelector('[role="radiogroup"]')).toBeTruthy();

    popover
      .querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Auto"] [role="option"]')!
      .click();
    flushSync();
    expect(onSelect).toHaveBeenCalledWith(null);

    trigger.click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    setDisabled(true);
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    setDisabled(false);
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("renders Harness default and a single earlier model inline in single-harness mode", () => {
    const onSelect = vi.fn();
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="single"
            id="mf-single"
            harnessId="claude"
            entry={catalog[0] ?? null}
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
    flushSync();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.querySelector('[role="tablist"]')).toBeNull();
    expect(popover.textContent).toContain("Harness default");
    expect(popover.querySelector('[role="listbox"]')?.textContent).toContain("Old Claude");
    expect(popover.textContent).not.toContain("Earlier models");

    const opus = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("Opus 5.5"),
    )!;
    opus.click();
    flushSync();
    expect(onSelect).toHaveBeenCalledWith("claude-opus-5-5");
  });

  it("keeps disabled account display on the closed trigger without re-enabling it in the picker rail", () => {
    const enabledOnly = catalog.filter((entry) => entry.harnessId !== "claude-work");
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: false },
    ]);
    flushSync();
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="combined"
            id="mf-disabled-acct"
            catalog={enabledOnly}
            value={{ harnessId: "claude-work", model: "claude-opus-5-5" }}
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
    flushSync();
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
            entry={catalog[0] ?? null}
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
    flushSync();
    let popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
    expect(popover.hasAttribute("data-motion")).toBe(false);

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.getAttribute("data-motion")).toBe("none");
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
  });

  it("keeps CollapseToggle outside role=listbox, includes specialOption in arrow nav, clears query on Escape or account switch, and marks empty state as status", async () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ]);
    flushSync();
    const bigCatalog: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [
          ...Array.from({ length: 10 }, (_, i) => ({
            id: `claude-m${i}`,
            label: `Model ${i}`,
            reasoningOptions: [],
          })),
          { id: "claude-old", label: "Legacy Claude", legacy: true, reasoningOptions: [] },
          { id: "claude-older", label: "Previous Claude", legacy: true, reasoningOptions: [] },
        ],
        permissions: [],
      },
      {
        harnessId: "claude-work",
        label: "Work",
        parentHarnessId: "claude",
        accountLabel: "Work",
        models: Array.from({ length: 12 }, (_, i) => ({
          id: `work-m${i}`,
          label: `Work Model ${i}`,
          reasoningOptions: [],
        })),
        permissions: [],
      },
      {
        harnessId: "codex",
        label: "Codex",
        models: [{ id: "gpt-6", label: "GPT-6", reasoningOptions: [] }],
        permissions: [],
      },
    ];
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="combined"
            id="mf-apg"
            catalog={bigCatalog}
            value={null}
            emptyLabel="Auto"
            onSelect={() => {}}
          />
        </div>
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("#mf-apg")!;
    trigger.click();
    flushSync();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;

    const toggle = [...popover.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("Earlier models"),
    )!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(popover.textContent).not.toContain("Previous Claude");
    expect(toggle.closest('[role="listbox"]')).toBeNull();

    const activeTab = popover.querySelector<HTMLButtonElement>(
      '[role="tab"][aria-selected="true"]',
    )!;
    const panelId = activeTab.getAttribute("aria-controls")!;
    expect(document.getElementById(panelId)?.getAttribute("role")).toBe("tabpanel");

    const special = popover.querySelector<HTMLButtonElement>(
      '[role="listbox"][aria-label="Auto"] [role="option"]',
    )!;
    special.focus();
    special.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement?.textContent).toContain("Model 0");

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(special);

    const search = popover.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
    search.value = "nomatch";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(popover.querySelector('[role="status"]')?.textContent).toBe("No matching models");

    const firstEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    search.dispatchEvent(firstEsc);
    flushSync();
    expect(firstEsc.defaultPrevented).toBe(true);
    expect(search.value).toBe("");
    expect(document.querySelector('[role="dialog"] [data-popover]')).not.toBeNull();

    search.value = "Model 1";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    search.focus();
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement?.getAttribute("role")).toBe("option");

    const escFromOption = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.activeElement!.dispatchEvent(escFromOption);
    flushSync();
    expect(escFromOption.defaultPrevented).toBe(true);
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(document.querySelector('[role="dialog"] [data-popover]')).not.toBeNull();

    search.value = "Model 1";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    const workRadio = [...popover.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (el) => el.textContent?.includes("Work"),
    )!;
    workRadio.click();
    flushSync();
    expect(
      popover.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!.value,
    ).toBe("");
  });

  it("uses dialog popup semantics and guards IME keyCode 229 and disabled trigger arrows", () => {
    dispose = render(
      () => (
        <div role="dialog">
          <ModelField
            mode="single"
            id="mf-ime"
            harnessId="claude"
            entry={catalog[0] ?? null}
            catalog={catalog}
            value=""
            onSelect={() => {}}
          />
          <ModelField
            mode="single"
            id="mf-disabled"
            harnessId="claude"
            entry={catalog[0] ?? null}
            catalog={catalog}
            value=""
            disabled
            onSelect={() => {}}
          />
        </div>
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("#mf-ime")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    const ime = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(ime, "keyCode", { value: 229 });
    trigger.dispatchEvent(ime);
    expect(ime.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"] [data-popover]')).toBeNull();

    const disabledTrigger = document.querySelector<HTMLButtonElement>("#mf-disabled")!;
    const disabledArrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    disabledTrigger.dispatchEvent(disabledArrow);
    expect(disabledArrow.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"] [data-popover]')).toBeNull();

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    expect(popover.getAttribute("role")).toBe("dialog");
    expect(popover.getAttribute("data-motion")).toBe("none");
  });
});
