import { createEffect, createRoot, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { catalog as enCatalog } from "./generated/catalogs/en.ts";
import { catalog as esCatalog } from "./generated/catalogs/es.ts";
import { catalog as jaCatalog } from "./generated/catalogs/ja.ts";
import { LANGUAGE_STORAGE_KEY, SUPPORTED_LOCALES, type RuntimeLocale } from "./locales.ts";
import type { CompiledCatalog } from "./messages.ts";
import {
  createI18nRuntime,
  defaultCatalogLoader,
  i18n,
  i18nStatus,
  initI18n,
  localePreference,
  setLanguagePreference,
  setLocale,
  t,
  type CatalogModule,
} from "./runtime.ts";
import { startupText } from "./startup.ts";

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
    expect(observed).toEqual(["common.actions.save", "保存"]);

    await runtime.setLocale("es");
    expect(doc.documentElement.lang).toBe("es");
    expect(observed).toEqual(["common.actions.save", "保存", "Guardar"]);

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

  it("loads compiled locale chunks lazily via defaultCatalogLoader and exposes singleton runtime controls", async () => {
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
  });
});
