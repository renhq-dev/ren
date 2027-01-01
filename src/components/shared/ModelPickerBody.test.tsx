import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { HarnessCatalogEntry, ModelOption } from "../../lib/harnesses/models";
import { modelPickerCatalog } from "../../lib/harnesses/modelPicker";
import { ModelPickerBody } from "./ModelPickerBody";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const model = (id: string, label: string, legacy = false): ModelOption => ({
  id,
  label,
  legacy,
  reasoningOptions: [],
});

const CLAUDE: HarnessCatalogEntry = {
  harnessId: "claude",
  label: "Claude Code",
  models: [model("opus", "Opus"), model("sonnet", "Sonnet"), model("old-opus", "Old Opus", true)],
  permissions: [],
};

const CLAUDE_WORK: HarnessCatalogEntry = {
  harnessId: "claude-work",
  label: "Work",
  parentHarnessId: "claude",
  models: [model("sonnet", "Sonnet")],
  permissions: [],
};

const CODEX: HarnessCatalogEntry = {
  harnessId: "codex",
  label: "Codex",
  models: [model("gpt-5", "GPT-5")],
  permissions: [],
};

describe("ModelPickerBody", () => {
  it("renders special option above harness tabs, browses accounts without committing, and appends a lone earlier model", () => {
    const onSelectModel = vi.fn();
    const onSelectSpecial = vi.fn();
    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog(
            [CLAUDE, CLAUDE_WORK, CODEX],
            [
              {
                id: "claude-work",
                parentHarnessId: "claude",
                label: "Work",
                configDir: null,
                enabled: true,
              },
            ],
          )}
          activeHarnessId="claude"
          activeModelId="opus"
          showHarnessTabs
          specialOption={{
            label: "Auto",
            detail: "Fastest available",
            selected: false,
            onSelect: onSelectSpecial,
          }}
          onSelectModel={onSelectModel}
        />
      ),
      document.body,
    );

    const specialList = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Auto"]')!;
    const tablist = document.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="Select harness"]',
    )!;
    expect(
      specialList.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const list = document.querySelector<HTMLElement>(
      '[role="listbox"][aria-label="Select model"]',
    )!;
    expect([...list.querySelectorAll('[role="option"]')].map((el) => el.textContent)).toEqual([
      "Opus",
      "Sonnet",
      "Old Opus",
    ]);
    expect(document.querySelector("button[aria-expanded]")).toBeNull();

    const auto = must(specialList.querySelectorAll<HTMLButtonElement>('[role="option"]')[0]);
    const last = must([...list.querySelectorAll<HTMLButtonElement>('[role="option"]')].at(-1));
    auto.focus();
    auto.dispatchEvent(new KeyboardEvent("keydown", { key: "End", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(auto);
    auto.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(last);
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(auto);

    const workTab = [
      ...document.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]'),
    ].find((tab) => tab.textContent?.trim() === "Work")!;
    const defaultAccountTab = [
      ...document.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]'),
    ].find((tab) => tab.textContent?.trim() !== "Work")!;
    const claudeHarnessTab = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === "Claude Code",
    )!;
    const codexHarnessTab = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === "Codex",
    )!;
    const initialDefaultAccountChildren = defaultAccountTab.children.length;
    const initialClaudeHarnessChildren = claudeHarnessTab.children.length;

    workTab.click();
    flush();
    expect(onSelectModel).not.toHaveBeenCalled();
    expect(defaultAccountTab.children.length).toBe(initialDefaultAccountChildren);
    list.querySelector<HTMLButtonElement>('[role="option"]')!.click();
    flush();
    expect(onSelectModel).toHaveBeenCalledWith("claude-work", "sonnet");

    codexHarnessTab.click();
    flush();
    expect(claudeHarnessTab.children.length).toBe(initialClaudeHarnessChildren);

    auto.click();
    flush();
    expect(onSelectSpecial).toHaveBeenCalledTimes(1);
  });

  it("shows search only above 10 models and temporarily expands matching legacy models", () => {
    const many: HarnessCatalogEntry = {
      harnessId: "codex",
      label: "Codex",
      models: [
        ...Array.from({ length: 10 }, (_, i) => model(`m-${i}`, `Model ${i}`)),
        model("vintage-x", "Vintage X", true),
        model("vintage-y", "Vintage Y", true),
      ],
      permissions: [],
    };
    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog([many])}
          activeHarnessId="codex"
          activeModelId={null}
          showHarnessTabs={false}
          specialOption={{
            label: "Harness default",
            selected: true,
            onSelect: () => {},
          }}
          onSelectModel={() => {}}
        />
      ),
      document.body,
    );

    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(search).toBeTruthy();
    expect(document.body.textContent).not.toContain("Vintage X");
    expect(document.querySelector("button[aria-expanded=false]")?.textContent).toContain(
      "Earlier models (2)",
    );

    search.value = "vintage";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(document.body.textContent).toContain("Vintage X");
    expect(document.body.textContent).not.toContain("Harness default");
    expect(document.querySelector("button[aria-expanded=true]")).not.toBeNull();

    search.value = "vintage x";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(document.querySelector("button[aria-expanded]")).toBeNull();
    expect(document.querySelector('[role="listbox"][aria-label="Select model"]')?.textContent).toBe(
      "Vintage X",
    );
  });

  it("disables rows matching isModelDisabled and keeps selected legacy models visible", () => {
    const onSelectModel = vi.fn();
    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog([
            { ...CLAUDE, models: [model("old-sonnet", "Old Sonnet", true), ...CLAUDE.models] },
          ])}
          activeHarnessId="claude"
          activeModelId="old-opus"
          showHarnessTabs={false}
          isModelDisabled={(harness, id) => harness === "claude" && id === "sonnet"}
          onSelectModel={onSelectModel}
        />
      ),
      document.body,
    );

    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.map((el) => el.textContent)).toEqual([
      "Opus",
      "Sonnet",
      "Old Opus",
      "Old Sonnet",
    ]);
    const secondOption = must(options[1], "disabled option");
    expect(secondOption.disabled).toBe(true);
    secondOption.click();
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("prevents Enter from submitting a wrapping form when search has no enabled matches", () => {
    const many: HarnessCatalogEntry = {
      harnessId: "codex",
      label: "Codex",
      models: Array.from({ length: 11 }, (_, i) => model(`m-${i}`, `Model ${i}`)),
      permissions: [],
    };
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    dispose = render(
      () => (
        <form onSubmit={onSubmit}>
          <ModelPickerBody
            catalog={modelPickerCatalog([many])}
            activeHarnessId="codex"
            activeModelId={null}
            showHarnessTabs={false}
            onSelectModel={() => {}}
          />
        </form>
      ),
      document.body,
    );

    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = "no-such-model";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    search.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("ignores IME keyCode 229 Enter in model search", () => {
    const many: HarnessCatalogEntry = {
      harnessId: "codex",
      label: "Codex",
      models: Array.from({ length: 11 }, (_, i) => model(`m-${i}`, `Model ${i}`)),
      permissions: [],
    };
    const onSelectModel = vi.fn();
    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog([many])}
          activeHarnessId="codex"
          activeModelId={null}
          showHarnessTabs={false}
          onSelectModel={onSelectModel}
        />
      ),
      document.body,
    );

    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const imeEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeEnter, "keyCode", { value: 229 });
    search.dispatchEvent(imeEnter);
    expect(imeEnter.defaultPrevented).toBe(false);
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("pins browsedHarness, model buckets, and search bar across live catalog and activeModelId updates while open", () => {
    const [entries, setEntries] = createSignal<readonly HarnessCatalogEntry[]>([CODEX]);
    const [activeModelId, setActiveModelId] = createSignal<string | null>("opus");
    const [showTabs, setShowTabs] = createSignal(false);

    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog(entries())}
          activeHarnessId="claude"
          activeModelId={activeModelId()}
          showHarnessTabs={showTabs()}
          onSelectModel={() => {}}
        />
      ),
      document.body,
    );

    const primaryLabels = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[role="listbox"][aria-label="Select model"] [role="option"]',
        ),
      ].map((el) => el.textContent);

    expect(primaryLabels()).toEqual(["GPT-5"]);

    setEntries([CODEX, CLAUDE]);
    setShowTabs(true);
    flush();
    expect(primaryLabels()).toEqual(["GPT-5"]);
    expect(document.querySelector('[role="tablist"][aria-label="Select harness"]')).toBeNull();

    dispose();
    const [claudeEntries, setClaudeEntries] = createSignal<readonly HarnessCatalogEntry[]>([
      { ...CLAUDE, models: [...CLAUDE.models, model("old-sonnet", "Old Sonnet", true)] },
    ]);
    setActiveModelId("opus");
    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog(claudeEntries())}
          activeHarnessId="claude"
          activeModelId={activeModelId()}
          showHarnessTabs={false}
          onSelectModel={() => {}}
        />
      ),
      document.body,
    );

    expect(primaryLabels()).toEqual(["Opus", "Sonnet"]);
    expect(document.querySelector('input[type="search"]')).toBeNull();

    setActiveModelId("old-opus");
    setClaudeEntries([
      {
        ...CLAUDE,
        models: [
          model("sonnet", "Sonnet Updated"),
          ...Array.from({ length: 10 }, (_, i) => model(`extra-${i}`, `Extra ${i}`)),
          model("opus", "Opus Updated"),
          model("old-opus", "Old Opus", true),
        ],
      },
    ]);
    flush();

    expect(primaryLabels()).toEqual(["Opus Updated", "Sonnet Updated"]);
    expect(document.querySelector('input[type="search"]')).toBeNull();
  });

  it("populates once an initially empty catalog arrives and disables retained rows for removed models", () => {
    const onSelectModel = vi.fn();
    const [entries, setEntries] = createSignal<readonly HarnessCatalogEntry[]>([]);
    dispose = render(
      () => (
        <ModelPickerBody
          catalog={modelPickerCatalog(entries())}
          activeHarnessId={null}
          activeModelId={null}
          showHarnessTabs={false}
          onSelectModel={onSelectModel}
        />
      ),
      document.body,
    );

    const options = () => [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="listbox"][aria-label="Select model"] [role="option"]',
      ),
    ];
    expect(options()).toHaveLength(0);

    setEntries([CLAUDE]);
    flush();
    expect(options().map((el) => el.textContent)).toEqual(["Opus", "Sonnet", "Old Opus"]);

    setEntries([{ ...CLAUDE, models: [model("sonnet", "Sonnet")] }]);
    flush();
    expect(options().map((el) => el.textContent)).toEqual(["Opus", "Sonnet", "Old Opus"]);
    expect(must(options()[0], "removed opus").disabled).toBe(true);
    must(options()[0], "removed opus").click();
    expect(onSelectModel).not.toHaveBeenCalled();

    must(options()[1], "live sonnet").click();
    expect(onSelectModel).toHaveBeenCalledExactlyOnceWith("claude", "sonnet");
  });
});
