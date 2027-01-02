import { createEffect, createRoot, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { catalog as enCatalog } from "virtual:ren-i18n/en";
import { catalog as esCatalog } from "virtual:ren-i18n/es";
import { catalog as jaCatalog } from "virtual:ren-i18n/ja";
import { LANGUAGE_STORAGE_KEY, SUPPORTED_LOCALES, type RuntimeLocale } from "./locales.ts";
import type { CompiledCatalog } from "./messages.ts";
import {
  startupText,
  createI18nRuntime,
  defaultCatalogLoader,
  defaultNamespaceLoader,
  ensureI18nNamespaces,
  hasI18nNamespaces,
  i18n,
  i18nStatus,
  initI18n,
  localePreference,
  setLanguagePreference,
  setLocale,
  t,
  type CatalogModule,
} from "./runtime.ts";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const CATALOGS: Readonly<Partial<Record<RuntimeLocale, CompiledCatalog>>> = {
  en: enCatalog,
  ja: jaCatalog,
  es: esCatalog,
};

describe("i18n SolidJS runtime", () => {
  it("initializes from environment, updates <html lang>, and notifies reactive t() consumers", async () => {
    const doc = { documentElement: { lang: "en" } };
    const storage = createMemoryStorage();
    const runtime = createI18nRuntime({
      document: doc,
      storage,
      readSearch: () => "",
      readNativeLocale: () => null,
      readNavigatorLanguages: () => ["ja-JP"],
      readNavigatorLanguage: () => "ja-JP",
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: async (locale) => {
        const catalog = CATALOGS[locale];
        if (!catalog) throw new Error(`No catalog for ${locale}`);
        return { catalog };
      },
    });

    const observed: string[] = [];
    const dispose = createRoot((d) => {
      createEffect(
        () => runtime.t("common.actions.save"),
        (label) => {
          observed.push(label);
        },
      );
      return d;
    });

    const result = await runtime.init();
    expect(result).toEqual({ ok: true, locale: "ja", formatLocale: "ja-JP" });
    expect(runtime.i18n().locale).toBe("ja");
    expect(runtime.i18n().formatLocale).toBe("ja-JP");
    expect(runtime.resolveInitialLocale().source).toBe("navigator");
    expect(runtime.status()).toBe("ready");
    expect(doc.documentElement.lang).toBe("ja");
    expect(observed).toEqual(["Save", "保存"]);

    await runtime.setLocale("es");
    expect(doc.documentElement.lang).toBe("es");
    expect(observed).toEqual(["Save", "保存", "Guardar"]);

    dispose();
  });

  it("cancels stale async loads so an older slow response never overwrites a newer switch", async () => {
    const doc = { documentElement: { lang: "en" } };
    const storage = createMemoryStorage();
    const jaDeferred = deferred<CatalogModule>();
    const esDeferred = deferred<CatalogModule>();

    const runtime = createI18nRuntime({
      document: doc,
      storage,
      initialCatalog: enCatalog,
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: (locale) => {
        if (locale === "ja") return jaDeferred.promise;
        if (locale === "es") return esDeferred.promise;
        return Promise.resolve({ catalog: enCatalog });
      },
    });

    const slowJa = runtime.setLanguagePreference("ja");
    flush();
    expect(runtime.pendingPreference()).toBe("ja");
    const fastEs = runtime.setLanguagePreference("es");
    flush();
    expect(runtime.pendingPreference()).toBe("es");

    esDeferred.resolve({ catalog: esCatalog });
    expect(await fastEs).toEqual({ ok: true, locale: "es", formatLocale: "es" });
    expect(runtime.pendingPreference()).toBeNull();
    expect(runtime.i18n().locale).toBe("es");
    expect(doc.documentElement.lang).toBe("es");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("es");

    jaDeferred.resolve({ catalog: jaCatalog });
    expect(await slowJa).toEqual({ ok: false, stale: true });
    expect(runtime.i18n().locale).toBe("es");
    expect(doc.documentElement.lang).toBe("es");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("es");
    expect(runtime.status()).toBe("ready");
  });

  it("rolls back cleanly on loader failure without corrupting active locale, html lang, or stored preference", async () => {
    const doc = { documentElement: { lang: "en" } };
    const storage = createMemoryStorage({ [LANGUAGE_STORAGE_KEY]: "en" });
    const runtime = createI18nRuntime({
      document: doc,
      storage,
      initialCatalog: enCatalog,
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: async (locale) => {
        if (locale === "ja") throw new Error("network offline");
        return { catalog: enCatalog };
      },
    });

    const failed = await runtime.setLanguagePreference("ja");
    expect(failed).toEqual({
      ok: false,
      stale: false,
      error: startupText("en", "startup.catalogLoadFailed"),
    });
    expect(runtime.i18n().locale).toBe("en");
    expect(runtime.i18n().t("common.actions.save")).toBe("Save");
    expect(runtime.preference()).toBe("en");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    expect(doc.documentElement.lang).toBe("en");
    expect(runtime.status()).toBe("error");
    expect(runtime.pendingPreference()).toBeNull();
  });

  it("ignores stale load rejections after a newer switch succeeds", async () => {
    const jaDeferred = deferred<CatalogModule>();
    const esDeferred = deferred<CatalogModule>();
    const runtime = createI18nRuntime({
      document: { documentElement: { lang: "en" } },
      storage: createMemoryStorage(),
      initialCatalog: enCatalog,
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: (locale) => {
        if (locale === "ja") return jaDeferred.promise;
        if (locale === "es") return esDeferred.promise;
        return Promise.resolve({ catalog: enCatalog });
      },
    });

    const slowJa = runtime.setLocale("ja");
    const fastEs = runtime.setLocale("es");

    esDeferred.resolve({ catalog: esCatalog });
    expect(await fastEs).toEqual({ ok: true, locale: "es", formatLocale: "es" });

    jaDeferred.reject(new Error("timed out"));
    expect(await slowJa).toEqual({ ok: false, stale: true });
    expect(runtime.i18n().locale).toBe("es");
    expect(runtime.status()).toBe("ready");
  });

  it("clears stored preference and re-resolves system locale when switching back to system", async () => {
    const storage = createMemoryStorage({ [LANGUAGE_STORAGE_KEY]: "es" });
    const doc = { documentElement: { lang: "es" } };
    const runtime = createI18nRuntime({
      document: doc,
      storage,
      readSearch: () => "",
      readNativeLocale: () => null,
      readNavigatorLanguages: () => ["ja-JP"],
      readNavigatorLanguage: () => "ja-JP",
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: async (locale) => ({ catalog: CATALOGS[locale] ?? enCatalog }),
    });

    await runtime.init();
    expect(runtime.i18n().locale).toBe("es");

    const backToSystem = await runtime.setLanguagePreference("system");
    expect(backToSystem).toEqual({ ok: true, locale: "ja", formatLocale: "ja-JP" });
    expect(runtime.preference()).toBe("system");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(doc.documentElement.lang).toBe("ja");
  });

  it("rejects disabled locales in setLanguagePreference", async () => {
    const runtime = createI18nRuntime({
      document: { documentElement: { lang: "en" } },
      storage: createMemoryStorage(),
      initialCatalog: enCatalog,
      enabledLocales: ["en"],
      loadCatalog: async () => ({ catalog: jaCatalog }),
    });

    const result = await runtime.setLanguagePreference("ja");
    expect(result.ok).toBe(false);
    expect(runtime.i18n().locale).toBe("en");
  });

  it("loads English immediately and other locales lazily via defaultCatalogLoader and exposes singleton runtime controls", async () => {
    const enMod = await defaultCatalogLoader("en");
    expect(enMod.catalog["common.actions.cancel"]).toBe("Cancel");
    const pseudoMod = await defaultCatalogLoader("en-XA");
    expect(typeof pseudoMod.catalog["common.actions.cancel"]).toBe("string");
    expect(pseudoMod.catalog["common.items.count"]).toMatchObject({
      one: expect.stringMatching(/^\[.*\{count\}.*\]$/),
      other: expect.stringMatching(/^\[.*\{count\}.*\]$/),
    });

    const initResult = await initI18n();
    expect(initResult.ok).toBe(true);
    expect(i18n().locale).toBe("en");
    expect(t("common.actions.cancel")).toBe("Cancel");
    expect(localePreference()).toBe("system");
    expect(i18nStatus()).toBe("ready");

    const switched = await setLocale("ja");
    expect(switched.ok).toBe(true);
    expect(t("common.actions.cancel")).toBe("キャンセル");

    const prefResult = await setLanguagePreference("en");
    expect(prefResult.ok).toBe(true);
    expect(i18n().locale).toBe("en");
    await setLanguagePreference("system");

    const enSettings = await defaultNamespaceLoader("en", "settings");
    expect(enSettings.catalog["settings.about.upToDate"]).toBe("Up to date");
    expect(enCatalog["settings.about.upToDate"]).toBeUndefined();
    const jaSettings = await defaultNamespaceLoader("ja", "settings");
    expect(typeof jaSettings.catalog["settings.about.upToDate"]).toBe("string");
    const pseudoSettings = await defaultNamespaceLoader("en-XA", "settings");
    expect(pseudoSettings.catalog["settings.about.upToDate"]).toMatch(/^\[.*\]$/);

    const enSchedules = await defaultNamespaceLoader("en", "schedules");
    expect(enSchedules.catalog["schedules.preset.daily"]).toBe("Daily");
    expect(enCatalog["schedules.preset.daily"]).toBeUndefined();
    const jaSchedules = await defaultNamespaceLoader("ja", "schedules");
    expect(typeof jaSchedules.catalog["schedules.preset.daily"]).toBe("string");
    const pseudoSchedules = await defaultNamespaceLoader("en-XA", "schedules");
    expect(pseudoSchedules.catalog["schedules.preset.daily"]).toMatch(/^\[.*\]$/);

    const enUsage = await defaultNamespaceLoader("en", "usage");
    expect(enUsage.catalog["usage.reset.soon"]).toBe("Resets soon");
    expect(enCatalog["usage.reset.soon"]).toBeUndefined();
    const jaUsage = await defaultNamespaceLoader("ja", "usage");
    expect(typeof jaUsage.catalog["usage.reset.soon"]).toBe("string");
    const pseudoUsage = await defaultNamespaceLoader("en-XA", "usage");
    expect(pseudoUsage.catalog["usage.reset.soon"]).toMatch(/^\[.*\]$/);

    await ensureI18nNamespaces(["settings", "whatsNew", "schedules", "usage"]);
    expect(hasI18nNamespaces(["settings", "whatsNew", "schedules", "usage"])).toBe(true);
  });

  it("loads lazy namespaces for active locale plus English fallback and reloads them atomically on locale switch", async () => {
    const loads: string[] = [];
    const jaBoot = deferred<CatalogModule>();
    const jaSettings = deferred<CatalogModule>();
    const enSettings = deferred<CatalogModule>();
    const esBoot = deferred<CatalogModule>();
    const esSettings = deferred<CatalogModule>();

    const runtime = createI18nRuntime({
      document: { documentElement: { lang: "en" } },
      storage: createMemoryStorage(),
      initialCatalog: enCatalog,
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: (locale) => {
        loads.push(`boot:${locale}`);
        if (locale === "ja") return jaBoot.promise;
        if (locale === "es") return esBoot.promise;
        return Promise.resolve({ catalog: enCatalog });
      },
      loadNamespace: (locale, namespace) => {
        loads.push(`ns:${locale}/${namespace}`);
        if (locale === "en" && namespace === "settings") return enSettings.promise;
        if (locale === "ja" && namespace === "settings") return jaSettings.promise;
        if (locale === "es" && namespace === "settings") return esSettings.promise;
        return Promise.resolve({ catalog: {} });
      },
    });

    expect(runtime.hasNamespaces(["settings"])).toBe(false);
    expect(runtime.i18n().hasKey("settings.about.upToDate")).toBe(false);

    const observed: string[] = [];
    const dispose = createRoot((d) => {
      createEffect(
        () => runtime.t("settings.about.upToDate"),
        (value) => {
          observed.push(value);
        },
      );
      return d;
    });

    const firstSwitch = runtime.setLocale("ja");
    jaBoot.resolve({ catalog: jaCatalog });
    expect(await firstSwitch).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    expect(loads).toEqual(["boot:ja"]);

    const firstEnsure = runtime.ensureNamespaces(["settings"]);
    const duplicateEnsure = runtime.ensureNamespaces(["settings"]);
    expect(loads).toEqual(["boot:ja", "ns:ja/settings", "ns:en/settings"]);
    expect(runtime.hasNamespaces(["settings"])).toBe(false);

    jaSettings.resolve({ catalog: { "settings.about.upToDate": "最新" } });
    enSettings.resolve({
      catalog: {
        "settings.about.upToDate": "Up to date",
        "settings.about.whatsNew": "What's new",
      },
    });
    await Promise.all([firstEnsure, duplicateEnsure]);
    flush();

    expect(runtime.hasNamespaces(["settings"])).toBe(true);
    expect(runtime.t("settings.about.upToDate")).toBe("最新");
    expect(runtime.t("settings.about.whatsNew")).toBe("What's new");

    const switchToEs = runtime.setLocale("es");
    expect(loads).toEqual([
      "boot:ja",
      "ns:ja/settings",
      "ns:en/settings",
      "boot:es",
      "ns:es/settings",
    ]);
    esBoot.resolve({ catalog: esCatalog });
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(runtime.i18n().locale).toBe("ja");
    expect(runtime.t("settings.about.upToDate")).toBe("最新");

    esSettings.resolve({ catalog: { "settings.about.upToDate": "Actualizado" } });
    expect(await switchToEs).toEqual({ ok: true, locale: "es", formatLocale: "es" });
    flush();

    expect(runtime.i18n().locale).toBe("es");
    expect(runtime.hasNamespaces(["settings"])).toBe(true);
    expect(runtime.t("settings.about.upToDate")).toBe("Actualizado");
    expect(observed).not.toContain("settings.about.upToDate".replace("settings.", "MISSING"));
    expect(observed.slice(-2)).toEqual(["最新", "Actualizado"]);

    dispose();
  });

  it("retries failed lazy namespace loads without poisoning subsequent locale switches and converges with concurrent locale switches", async () => {
    let failWhatsNew = true;
    const enGit = deferred<CatalogModule>();
    const jaBoot = deferred<CatalogModule>();
    const jaGit = deferred<CatalogModule>();

    const runtime = createI18nRuntime({
      document: { documentElement: { lang: "en" } },
      storage: createMemoryStorage(),
      initialCatalog: enCatalog,
      enabledLocales: SUPPORTED_LOCALES,
      loadCatalog: (locale) => {
        if (locale === "ja") return jaBoot.promise;
        return Promise.resolve({ catalog: CATALOGS[locale] ?? enCatalog });
      },
      loadNamespace: (locale, namespace) => {
        if (namespace === "whatsNew") {
          if (failWhatsNew) return Promise.reject(new Error("offline"));
          return Promise.resolve({
            catalog: { "whatsNew.title": locale === "ja" ? "新機能" : "What's new" },
          });
        }
        if (namespace === "git") {
          if (locale === "en") return enGit.promise;
          if (locale === "ja") return jaGit.promise;
        }
        return Promise.resolve({ catalog: {} });
      },
    });

    await expect(runtime.ensureNamespaces(["whatsNew"])).rejects.toThrow("offline");
    expect(runtime.hasNamespaces(["whatsNew"])).toBe(false);

    expect(await runtime.setLocale("es")).toEqual({ ok: true, locale: "es", formatLocale: "es" });
    expect(await runtime.setLocale("en")).toEqual({ ok: true, locale: "en", formatLocale: "en" });

    failWhatsNew = false;
    await runtime.ensureNamespaces(["whatsNew"]);
    expect(runtime.hasNamespaces(["whatsNew"])).toBe(true);
    expect(runtime.t("whatsNew.title")).toBe("What's new");

    const ensureGit = runtime.ensureNamespaces(["git"]);
    const switchJa = runtime.setLocale("ja");
    jaBoot.resolve({ catalog: jaCatalog });
    jaGit.resolve({ catalog: { "git.diff.loading": "差分を読み込み中" } });
    enGit.resolve({ catalog: { "git.diff.loading": "Loading diff" } });

    const [switchResult] = await Promise.all([switchJa, ensureGit]);
    expect(switchResult).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    expect(runtime.i18n().locale).toBe("ja");
    expect(runtime.hasNamespaces(["git", "whatsNew"])).toBe(true);
    expect(runtime.t("git.diff.loading")).toBe("差分を読み込み中");
    expect(runtime.t("whatsNew.title")).toBe("新機能");
  });
});
