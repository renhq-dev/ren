import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { AutoPick } from "../../lib/settings/autoModel";
import type { ModelPick } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { PromptPredictionsSection } from "./PromptPredictionsSection";
import type { SettingsCloseGuard } from "../../lib/settings/settingsDirtyGuard";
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
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }],
    modes: [],
  },
  {
    provider: "claude-alt",
    label: "Alternate",
    parentProvider: "claude",
    accountLabel: "Alternate",
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }],
    modes: [],
  },
  {
    provider: "codex",
    label: "Codex",
    models: [{ id: "gpt-6", label: "GPT-6", thinkingOptions: [] }],
    modes: [],
  },
];

describe("PromptPredictionsSection", () => {
  it("renders inline ModelField with harness and AccountTag, saves model picks, and holds close while saving", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    const savePredictionModel = vi.fn(async () => {});
    const [saving, setSaving] = createSignal(false);
    let guard: SettingsCloseGuard | null = null;
    const predictions = {
      enabled: true,
      model: { provider: "claude-alt", model: "claude-haiku-5-5" },
    };
    const store = {
      predictions: () => predictions,
      pendingPredictions: () => null,
      savingPredictions: saving,
      togglePredictions: async () => {},
      savePredictionModel,
    } as unknown as SystemStore;

    dispose = render(
      () => (
        <div role="dialog">
          <PromptPredictionsSection
            store={store}
            predictions={predictions}
            catalog={catalog}
            autoPick={null}
            connected
            onRegisterCloseGuard={(next) => (guard = next)}
          />
        </div>
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("#prompt-predictions-model")!;
    expect(trigger.textContent).toContain("Haiku 5.5");
    expect(trigger.textContent).toContain("Claude Code");
    expect(trigger.textContent).toContain("Alternate");

    trigger.click();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    popover
      .querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Auto"] [role="option"]')!
      .click();
    expect(savePredictionModel).toHaveBeenCalledWith(null, false);

    expect([guard!("close"), guard!("escape")]).toEqual([false, false]);
    setSaving(true);
    expect([guard!("close"), guard!("escape")]).toEqual([true, true]);
    dispose?.();
    dispose = null;
    expect(guard).toBeNull();
  });

  it("stays off on Auto without a fast model until a model is chosen or a fast one is installed, and hides picker when turned off", async () => {
    const [model, setModel] = createSignal<ModelPick | null>(null);
    const [enabled, setEnabled] = createSignal(true);
    const [autoPick, setAutoPick] = createSignal<AutoPick | null>({ kind: "not-installed" });
    const savePredictionModel = vi.fn(async (next: string | null, turnOn: boolean) => {
      setModel(next ? { provider: "codex", model: "gpt-6" } : null);
      if (turnOn) setEnabled(true);
    });
    const togglePredictions = vi.fn(async () => {});
    const store = {
      predictions: () => ({ enabled: enabled(), model: model() }),
      pendingPredictions: () => null,
      savingPredictions: () => false,
      togglePredictions,
      savePredictionModel,
    } as unknown as SystemStore;
    dispose = render(
      () => (
        <div role="dialog">
          <PromptPredictionsSection
            store={store}
            predictions={{ enabled: enabled(), model: model() }}
            catalog={catalog}
            autoPick={autoPick()}
            connected
          />
        </div>
      ),
      document.body,
    );
    const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
    const trigger = () => document.querySelector<HTMLButtonElement>("#prompt-predictions-model");
    const isOn = () => toggle.getAttribute("aria-checked") === "true";

    expect([isOn(), toggle.disabled, trigger()!.disabled]).toEqual([false, true, false]);
    expect(document.body.textContent).toContain("No fast model installed");
    expect(trigger()!.textContent).toContain("None available");

    setAutoPick({ kind: "model", provider: "claude", model: "claude-haiku-5-5" });
    expect([isOn(), toggle.disabled]).toEqual([true, false]);
    expect(document.querySelector("[data-auto-hint]")?.textContent).toContain("Haiku 5.5");
    expect(document.body.textContent).not.toContain("No fast model installed");

    setEnabled(false);
    expect([isOn(), toggle.disabled, trigger()]).toEqual([false, false, null]);

    setAutoPick({ kind: "not-installed" });
    expect([isOn(), toggle.disabled]).toEqual([false, true]);
    trigger()!.click();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    popover
      .querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Auto"] [role="option"]')!
      .click();
    expect(savePredictionModel).toHaveBeenLastCalledWith(null, false);
    expect(isOn()).toBe(false);
    trigger()!.click();
    const reopened = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    [...reopened.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]')]
      .find((el) => (el.getAttribute("aria-label") ?? el.textContent)?.includes("Codex"))!
      .click();
    [...reopened.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((el) => el.textContent?.includes("GPT-6"))!
      .click();
    expect(savePredictionModel).toHaveBeenCalledWith("codex/gpt-6", true);
    expect([isOn(), toggle.disabled]).toEqual([true, false]);
    expect(togglePredictions).not.toHaveBeenCalled();
  });
});
