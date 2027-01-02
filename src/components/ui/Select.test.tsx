import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Select } from "./Select";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const OPTIONS = [
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet", disabled: true },
  { value: "haiku", label: "Haiku" },
  { value: "gpt", label: "GPT-5" },
  { value: "gemini", label: "Gemini Flash" },
];

function setup(initiallyDisabled = false) {
  const [disabled, setDisabled] = createSignal(initiallyDisabled);
  const [value, setValue] = createSignal("opus");
  const onChange = vi.fn((next: string) => setValue(next));
  dispose = render(
    () => (
      <Select
        aria-label="Model"
        value={value()}
        options={OPTIONS}
        disabled={disabled()}
        onChange={onChange}
      />
    ),
    document.body,
  );
  const trigger = document.body.querySelector<HTMLButtonElement>('[role="combobox"]')!;
  const press = (key: string) => {
    const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    trigger.dispatchEvent(ev);
    flush();
    return ev;
  };
  const active = () => {
    const id = trigger.getAttribute("aria-activedescendant");
    return id ? document.getElementById(id)?.textContent : null;
  };
  return { trigger, press, active, onChange, value, setDisabled };
}

describe("Select keyboard", () => {
  it("opens on an arrow, clamps at the ends, skips disabled options, and chooses with Enter", () => {
    const { trigger, press, active, onChange } = setup();
    trigger.focus();
    press("ArrowDown");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(active()).toBe("Opus");
    press("ArrowUp");
    expect(active()).toBe("Opus");
    press("ArrowDown");
    expect(active()).toBe("Haiku");
    expect(document.activeElement).toBe(trigger);
    expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe(
      "Opus",
    );
    expect(document.querySelector('[role="option"][aria-disabled="true"]')?.textContent).toBe(
      "Sonnet",
    );
    press("End");
    expect(active()).toBe("Gemini Flash");
    press("ArrowDown");
    expect(active()).toBe("Gemini Flash");
    press("Home");
    expect(active()).toBe("Opus");
    press("Enter");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes when disabled and reopens at the selected option", () => {
    const { trigger, press, active, setDisabled } = setup();
    press("ArrowDown");
    press("End");
    expect(active()).toBe("Gemini Flash");
    setDisabled(true);
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    setDisabled(false);
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    press("ArrowDown");
    expect(active()).toBe("Opus");
  });

  it("stays focusable while disabled so its clipped value can be read, and never opens", () => {
    const { trigger, press, onChange } = setup(true);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.querySelector("[data-tooltip-overflow]")?.getAttribute("data-tooltip")).toBe(
      "Opus",
    );
    trigger.click();
    press("ArrowDown");
    press("h");
    expect([trigger.getAttribute("aria-expanded"), trigger.getAttribute("aria-disabled")]).toEqual([
      "false",
      "true",
    ]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("jumps by typeahead, cycles a repeated letter, and lets Space continue typed text", () => {
    vi.useFakeTimers();
    const { trigger, press, active, onChange } = setup();
    trigger.focus();
    press("g");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(active()).toBe("GPT-5");
    press("g");
    expect(active()).toBe("Gemini Flash");
    vi.advanceTimersByTime(600);
    press("h");
    expect(active()).toBe("Haiku");
    press(" ");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    vi.advanceTimersByTime(600);
    press(" ");
    expect(onChange).toHaveBeenCalledWith("haiku", OPTIONS[2]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("searches with keys typed on a closed searchable select and chooses the match", () => {
    const zones = [
      "Africa/Lagos",
      "Africa/Lome",
      "America/New_York",
      "Europe/Madrid",
      "Europe/Rome",
    ].map((zone) => ({ value: zone, label: zone }));
    const onChange = vi.fn();
    dispose = render(
      () => (
        <Select
          aria-label="Time zone"
          searchable
          value="Europe/Madrid"
          options={zones}
          onChange={onChange}
        />
      ),
      document.body,
    );
    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    const press = (key: string) => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      flush();
    };
    trigger.focus();
    for (const key of "Rome") press(key);
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Search"]')!.value).toBe(
      "Rome",
    );
    press("Enter");
    expect(onChange).toHaveBeenCalledWith("Europe/Rome", zones[4]);
  });

  it("exposes a single combobox on the search input when searchable and announces empty state with role=status", () => {
    dispose = render(
      () => (
        <Select aria-label="Model" searchable value="opus" options={OPTIONS} onChange={() => {}} />
      ),
      document.body,
    );
    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    expect(trigger.getAttribute("role")).toBeNull();
    expect(trigger.getAttribute("aria-activedescendant")).toBeNull();

    trigger.click();
    flush();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).toBe(dialog);
    const comboboxes = [...document.querySelectorAll('[role="combobox"]')];
    expect(comboboxes).toHaveLength(1);
    const search = comboboxes[0] as HTMLInputElement;
    expect(search.tagName).toBe("INPUT");
    expect(search.getAttribute("aria-expanded")).toBe("true");
    expect(search.getAttribute("aria-controls")).toBeTruthy();

    search.value = "nonexistent";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    expect(search.getAttribute("aria-expanded")).toBe("true");
    const emptyListbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(emptyListbox).not.toBeNull();
    expect(search.getAttribute("aria-controls")).toBe(emptyListbox.id);
    expect(emptyListbox.querySelectorAll('[role="option"]')).toHaveLength(0);
    const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.textContent).toBe("No matches");
    expect(emptyListbox.contains(status)).toBe(false);

    search.focus();
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flush();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.hasAttribute("aria-controls")).toBe(false);
  });

  it("opens with zero-motion from keyboard activation, instantOpen on pointer clicks, and turns DisclosureChevron", () => {
    const { trigger, press } = setup();
    const chevron = () => trigger.querySelector("[data-disclosure-chevron]");
    expect(chevron()?.hasAttribute("data-open")).toBe(false);

    trigger.focus();
    press("ArrowDown");
    let popover = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover.getAttribute("data-motion")).toBe("none");
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
    expect(chevron()?.getAttribute("data-open")).toBe("true");
    press("Enter");
    expect(chevron()?.hasAttribute("data-open")).toBe(false);

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    popover = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
    expect(popover.hasAttribute("data-motion")).toBe(false);
    expect(chevron()?.getAttribute("data-open")).toBe("true");

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    popover = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover.getAttribute("data-motion")).toBe("none");
    expect(popover.hasAttribute("data-instant-open")).toBe(true);
  });

  it("ignores IME keyCode 229 when committing or opening with keyboard", () => {
    const { trigger, onChange } = setup();
    trigger.focus();
    const imeOpen = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeOpen, "keyCode", { value: 229 });
    trigger.dispatchEvent(imeOpen);
    expect(imeOpen.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    const imeCommit = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeCommit, "keyCode", { value: 229 });
    trigger.dispatchEvent(imeCommit);
    expect(imeCommit.defaultPrevented).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("focuses search input on coarse-pointer keyboard open while skipping it on touch click", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const [value, setValue] = createSignal("opus");
    dispose = render(
      () => (
        <Select
          aria-label="Model"
          searchable
          value={value()}
          options={OPTIONS}
          onChange={(next) => setValue(next)}
        />
      ),
      document.body,
    );
    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const searchAfterPointer = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search"]',
    );
    expect(searchAfterPointer).not.toBeNull();
    expect(document.activeElement).not.toBe(searchAfterPointer);

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const searchAfterKeyboard = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search"]',
    );
    expect(document.activeElement).toBe(searchAfterKeyboard);
  });

  it("reconciles active index when options change while open and rejects modified movement arrows while keeping Alt+ArrowUp commit", () => {
    const [options, setOptions] = createSignal(OPTIONS);
    const onChange = vi.fn();
    dispose = render(
      () => <Select aria-label="Model" value="opus" options={options()} onChange={onChange} />,
      document.body,
    );
    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="listbox"]',
    )!;
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      trigger.dispatchEvent(ev);
      flush();
      return ev;
    };

    trigger.focus();
    expect(press("ArrowDown", { metaKey: true }).defaultPrevented).toBe(false);
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    press("ArrowDown");
    const firstActive = trigger.getAttribute("aria-activedescendant");
    expect(press("ArrowDown", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press("ArrowDown", { altKey: true }).defaultPrevented).toBe(false);
    expect(press("ArrowDown", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(trigger.getAttribute("aria-activedescendant")).toBe(firstActive);

    press("ArrowDown");
    const secondActive = trigger.getAttribute("aria-activedescendant");
    expect(secondActive).not.toBe(firstActive);
    expect(press("Enter", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press("ArrowUp", { altKey: true, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-activedescendant")).toBe(secondActive);

    setOptions([{ value: "opus", label: "Opus" }]);
    flush();
    expect(trigger.getAttribute("aria-activedescendant")).toBe(
      document.querySelector('[role="option"]')!.id,
    );

    setOptions(OPTIONS);
    flush();
    press("ArrowDown");
    expect(press("ArrowUp", { altKey: true }).defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalledWith("haiku", OPTIONS[2]);
  });

  it("ignores repeated Enter while open and latches held Enter after choosing so the trigger does not re-open", () => {
    const { trigger, onChange } = setup();
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const repeatWhileOpen = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    trigger.dispatchEvent(repeatWhileOpen);
    flush();
    expect(repeatWhileOpen.defaultPrevented).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: false,
        bubbles: true,
        cancelable: true,
      }),
    );
    flush();
    expect(onChange).toHaveBeenCalledWith("haiku", OPTIONS[2]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    const repeatAfterClose = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    trigger.dispatchEvent(repeatAfterClose);
    flush();
    expect(repeatAfterClose.defaultPrevented).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    trigger.dispatchEvent(freshEnter);
    expect(freshEnter.defaultPrevented).toBe(false);
  });

  it("keeps searchable Select's Clear button Tab-reachable and closes when tabbing past Clear", async () => {
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      dispose = render(
        () => (
          <Select
            aria-label="Model"
            searchable
            value="opus"
            options={OPTIONS}
            onChange={() => {}}
          />
        ),
        document.body,
      );
      const trigger = document.body.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="dialog"]',
      )!;
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));

      const search = document.querySelector<HTMLInputElement>('input[aria-label="Search"]')!;
      search.value = "ha";
      search.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flush();

      const clearBtn = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Clear search"]',
      )!;
      expect(clearBtn).not.toBeNull();

      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      flush();
      expect(trigger.getAttribute("aria-expanded")).toBe("true");

      clearBtn.focus();
      clearBtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
      );
      flush();
      expect(trigger.getAttribute("aria-expanded")).toBe("true");

      clearBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      flush();
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(trigger);
    } finally {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
    }
  });

  it("pins option order while open across reorders and prepends, refreshes labels in place, and tracks active selection by value", () => {
    const [options, setOptions] = createSignal([
      { value: "alpha", label: "Alpha" },
      { value: "beta", label: "Beta" },
      { value: "gamma", label: "Gamma" },
    ]);
    const onChange = vi.fn();
    dispose = render(
      () => <Select aria-label="Host" value="alpha" options={options()} onChange={onChange} />,
      document.body,
    );

    const trigger = document.body.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    const press = (key: string) => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      flush();
    };
    const optionTexts = () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.textContent);
    const activeText = () => {
      const id = trigger.getAttribute("aria-activedescendant");
      return id ? document.getElementById(id)?.textContent : null;
    };

    trigger.focus();
    press("ArrowDown");
    expect(optionTexts()).toEqual(["Alpha", "Beta", "Gamma"]);

    press("ArrowDown");
    expect(activeText()).toBe("Beta");

    setOptions([
      { value: "new-top", label: "New Top" },
      { value: "gamma", label: "Gamma" },
      { value: "beta", label: "Beta (updated)" },
      { value: "alpha", label: "Alpha" },
    ]);
    flush();
    expect(optionTexts()).toEqual(["Alpha", "Beta (updated)", "Gamma"]);
    expect(activeText()).toBe("Beta (updated)");

    setOptions([
      { value: "new-top", label: "New Top" },
      { value: "gamma", label: "Gamma" },
      { value: "beta", label: "Beta (updated)" },
    ]);
    flush();
    expect(optionTexts()).toEqual(["Beta (updated)", "Gamma"]);
    expect(activeText()).toBe("Beta (updated)");

    press("Enter");
    expect(onChange).toHaveBeenCalledWith(
      "beta",
      expect.objectContaining({ value: "beta", label: "Beta (updated)" }),
    );

    press("ArrowDown");
    expect(optionTexts()).toEqual(["New Top", "Gamma", "Beta (updated)"]);
  });

  it("keeps removed options in disabled slots when keepRemoved is set so lower options stay pinned", () => {
    const [options, setOptions] = createSignal([
      { value: "mac", label: "Mac" },
      { value: "build", label: "Build" },
      { value: "lab", label: "Lab" },
    ]);
    const onChange = vi.fn();
    dispose = render(
      () => (
        <Select aria-label="Host" value="mac" options={options()} keepRemoved onChange={onChange} />
      ),
      document.body,
    );

    const trigger = document.body.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

    trigger.click();
    flush();
    expect(rows().map((el) => el.textContent)).toEqual(["Mac", "Build", "Lab"]);

    setOptions([
      { value: "mac", label: "Mac" },
      { value: "lab", label: "Lab" },
    ]);
    flush();
    expect(rows().map((el) => el.textContent)).toEqual(["Mac", "Build", "Lab"]);
    expect(rows()[1]?.getAttribute("aria-disabled")).toBe("true");
    rows()[1]?.click();
    flush();
    expect(onChange).not.toHaveBeenCalled();

    setOptions([
      { value: "mac", label: "Mac" },
      { value: "build", label: "Build" },
      { value: "lab", label: "Lab" },
    ]);
    flush();
    expect(rows()[1]?.getAttribute("aria-disabled")).toBeNull();

    setOptions([
      { value: "mac", label: "Mac" },
      { value: "lab", label: "Lab" },
    ]);
    flush();
    trigger.click();
    flush();
    trigger.click();
    flush();
    expect(rows().map((el) => el.textContent)).toEqual(["Mac", "Lab"]);
  });

  it("starts a fresh search query when typing on a closed searchable trigger after a prior search", () => {
    dispose = render(
      () => (
        <Select aria-label="Model" searchable value="opus" options={OPTIONS} onChange={() => {}} />
      ),
      document.body,
    );

    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "h", bubbles: true, cancelable: true }),
    );
    flush();
    const firstSearch = document.querySelector<HTMLInputElement>('input[aria-label="Search"]')!;
    expect(firstSearch.value).toBe("h");

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }),
    );
    flush();
    const secondSearch = document.querySelector<HTMLInputElement>('input[aria-label="Search"]')!;
    expect(secondSearch.value).toBe("s");
  });

  it("notifies only affected rows in O(1) when active or selected option changes", () => {
    const valueReads = new Map<string, number>();
    const options = Array.from({ length: 50 }, (_, i) => {
      const id = `opt-${i}`;
      return {
        label: `Option ${i}`,
        get value() {
          valueReads.set(id, (valueReads.get(id) ?? 0) + 1);
          return id;
        },
      };
    });
    const [selected, setSelected] = createSignal("opt-0");
    let propValueReads = 0;
    const readSelected = () => {
      propValueReads++;
      return selected();
    };
    dispose = render(
      () => (
        <Select
          aria-label="Large"
          value={readSelected()}
          options={options}
          onChange={setSelected}
        />
      ),
      document.body,
    );
    const trigger = document.body.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    trigger.click();
    flush();

    valueReads.clear();
    propValueReads = 0;
    const rows = document.querySelectorAll<HTMLElement>('[role="option"]');
    expect(rows).toHaveLength(50);
    rows[49]!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    flush();
    expect(rows[49]!.getAttribute("data-active")).toBe("true");
    expect(rows[0]!.getAttribute("data-active")).toBeNull();
    expect([...valueReads.keys()].filter((k) => k !== "opt-0" && k !== "opt-49")).toEqual([]);
    const activeTotalReads = [...valueReads.values()].reduce((sum, count) => sum + count, 0);
    expect(activeTotalReads).toBeLessThanOrEqual(8);

    valueReads.clear();
    propValueReads = 0;
    setSelected("opt-49");
    flush();
    expect(rows[49]!.getAttribute("aria-selected")).toBe("true");
    expect(rows[0]!.getAttribute("aria-selected")).toBe("false");
    expect(propValueReads).toBeLessThanOrEqual(4);
    expect([...valueReads.keys()].filter((k) => k !== "opt-0" && k !== "opt-49")).toEqual([]);
    const selectedTotalReads = [...valueReads.values()].reduce((sum, count) => sum + count, 0);
    expect(selectedTotalReads).toBeLessThanOrEqual(8);
  });
});
