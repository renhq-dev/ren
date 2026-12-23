import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import type { AppUpdatesStore } from "../../lib/platform/appUpdates";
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
const updates = fakeStore<AppUpdatesStore>({
  current: {
    bundleId: "test",
    builtAt: "2026-01-01T00:00:00.000Z",
    minNativeApi: 1,
    appVersion: "0.0.1",
  },
  shell: null,
  state: () => "idle",
  manualChecking: () => false,
  lastCheckedAt: () => null,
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
const mount = (
  catalog: readonly HarnessCatalogEntry[] = [],
  opts: { updates?: AppUpdatesStore; onOpenHosts?: () => void } = {},
) =>
  (view = mountSettings((onReg) => (
    <GeneralSettings
      client={client()}
      connected
      appUpdates={opts.updates ?? updates}
      onRegisterCloseGuard={onReg}
      harnessCatalog={catalog}
      entryPage={null}
      onEntryPageShown={() => {}}
      onOpenHosts={opts.onOpenHosts}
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
const rowText = (settings: MountedSettings, title: string) =>
  [...settings.container.querySelectorAll("span")].find((span) => span.textContent === title)
    ?.parentElement?.parentElement ?? undefined;

describe("GeneralSettings contract", () => {
  it("drills into Voice dictation and Prompt predictions with Escape and rebinds open section on client swap", () => {
    const toggles: string[] = [];
    const c1 = makeClient();
    const c2 = makeClient();
    stores.set(
      c1,
      systemStore(() => toggles.push("c1")),
    );
    stores.set(
      c2,
      systemStore(() => toggles.push("c2")),
    );
    setClient(c1);
    const s = mount();

    expect(s.container.querySelector("[data-dictation]")?.textContent).toContain("Voice dictation");
    s.click("[data-dictation]");
    expect(s.title()).toBe("Voice dictation");
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");

    s.click("[data-predictions]");
    expect(s.title()).toBe("Prompt predictions");
    setClient(c2);
    s.click('[role="switch"][aria-label="Prompt predictions"]');
    expect(toggles).toEqual(["c2"]);
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");
    expect(s.errors).toEqual([]);
  });

  it("switches main checkout updates", () => {
    const toggle = vi.fn();
    const selector = '[role="switch"][aria-label="Keep main checkout up to date"]';
    const s = mountWith(
      {},
      {
        mainCheckoutAutoUpdate: () => ({ enabled: true }),
        pendingMainCheckoutAutoUpdate: () => null,
        toggleMainCheckoutAutoUpdate: toggle,
      },
    );
    expect(s.container.querySelector(selector)?.getAttribute("aria-checked")).toBe("true");
    s.click(selector);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("keeps About quiet when no update is offered and shows a Hosts jump link only when one is offered", () => {
    const onOpenHosts = vi.fn();
    for (const state of ["idle", "up-to-date", "error"] as const) {
      const s = mount([], {
        onOpenHosts,
        updates: fakeStore<AppUpdatesStore>({
          current: updates.current,
          shell: null,
          state: () => state,
        }),
      });
      const headings = [...s.container.querySelectorAll("h3")].map((el) => el.textContent?.trim());
      expect(headings).toContain("About");
      expect(headings).not.toContain("Updates & about");
      const ren = rowText(s, "ren")!;
      expect(ren.textContent).toContain(`v${__REN_VERSION__}`);
      expect(ren.querySelector('[role="status"]')).toBeNull();
      expect(ren.querySelector("button")).toBeNull();
      expect(s.container.querySelector("[data-open-hosts]")).toBeNull();
      expect(s.container.querySelector('[aria-label="Check for updates"]')).toBeNull();
      expect(s.container.querySelector('[aria-label="Copy ren update"]')).toBeNull();
      expect(s.container.textContent).toContain(
        "The daemon is based on Paseo, © Paseo contributors, Apache License 2.0",
      );
      s.close();
    }

    for (const state of ["update-ready", "release-available", "native-update-required"] as const) {
      onOpenHosts.mockClear();
      const s = mount([], {
        onOpenHosts,
        updates: fakeStore<AppUpdatesStore>({
          current: updates.current,
          shell: null,
          state: () => state,
        }),
      });
      const ren = rowText(s, "ren")!;
      expect(ren.textContent).toContain("Update available");
      expect(ren.querySelector('[role="status"]')).toBeNull();
      const jump = s.container.querySelector<HTMLButtonElement>("[data-open-hosts]")!;
      expect(jump.textContent?.trim()).toBe("Hosts");
      jump.click();
      expect(onOpenHosts).toHaveBeenCalledOnce();
      s.close();
    }
  });

  it("queries Auto model, tags alternate accounts, and degrades gracefully without auto RPC", async () => {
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
    s.click("[data-predictions]");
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
    old.click("[data-predictions]");
    await flush();
    expect(old.container.textContent).toContain("Auto prefers the fastest available model");
    expect(old.errors).toEqual([]);
  });

  it("lists both features as off while Auto has no fast model", async () => {
    const s = mountWith({}, { autoPick: async () => ({ kind: "not-installed" }) });
    expect(s.container.querySelector("[data-predictions]")!.textContent).toBe(
      "Prompt predictionsAuto modelOn",
    );
    await flush();
    expect(s.container.querySelector("[data-predictions]")!.textContent).toBe(
      "Prompt predictionsNo fast model installedOff",
    );
    expect(s.container.querySelector("[data-titles]")!.textContent).toBe(
      "Thread titlesNo fast model installedOff",
    );
    expect(s.errors).toEqual([]);
  });
});
