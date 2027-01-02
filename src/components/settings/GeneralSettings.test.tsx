import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import { fetchAutoPick, type AutoPick, type AutoPluginId } from "../../lib/settings/autoModel";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { PromptPredictions, ThreadTitles } from "../../lib/settings/systemAdmin";
import {
  LANGUAGE_STORAGE_KEY,
  LOCALE_AUTONYMS,
  PSEUDO_LOCALE,
  SUPPORTED_LOCALES,
} from "../../lib/i18n/locales";
import type { LanguagePreference } from "../../lib/i18n/locales";
import type * as I18nRuntime from "../../lib/i18n/runtime";
import type { I18nSwitchResult } from "../../lib/i18n/runtime";
import { bindSurface, surface } from "../../lib/surface";
import { DEFAULT_DICTATION_CONFIG_VIEW } from "../../lib/dictation/dictationConfig";
import { fakeStore, mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const systemStore = (
  togglePredictions = () => {},
  predictions: Partial<PromptPredictions> = {},
  extra: Record<string, unknown> = {},
) =>
  fakeStore({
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
const dictationStore = fakeStore({
  loaded: () => true,
  engineKnown: () => true,
  config: () => DEFAULT_DICTATION_CONFIG_VIEW,
});
const stores = new Map<unknown, object>();
vi.mock("../../lib/settings/systemStore", async (load) => ({
  ...(await load<object>()),
  getSystemStore: (c: unknown) => stores.get(c) ?? systemStore(),
}));
vi.mock("../../lib/dictation/dictationConfigStore", async (load) => ({
  ...(await load<object>()),
  getDictationConfigStore: () => dictationStore,
}));
const [mockPendingPreference, setMockPendingPreference] = createRoot(() =>
  createSignal<LanguagePreference | null>(null),
);
let languageSwitchOverride: ((pref: LanguagePreference) => Promise<I18nSwitchResult>) | null = null;
const realI18nRuntime = await vi.importActual<typeof I18nRuntime>("../../lib/i18n/runtime");
vi.mock("../../lib/i18n/runtime", async (load) => {
  const actual = await load<typeof I18nRuntime>();
  return {
    ...actual,
    pendingLocalePreference: () => mockPendingPreference() ?? actual.pendingLocalePreference(),
    setLanguagePreference: (pref: Parameters<typeof actual.setLanguagePreference>[0]) =>
      languageSwitchOverride ? languageSwitchOverride(pref) : actual.setLanguagePreference(pref),
  };
});
const { default: GeneralSettings } = await import("./GeneralSettings");

let view: MountedSettings | null = null;
afterEach(async () => {
  view?.close();
  view = null;
  stores.clear();
  languageSwitchOverride = null;
  setMockPendingPreference(null);
  delete (window as { __REN_SHELL__?: unknown }).__REN_SHELL__;
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  await realI18nRuntime.setLanguagePreference("system");
  await realI18nRuntime.setLocale("en", "en");
  resetRegisteredAlternateAccounts();
  const off = bindSurface(document, { location: { search: "" } }, null);
  off();
});
const makeClient = () => ({ projects: { projects: () => [] } }) as unknown as RenDaemonClient;
const [client, setClient] = createRoot(() => createSignal(makeClient()));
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
  it("keeps ready preferences independent of speech model loading and errors", async () => {
    const [error, setError] = createRoot(() => createSignal<string | null>(null));
    const s = mountWith(
      {},
      {
        loaded: () => Boolean(error()),
        loadError: (sources?: readonly string[]) =>
          !sources || sources.includes("models") ? error() : null,
      },
    );
    expect(s.container.querySelector("[data-titles]")).not.toBeNull();
    expect(s.container.querySelector('[aria-busy="true"]')).toBeNull();

    setError("Speech model request failed");
    flushSync();
    expect(s.container.querySelector('[role="alert"]')).toBeNull();
    s.click("[data-dictation]");
    await vi.waitFor(() =>
      expect(s.container.querySelector('[role="alert"]')?.textContent).toContain(error()),
    );
  });

  it("drills into Voice dictation, Thread titles, and Prompt predictions, toggles in place, restores focus, and rebinds on client swap", async () => {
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
    flushSync();
    const s = mount();

    const dictation = s.container.querySelector("[data-dictation]")!;
    expect(dictation.textContent).toContain("Voice dictation");
    expect(dictation.textContent).toContain("Host");
    expect(dictation.textContent).not.toContain("On");
    s.click("[data-dictation]");
    await vi.waitFor(() => expect(s.title()).toBe("Voice dictation"));
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");

    s.click('[data-titles] [role="switch"]');
    expect(titleToggles).toHaveBeenCalledOnce();
    expect(s.title()).toBe("Settings");
    s.click('[data-titles] button:not([role="switch"])');
    expect(s.title()).toBe("Thread titles");
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");

    s.click('[data-predictions] [role="switch"]');
    expect(toggles).toEqual(["c1"]);
    expect(s.title()).toBe("Settings");
    s.click('[data-predictions] button:not([role="switch"])');
    expect(s.title()).toBe("Prompt predictions");
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");
    await new Promise((r) => requestAnimationFrame(r));
    expect(document.activeElement).toBe(
      s.container.querySelector('[data-predictions] button:not([role="switch"])'),
    );

    setClient(c2);
    flushSync();
    s.click('[data-predictions] [role="switch"]');
    expect(toggles).toEqual(["c1", "c2"]);
    expect(s.errors).toEqual([]);
  });

  it("shows only Reading and input and Thread assistance sections with no Git, Shortcuts, or About rows", () => {
    const s = mount();
    const headings = [...s.container.querySelectorAll("h3")].map((el) => el.textContent?.trim());
    expect(headings).toEqual(["Reading and input", "Thread assistance"]);
    expect(
      s.container.querySelector('[role="switch"][aria-label="Keep main checkout up to date"]'),
    ).toBeNull();
    expect(s.container.querySelector("[data-shortcuts]")).toBeNull();
    expect(s.container.textContent).not.toContain("Paseo");
  });

  it("renders the Surface rail first in Reading and input and toggles between Slate and Black", () => {
    const unbind = bindSurface(document, { location: { search: "" } }, null);
    const s = mount();
    const firstCard = s.container.querySelector("[data-surface-row]")!.parentElement!;
    expect(firstCard.firstElementChild?.hasAttribute("data-surface-row")).toBe(true);
    expect(firstCard.firstElementChild?.textContent).toContain("Surface");
    expect(firstCard.firstElementChild?.textContent).toContain("Cool gray or pure black");

    const group = s.container.querySelector('[role="radiogroup"][aria-label="Surface"]')!;
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((el) => el.textContent?.trim())).toEqual(["Slate", "Black"]);
    const slateRadio = must(radios[0], "Slate radio");
    const blackRadio = must(radios[1], "Black radio");
    expect(slateRadio.getAttribute("aria-checked")).toBe("true");
    expect(blackRadio.getAttribute("aria-checked")).toBe("false");

    blackRadio.click();
    flushSync();
    expect(surface()).toBe("amoled");
    expect(document.documentElement.dataset.surface).toBe("amoled");
    expect(blackRadio.getAttribute("aria-checked")).toBe("true");

    slateRadio.click();
    flushSync();
    expect(surface()).toBe("slate");
    expect(document.documentElement.dataset.surface).toBeUndefined();
    expect(slateRadio.getAttribute("aria-checked")).toBe("true");
    unbind();
  });

  it("summarizes Prompt predictions with alternate account tag, queries Auto model on the subpage, and degrades gracefully without auto RPC", async () => {
    const catalog = [
      { harnessId: "claude", label: "Claude Code", models: [{ id: "h", label: "Haiku 5.5" }] },
    ] as unknown as HarnessCatalogEntry[];
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    flushSync();
    const configured = mountWith({ model: { provider: "claude-alt", model: "h" } }, {}, catalog);
    const configuredRow = configured.container.querySelector("[data-predictions]")!;
    expect(configuredRow.textContent).toContain("Claude Code / Haiku 5.5");
    expect(configuredRow.querySelector("[data-account-tag]")?.textContent).toBe("Alternate");
    configured.close();

    const s = mountWith(
      {},
      { autoPick: async () => ({ kind: "model", provider: "claude-alt", model: "h" }) },
      catalog,
    );
    await flush();
    expect(s.container.querySelector("[data-predictions]")!.textContent).toContain("Auto model");
    s.click('[data-predictions] button:not([role="switch"])');
    expect(s.title()).toBe("Prompt predictions");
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
    old.click('[data-predictions] button:not([role="switch"])');
    flushSync();
    expect(old.container.textContent).toContain("Auto prefers the fastest available model");
    expect(old.errors).toEqual([]);
  });

  it("disables both toggles while Auto has no fast model and still opens the Prompt predictions subpage", async () => {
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
    s.click('[data-predictions] button:not([role="switch"])');
    expect(s.title()).toBe("Prompt predictions");
    expect(s.container.querySelector("#prompt-predictions-model")).not.toBeNull();
    expect(s.errors).toEqual([]);
  });

  it("blocks back, escape, and close while a prediction model save is in flight on the subpage", () => {
    const [saving, setSaving] = createSignal(true);
    const s = mountWith({}, { savingPredictions: saving });
    s.click('[data-predictions] button:not([role="switch"])');
    expect(s.title()).toBe("Prompt predictions");
    s.back();
    expect(s.title()).toBe("Prompt predictions");
    expect([s.escape(), s.requestClose()]).toEqual([true, true]);
    expect(s.title()).toBe("Prompt predictions");
    setSaving(false);
    flushSync();
    expect(s.requestClose()).toBe(false);
    expect(s.escape()).toBe(true);
    expect(s.title()).toBe("Settings");
    expect(s.errors).toEqual([]);
  });

  it("renders the Language picker after Surface in browser/PWA mode, switches live with autonyms, and excludes en-XA", async () => {
    const s = mount();
    const surfaceRow = must(
      s.container.querySelector("[data-surface-row]") ?? undefined,
      "Surface row",
    );
    const languageRow = must(
      s.container.querySelector("[data-language-row]") ?? undefined,
      "Language row",
    );
    expect(surfaceRow.nextElementSibling).toBe(languageRow);
    expect(languageRow.hasAttribute("data-language-native")).toBe(false);

    const trigger = must(
      languageRow.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Language"]') ??
        undefined,
      "Language combobox",
    );
    expect(trigger.textContent).toContain("System language");

    trigger.click();
    flushSync();
    const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    const labels = options.map((opt) => opt.textContent?.trim());
    expect(labels).toEqual([
      "System language",
      ...SUPPORTED_LOCALES.map((locale) => LOCALE_AUTONYMS[locale]),
    ]);
    expect(labels.some((label) => label?.includes(PSEUDO_LOCALE))).toBe(false);

    const jaOption = must(
      options.find((opt) => opt.textContent?.trim() === "日本語"),
      "Japanese option",
    );
    jaOption.click();

    await vi.waitFor(() => {
      expect(document.documentElement.lang).toBe("ja");
    });
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("ja");
    expect(s.container.querySelector("h3")?.textContent?.trim()).toBe("表示と入力");
    expect(trigger.getAttribute("aria-label")).toBe("言語");
    expect(trigger.textContent).toContain("日本語");
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    flushSync();
    const jaOptions = [
      ...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'),
    ];
    const systemOption = must(jaOptions[0], "System language option");
    expect(systemOption.textContent?.trim()).toBe("システムの言語");
    systemOption.click();

    await vi.waitFor(() => {
      expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    });
    expect(s.errors).toEqual([]);
  });

  it("keeps the active language and shows a dismissible alert when a language pack fails to load", async () => {
    languageSwitchOverride = async () => ({
      ok: false,
      stale: false,
      error: "Couldn't load language pack.",
    });
    const s = mount();
    const trigger = must(
      s.container.querySelector<HTMLButtonElement>(
        '[data-language-row] [role="combobox"][aria-label="Language"]',
      ) ?? undefined,
      "Language combobox",
    );

    trigger.click();
    flushSync();
    const deOption = must(
      [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find(
        (opt) => opt.textContent?.trim() === "Deutsch",
      ),
      "German option",
    );
    deOption.click();

    await vi.waitFor(() => {
      expect(s.container.querySelector('[role="alert"]')?.textContent).toContain(
        "Couldn't load language pack.",
      );
    });
    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(trigger.textContent).toContain("System language");

    const dismiss = must(
      s.container.querySelector<HTMLButtonElement>('[role="alert"] button') ?? undefined,
      "Dismiss button",
    );
    dismiss.click();
    flushSync();
    expect(s.container.querySelector('[role="alert"]')).toBeNull();
    expect(s.errors).toEqual([]);
  });

  it("shows a read-only Language row with OS System Settings guidance on native macOS and iOS shells", async () => {
    await realI18nRuntime.setLocale("ja", "ja");
    (window as { __REN_SHELL__?: unknown }).__REN_SHELL__ = {
      platform: "macos",
      home: "http://127.0.0.1:5174",
      nativeApi: 1,
      locale: "ja",
    };
    const mac = mount();
    const macRow = must(
      mac.container.querySelector("[data-language-row]") ?? undefined,
      "macOS Language row",
    );
    expect(macRow.getAttribute("data-language-native")).toBe("macos");
    expect(macRow.querySelector('[role="combobox"]')).toBeNull();
    expect(macRow.textContent).toContain("日本語");
    expect(macRow.textContent).toContain("システム設定 › 一般 › 言語と地域で変更");
    mac.close();

    await realI18nRuntime.setLocale("en", "en");
    (window as { __REN_SHELL__?: unknown }).__REN_SHELL__ = {
      platform: "ios",
      home: "tauri://localhost",
      nativeApi: 1,
      locale: "en",
    };
    const ios = mount();
    const iosRow = must(
      ios.container.querySelector("[data-language-row]") ?? undefined,
      "iOS Language row",
    );
    expect(iosRow.getAttribute("data-language-native")).toBe("ios");
    expect(iosRow.querySelector('[role="combobox"]')).toBeNull();
    expect(iosRow.textContent).toContain("English");
    expect(iosRow.textContent).toContain("Change in iOS Settings › ren › Language");
    expect(ios.errors).toEqual([]);
  });

  it("allows reselecting the previous language to cancel an in-flight switch even after remounting General", async () => {
    const jaDeferred = Promise.withResolvers<I18nSwitchResult>();
    const calls: string[] = [];
    languageSwitchOverride = (pref) => {
      calls.push(pref);
      setMockPendingPreference(pref);
      if (pref === "ja") return jaDeferred.promise;
      setMockPendingPreference(null);
      return Promise.resolve({ ok: true, locale: "en", formatLocale: "en" });
    };

    const first = mount();
    const firstTrigger = must(
      first.container.querySelector<HTMLButtonElement>(
        '[data-language-row] [role="combobox"][aria-label="Language"]',
      ) ?? undefined,
      "Language combobox",
    );

    firstTrigger.click();
    flushSync();
    must(
      [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find(
        (opt) => opt.textContent?.trim() === "日本語",
      ),
      "Japanese option",
    ).click();
    flushSync();
    expect(firstTrigger.textContent).toContain("日本語");
    first.close();

    const reopened = mount();
    const reopenedTrigger = must(
      reopened.container.querySelector<HTMLButtonElement>(
        '[data-language-row] [role="combobox"][aria-label="Language"]',
      ) ?? undefined,
      "Reopened Language combobox",
    );
    expect(reopenedTrigger.textContent).toContain("日本語");

    reopenedTrigger.click();
    flushSync();
    must(
      [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find(
        (opt) => opt.textContent?.trim() === "System language",
      ),
      "System language option",
    ).click();

    await vi.waitFor(() => {
      expect(calls).toEqual(["ja", "system"]);
    });

    jaDeferred.resolve({ ok: false, stale: true });
    await flush();
    expect(reopenedTrigger.textContent).toContain("System language");
    expect(reopened.container.querySelector('[role="alert"]')).toBeNull();
    expect(reopened.errors).toEqual([]);
  });

  it("skips autoPick when explicit fast models are configured, caches list checks by catalog, and revalidates detail pages across cooldown expiry", async () => {
    const catalogA: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        defaultPermissionId: null,
        permissions: [],
        models: [
          {
            id: "h",
            label: "Haiku",
            description: null,
            isDefault: false,
            legacy: false,
            reasoningOptions: [],
            defaultReasoningId: null,
          },
        ],
      },
    ];
    const catalogB: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        defaultPermissionId: null,
        permissions: [],
        models: [
          {
            id: "h2",
            label: "Haiku 2",
            description: null,
            isDefault: false,
            legacy: false,
            reasoningOptions: [],
            defaultReasoningId: null,
          },
        ],
      },
    ];

    const configuredAutoPick = vi.fn(async (): Promise<AutoPick | null> => ({
      kind: "model",
      provider: "claude",
      model: "h",
    }));
    const configured = mountWith(
      { model: { provider: "claude", model: "h" } },
      {
        titles: (): ThreadTitles => ({
          enabled: true,
          primary: { provider: "claude", model: "h" },
          fallback: null,
          rest: [],
          instructions: "",
        }),
        autoPick: configuredAutoPick,
      },
      catalogA,
    );
    await flush();
    expect(configuredAutoPick).not.toHaveBeenCalled();
    configured.click('[data-predictions] button:not([role="switch"])');
    await flush();
    expect(configuredAutoPick).toHaveBeenCalledTimes(1);
    configured.close();
    view = null;

    const autoClient = makeClient();
    let currentAnswer: AutoPick = { kind: "none" };
    const cachedAutoPick = vi.fn(async (): Promise<AutoPick | null> => currentAnswer);
    stores.set(autoClient, systemStore(undefined, {}, { autoPick: cachedAutoPick }));
    setClient(autoClient);
    flushSync();

    const first = mount(catalogA);
    await flush();
    expect(cachedAutoPick).toHaveBeenCalledTimes(1);
    first.close();
    view = null;

    const second = mount(catalogA);
    await flush();
    expect(cachedAutoPick).toHaveBeenCalledTimes(1);
    second.click('[data-predictions] button:not([role="switch"])');
    await flush();
    expect(cachedAutoPick).toHaveBeenCalledTimes(2);
    expect(second.container.querySelector("[data-auto-hint]")?.textContent).toContain(
      "No model available right now",
    );
    second.back();
    currentAnswer = { kind: "model", provider: "claude", model: "h" };
    second.click('[data-predictions] button:not([role="switch"])');
    await flush();
    expect(cachedAutoPick).toHaveBeenCalledTimes(3);
    expect(second.container.querySelector("[data-auto-hint]")?.textContent).toContain("Haiku");
    second.close();
    view = null;

    const invalidated = mount(catalogB);
    await flush();
    expect(cachedAutoPick).toHaveBeenCalledTimes(4);
    invalidated.close();
    view = null;
  });
});
