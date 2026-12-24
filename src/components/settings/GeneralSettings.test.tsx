import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import { fetchAutoPick, type AutoPick, type AutoPluginId } from "../../lib/settings/autoModel";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { PromptPredictions, ThreadTitles } from "../../lib/settings/systemAdmin";
import { DEFAULT_VOICE_CONFIG_VIEW } from "../../lib/voice/voiceConfig";
import { fakeStore, mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const systemStore = (
  togglePredictions = () => {},
  predictions: Partial<PromptPredictions> = {},
  extra: Record<string, unknown> = {},
) =>
  fakeStore<object>({
    togglePredictions,
    toggleTitles: () => {},
    autoPick: async (): Promise<AutoPick | null> => null,
    dictation: () => ({ enabled: true }),
    models: () => [],
    pendingModels: () => new Map(),
    titles: (): ThreadTitles => ({
      enabled: true,
      primary: null,
      fallback: null,
      rest: [],
      instructions: "",
    }),
    pendingTitles: () => null,
    savingTitles: () => false,
    loaded: () => true,
    predictions: () => ({ enabled: true, model: null, ...predictions }),
    pendingPredictions: () => null,
    savingPredictions: () => false,
    ...extra,
  });
const voiceStore = fakeStore<object>({
  loaded: () => true,
  engineKnown: () => true,
  config: () => DEFAULT_VOICE_CONFIG_VIEW,
});
const stores = new Map<unknown, object>();
vi.mock("../../lib/settings/systemStore", async (load) => ({
  ...(await load<object>()),
  getSystemStore: (c: unknown) => stores.get(c) ?? systemStore(),
}));
vi.mock("../../lib/voice/voiceConfigStore", async (load) => ({
  ...(await load<object>()),
  getVoiceConfigStore: () => voiceStore,
}));
const { default: GeneralSettings } = await import("./GeneralSettings");

let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
  stores.clear();
  resetRegisteredAlternateAccounts();
});
const makeClient = () => ({ projects: { projects: () => [] } }) as unknown as RenDaemonClient;
const [client, setClient] = createSignal(makeClient());
const flush = () => new Promise((r) => setTimeout(r));
const mount = (catalog: readonly HarnessCatalogEntry[] = []) =>
  (view = mountSettings((onReg) => (
    <GeneralSettings
      client={client()}
      connected
      onRegisterCloseGuard={onReg}
      harnessCatalog={catalog}
      entryPage={null}
      onEntryPageShown={() => {}}
      onRequestDialogClose={() => {}}
    />
  )));
const mountWith = (
  predictions: Partial<PromptPredictions>,
  extra: Record<string, unknown> = {},
  catalog: readonly HarnessCatalogEntry[] = [],
) => {
  const next = makeClient();
  stores.set(next, systemStore(undefined, predictions, extra));
  setClient(next);
  return mount(catalog);
};

describe("GeneralSettings contract", () => {
  it("drills into Voice dictation and Thread titles, toggles Thread titles and inline Prompt predictions, and rebinds on client swap", () => {
    const toggles: string[] = [];
    const titleToggles = vi.fn();
    const c1 = makeClient();
    const c2 = makeClient();
    stores.set(
      c1,
      systemStore(() => toggles.push("c1"), {}, { toggleTitles: titleToggles }),
    );
    stores.set(
      c2,
      systemStore(() => toggles.push("c2"), {}, { toggleTitles: titleToggles }),
    );
    setClient(c1);
    const s = mount();

    const dictation = s.container.querySelector("[data-dictation]")!;
    expect(dictation.textContent).toContain("Voice dictation");
    expect(dictation.textContent).toContain("Host");
    expect(dictation.textContent).not.toContain("On");
    s.click("[data-dictation]");
    expect(s.title()).toBe("Voice dictation");
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");

    s.click('[data-titles] [role="switch"]');
    expect(titleToggles).toHaveBeenCalledOnce();
    expect(s.title()).toBe("Settings");
    s.click('[data-titles] button:not([role="switch"])');
    expect(s.title()).toBe("Thread titles");
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");

    setClient(c2);
    s.click('[role="switch"][aria-label="Prompt predictions"]');
    expect(toggles).toEqual(["c2"]);
    expect(s.errors).toEqual([]);
  });

  it("shows only Reading & input and Thread assistance sections with no Git, Shortcuts, or About rows", () => {
    const s = mount();
    const headings = [...s.container.querySelectorAll("h3")].map((el) => el.textContent?.trim());
    expect(headings).toEqual(["Reading & input", "Thread assistance"]);
    expect(
      s.container.querySelector('[role="switch"][aria-label="Keep main checkout up to date"]'),
    ).toBeNull();
    expect(s.container.querySelector("[data-shortcuts]")).toBeNull();
    expect(s.container.textContent).not.toContain("Paseo");
  });

  it("queries Auto model inline, tags alternate accounts, and degrades gracefully without auto RPC", async () => {
    const catalog = [
      { provider: "claude", label: "Claude Code", models: [{ id: "h", label: "Haiku 5.5" }] },
    ] as unknown as HarnessCatalogEntry[];
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    const s = mountWith(
      {},
      { autoPick: async () => ({ kind: "model", provider: "claude-alt", model: "h" }) },
      catalog,
    );
    await flush();
    expect(s.container.querySelector("[data-auto-hint] [data-account-tag]")?.textContent).toBe(
      "Alternate",
    );
    s.close();

    const old = mountWith(
      {},
      {
        autoPick: (p: AutoPluginId) =>
          fetchAutoPick(
            {
              invokePluginRpc: async () => {
                throw new Error("Unknown plugin RPC: auto");
              },
            },
            p,
          ),
      },
      catalog,
    );
    await flush();
    expect(old.container.textContent).toContain("Auto prefers the fastest available model");
    expect(old.errors).toEqual([]);
  });

  it("disables both toggles while Auto has no fast model and keeps the inline prediction model picker reachable", async () => {
    const s = mountWith({}, { autoPick: async () => ({ kind: "not-installed" }) });
    await flush();
    const titleToggle = s.container.querySelector<HTMLButtonElement>(
      '[data-titles] [role="switch"]',
    )!;
    const predToggle = s.container.querySelector<HTMLButtonElement>(
      '[data-predictions] [role="switch"]',
    )!;
    expect(titleToggle.getAttribute("aria-checked")).toBe("false");
    expect(titleToggle.disabled).toBe(true);
    expect(predToggle.getAttribute("aria-checked")).toBe("false");
    expect(predToggle.disabled).toBe(true);
    expect(s.container.querySelector("[data-titles]")!.textContent).toContain(
      "No fast model installed",
    );
    expect(s.container.querySelector("[data-predictions]")!.textContent).toContain(
      "No fast model installed",
    );
    expect(s.container.querySelector("#prompt-predictions-model")).not.toBeNull();
    expect(s.errors).toEqual([]);
  });

  it("blocks subpage drill-ins and close while a prediction model save is in flight", () => {
    const [saving, setSaving] = createSignal(true);
    const s = mountWith({}, { savingPredictions: saving });
    s.click("[data-dictation]");
    expect(s.title()).toBe("Settings");
    s.click('[data-titles] button:not([role="switch"])');
    expect(s.title()).toBe("Settings");
    expect([s.escape(), s.requestClose()]).toEqual([true, true]);
    setSaving(false);
    s.click('[data-titles] button:not([role="switch"])');
    expect(s.title()).toBe("Thread titles");
    expect(s.errors).toEqual([]);
  });
});
