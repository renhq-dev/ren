import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { AutoPick } from "../../lib/settings/autoModel";
import type { ModelPick, PromptPredictions } from "../../lib/settings/systemAdmin";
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
    harnessId: "claude",
    label: "Claude Code",
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", reasoningOptions: [] }],
    permissions: [],
  },
  {
    harnessId: "claude-alt",
    label: "Alternate",
    parentHarnessId: "claude",
    accountLabel: "Alternate",
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", reasoningOptions: [] }],
    permissions: [],
  },
  {
    harnessId: "codex",
    label: "Codex",
    models: [{ id: "gpt-6", label: "GPT-6", reasoningOptions: [] }],
    permissions: [],
  },
];

describe("PromptPredictionsSection", () => {
  it("renders ModelField with harness and AccountTag, saves model picks, and holds close while saving", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    const savePredictionModel = vi.fn(async () => {});
    const [saving, setSaving] = createSignal(false);
    const [connected, setConnected] = createSignal(true);
    let guard: SettingsCloseGuard | null = null;
    const predictions: PromptPredictions = {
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
            catalog={catalog}
            autoPick={null}
            connected={connected()}
            banner={() => null}
            onBack={() => {}}
            onRegisterCloseGuard={(next) => (guard = next)}
          />
        </div>
      ),
      document.body,
    );

    expect(document.body.textContent).toContain("Suggest likely next replies");
    expect(document.body.textContent).toContain(
      "Predicts follow-ups in the composer while you read",
    );

    const trigger = document.querySelector<HTMLButtonElement>("#prompt-predictions-model")!;
    expect(trigger.textContent).toContain("Haiku 5.5");
    expect(trigger.textContent).toContain("Claude Code");
    expect(trigger.textContent).toContain("Alternate");

    trigger.click();
    flush();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    popover
      .querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Auto"] [role="option"]')!
      .click();
    flush();
    expect(savePredictionModel).toHaveBeenCalledWith(null, false);

    expect([guard!("close"), guard!("escape")]).toEqual([false, false]);
    setSaving(true);
    flush();
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect([guard!("close"), guard!("escape")]).toEqual([true, true]);
    setSaving(false);
    setConnected(false);
    flush();
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    dispose?.();
    dispose = null;
    expect(guard).toBeNull();
  });

  it("stays off on Auto without a fast model until a model is chosen or a fast one is installed, and keeps the model picker visible when turned off", async () => {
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
            catalog={catalog}
            autoPick={autoPick()}
            connected
            banner={() => null}
            onBack={() => {}}
            onRegisterCloseGuard={() => {}}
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
    flush();
    expect([isOn(), toggle.disabled]).toEqual([true, false]);
    expect(document.querySelector("[data-auto-hint]")?.textContent).toContain("Haiku 5.5");
    expect(document.body.textContent).not.toContain("No fast model installed");

    setEnabled(false);
    flush();
    expect([isOn(), toggle.disabled, trigger() !== null]).toEqual([false, false, true]);

    setAutoPick({ kind: "not-installed" });
    flush();
    expect([isOn(), toggle.disabled]).toEqual([false, true]);
    trigger()!.click();
    flush();
    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    popover
      .querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Auto"] [role="option"]')!
      .click();
    flush();
    expect(savePredictionModel).toHaveBeenLastCalledWith(null, false);
    expect(isOn()).toBe(false);
    trigger()!.click();
    flush();
    const reopened = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    [...reopened.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]')]
      .find((el) => (el.getAttribute("aria-label") ?? el.textContent)?.includes("Codex"))!
      .click();
    flush();
    [...reopened.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((el) => el.textContent?.includes("GPT-6"))!
      .click();
    flush();
    expect(savePredictionModel).toHaveBeenCalledWith("codex/gpt-6", true);
    expect([isOn(), toggle.disabled]).toEqual([true, false]);
    expect(togglePredictions).not.toHaveBeenCalled();
  });

  it("shows loading and offline fallbacks before predictions load", () => {
    const [connected, setConnected] = createSignal(true);
    const store = {
      predictions: () => null,
      pendingPredictions: () => null,
      savingPredictions: () => false,
      togglePredictions: async () => {},
      savePredictionModel: async () => {},
    } as unknown as SystemStore;

    dispose = render(
      () => (
        <div role="dialog">
          <PromptPredictionsSection
            store={store}
            catalog={catalog}
            autoPick={null}
            connected={connected()}
            banner={() => null}
            onBack={() => {}}
            onRegisterCloseGuard={() => {}}
          />
        </div>
      ),
      document.body,
    );

    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    setConnected(false);
    flush();
    expect(document.body.textContent).toContain("Not connected");
  });
});
