import { createSignal, untrack, type Accessor } from "solid-js";
import { registerActiveFormatLocaleReader } from "../dateFormat";
import { registerErrorTranslatorReader } from "../errorText";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import { nativeShell } from "../platform/platform";
import { registerPlatformTranslator } from "../platform/platformText";
import { CATALOG_LOADERS, NAMESPACE_LOADERS } from "./generated/loaders.ts";
import type { PlainMessageKey, StartupMessageKey } from "./generated/types.ts";
import {
  ENABLED_LOCALES,
  LANGUAGE_STORAGE_KEY,
  PSEUDO_LOCALE,
  isRuntimeLocale,
  parseLanguagePreference,
  resolveLocale,
  type LanguagePreference,
  type Locale,
  type ResolvedLocale,
  type RuntimeLocale,
} from "./locales.ts";
import {
  createTranslator,
  registerActiveTranslatorReader,
  type CompiledCatalog,
  type PlainTranslateArgs,
  type Translator,
} from "./messages.ts";
import type { LazyI18nNamespace } from "./namespaces.ts";
import { catalog as english } from "virtual:ren-i18n/en";
import { STARTUP_CATALOGS } from "./generated/startup.ts";

export function startupText(locale: RuntimeLocale, key: StartupMessageKey): string {
  return locale === PSEUDO_LOCALE
    ? "[" + STARTUP_CATALOGS.en[key] + "]"
    : STARTUP_CATALOGS[locale][key];
}

export type I18nLoadStatus = "loading" | "ready" | "error";

export interface CatalogModule {
  readonly catalog: CompiledCatalog;
}

export type CatalogLoader = (locale: RuntimeLocale) => Promise<CatalogModule>;

export type NamespaceCatalogLoader = (
  locale: RuntimeLocale,
  namespace: LazyI18nNamespace,
) => Promise<CatalogModule>;

export type I18nSwitchResult =
  | { readonly ok: true; readonly locale: RuntimeLocale; readonly formatLocale: string }
  | { readonly ok: false; readonly stale: true }
  | { readonly ok: false; readonly stale: false; readonly error: string };

interface I18nRuntimeOptions {
  readonly loadCatalog?: CatalogLoader;
  readonly loadNamespace?: NamespaceCatalogLoader;
  readonly storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  readonly document?: { readonly documentElement: { lang: string } } | null;
  readonly readSearch?: () => string | null;
  readonly readNativeLocale?: () => string | null;
  readonly readNavigatorLanguages?: () => readonly string[] | null;
  readonly readNavigatorLanguage?: () => string | null;
  readonly allowQueryOverride?: boolean;
  readonly allowPseudo?: boolean;
  readonly enabledLocales?: readonly Locale[];
  readonly initialCatalog?: CompiledCatalog;
  readonly fallbackCatalog?: CompiledCatalog;
}

interface I18nRuntime {
  readonly i18n: Accessor<Translator>;
  readonly t: <K extends PlainMessageKey>(key: K, ...args: PlainTranslateArgs<K>) => string;
  readonly preference: Accessor<LanguagePreference>;
  readonly pendingPreference: Accessor<LanguagePreference | null>;
  readonly status: Accessor<I18nLoadStatus>;
  readonly resolveInitialLocale: () => ResolvedLocale;
  readonly init: () => Promise<I18nSwitchResult>;
  readonly setLocale: (locale: RuntimeLocale, formatLocale?: string) => Promise<I18nSwitchResult>;
  readonly setLanguagePreference: (preference: LanguagePreference) => Promise<I18nSwitchResult>;
  readonly ensureNamespaces: (namespaces: readonly LazyI18nNamespace[]) => Promise<void>;
  readonly hasNamespaces: (namespaces: readonly LazyI18nNamespace[]) => boolean;
}

export function defaultCatalogLoader(locale: RuntimeLocale): Promise<CatalogModule> {
  if (locale === "en") return Promise.resolve({ catalog: english });
  if (locale === PSEUDO_LOCALE) {
    if (
      import.meta.env.DEV ||
      import.meta.env.MODE === "gallery" ||
      import.meta.env.MODE === "test"
    ) {
      return import("virtual:ren-i18n/en-XA");
    }
    return Promise.reject(new Error());
  }
  return CATALOG_LOADERS[locale]();
}

export function defaultNamespaceLoader(
  locale: RuntimeLocale,
  namespace: LazyI18nNamespace,
): Promise<CatalogModule> {
  if (locale === PSEUDO_LOCALE) {
    if (
      import.meta.env.DEV ||
      import.meta.env.MODE === "gallery" ||
      import.meta.env.MODE === "test"
    ) {
      switch (namespace) {
        case "settings":
          return import("virtual:ren-i18n/en-XA/settings");
        case "switcher":
          return import("virtual:ren-i18n/en-XA/switcher");
        case "terminals":
          return import("virtual:ren-i18n/en-XA/terminals");
        case "git":
          return import("virtual:ren-i18n/en-XA/git");
        case "whatsNew":
          return import("virtual:ren-i18n/en-XA/whatsNew");
        case "schedules":
          return import("virtual:ren-i18n/en-XA/schedules");
        case "usage":
          return import("virtual:ren-i18n/en-XA/usage");
      }
    }
    return Promise.reject(new Error());
  }
  return NAMESPACE_LOADERS[locale][namespace]();
}

function defaultReadSearch(): string | null {
  return typeof location !== "undefined" ? location.search : null;
}

function defaultReadNativeLocale(): string | null {
  return nativeShell()?.locale ?? null;
}

function defaultReadNavigatorLanguages(): readonly string[] | null {
  if (typeof navigator === "undefined" || !Array.isArray(navigator.languages)) return null;
  return Array.from(navigator.languages, (entry) => String(entry));
}

function defaultReadNavigatorLanguage(): string | null {
  if (typeof navigator === "undefined" || typeof navigator.language !== "string") return null;
  return navigator.language;
}

function defaultDocument(): { readonly documentElement: { lang: string } } | null {
  return typeof document !== "undefined" ? document : null;
}

function isCatalogRecord(value: unknown): value is CompiledCatalog {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasCatalogProperty(value: unknown): value is { readonly catalog?: unknown } {
  return typeof value === "object" && value !== null && "catalog" in value;
}

function extractCatalog(mod: unknown): CompiledCatalog {
  const loaded = hasCatalogProperty(mod) ? mod.catalog : undefined;
  if (!isCatalogRecord(loaded)) {
    throw new Error();
  }
  return loaded;
}

function isDevOrQaMode(): boolean {
  return (
    import.meta.env.DEV || import.meta.env.MODE === "gallery" || import.meta.env.MODE === "test"
  );
}

function applyHtmlLang(
  doc: { readonly documentElement: { lang: string } } | null,
  locale: RuntimeLocale,
): void {
  if (!doc) return;
  doc.documentElement.lang = locale;
}

export function createI18nRuntime(options: I18nRuntimeOptions = {}): I18nRuntime {
  const loadCatalog = options.loadCatalog ?? defaultCatalogLoader;
  const loadNamespace = options.loadNamespace ?? defaultNamespaceLoader;
  const readSearch = options.readSearch ?? defaultReadSearch;
  const readNativeLocale = options.readNativeLocale ?? defaultReadNativeLocale;
  const readNavigatorLanguages = options.readNavigatorLanguages ?? defaultReadNavigatorLanguages;
  const readNavigatorLanguage = options.readNavigatorLanguage ?? defaultReadNavigatorLanguage;
  const enabledLocales = options.enabledLocales ?? ENABLED_LOCALES;
  const allowQueryOverride = options.allowQueryOverride ?? isDevOrQaMode();
  const allowPseudo = options.allowPseudo ?? isDevOrQaMode();
  const doc = options.document !== undefined ? options.document : defaultDocument();

  const readStorage = (): string | null =>
    options.storage !== undefined
      ? readStoredItem(LANGUAGE_STORAGE_KEY, options.storage)
      : readStoredItem(LANGUAGE_STORAGE_KEY);

  const writeStorage = (value: string | null): void => {
    if (options.storage !== undefined) {
      writeStoredItem(LANGUAGE_STORAGE_KEY, value, options.storage);
    } else {
      writeStoredItem(LANGUAGE_STORAGE_KEY, value);
    }
  };

  const initialCatalog = options.initialCatalog ?? english;
  const customFallbackCatalog = options.fallbackCatalog;
  const catalogCache = new Map<RuntimeLocale, CompiledCatalog>([["en", initialCatalog]]);
  const bootLoaded = new Set<RuntimeLocale>(["en"]);
  const loadedNamespaces = new Map<RuntimeLocale, Set<LazyI18nNamespace>>([["en", new Set()]]);
  const inFlightNamespaces = new Map<string, Promise<CompiledCatalog>>();
  const acquiredNamespaces = new Set<LazyI18nNamespace>();
  const pendingNamespaceCounts = new Map<LazyI18nNamespace, number>();
  let fallbackCatalog: CompiledCatalog = customFallbackCatalog ?? initialCatalog;

  const initialPref = parseLanguagePreference(readStorage(), enabledLocales) ?? "system";
  const initialTranslator = createTranslator({
    locale: "en",
    formatLocale: "en",
    catalog: initialCatalog,
    fallbackCatalog,
  });

  const [translator, setTranslator] = createSignal<Translator>(initialTranslator);
  const [preference, setPreference] = createSignal<LanguagePreference>(initialPref);
  const [pendingPreference, setPendingPreference] = createSignal<LanguagePreference | null>(null);
  const [status, setStatus] = createSignal<I18nLoadStatus>("ready");

  let loadSeq = 0;
  let committedLocale: RuntimeLocale = "en";
  let committedCatalog: CompiledCatalog = initialCatalog;
  let committedFallback: CompiledCatalog = fallbackCatalog;

  function getLoadedSet(locale: RuntimeLocale): Set<LazyI18nNamespace> {
    let set = loadedNamespaces.get(locale);
    if (!set) {
      set = new Set();
      loadedNamespaces.set(locale, set);
    }
    return set;
  }

  function getActiveNamespaces(): LazyI18nNamespace[] {
    const active = new Set<LazyI18nNamespace>(acquiredNamespaces);
    for (const namespace of pendingNamespaceCounts.keys()) active.add(namespace);
    return [...active];
  }

  function getMissingNamespaces(
    locale: RuntimeLocale,
    namespaces: Iterable<LazyI18nNamespace>,
  ): LazyI18nNamespace[] {
    const loaded = loadedNamespaces.get(locale);
    const missing: LazyI18nNamespace[] = [];
    for (const namespace of namespaces) {
      if (!loaded?.has(namespace)) missing.push(namespace);
    }
    return missing;
  }

  function commitTranslator(
    locale: RuntimeLocale,
    formatLocale: string,
    catalog: CompiledCatalog,
  ): void {
    committedLocale = locale;
    committedCatalog = catalog;
    committedFallback = fallbackCatalog;
    setTranslator(
      createTranslator({
        locale,
        formatLocale,
        catalog,
        fallbackCatalog,
      }),
    );
  }

  function refreshActiveTranslator(): void {
    const current = untrack(translator);
    const catalog = catalogCache.get(current.locale) ?? initialCatalog;
    if (
      current.locale === committedLocale &&
      catalog === committedCatalog &&
      fallbackCatalog === committedFallback
    ) {
      return;
    }
    commitTranslator(current.locale, current.formatLocale, catalog);
  }

  async function loadAndMergeNamespace(
    locale: RuntimeLocale,
    namespace: LazyI18nNamespace,
  ): Promise<void> {
    const loadedSet = getLoadedSet(locale);
    if (loadedSet.has(namespace)) return;
    const cacheKey = `${locale}\0${namespace}`;
    let pending = inFlightNamespaces.get(cacheKey);
    if (!pending) {
      pending = Promise.resolve(loadNamespace(locale, namespace))
        .then(extractCatalog)
        .finally(() => {
          inFlightNamespaces.delete(cacheKey);
        });
      inFlightNamespaces.set(cacheKey, pending);
    }
    const nsCatalog = await pending;
    if (!loadedSet.has(namespace)) {
      const existing = catalogCache.get(locale);
      const merged: CompiledCatalog = existing ? { ...existing, ...nsCatalog } : nsCatalog;
      catalogCache.set(locale, merged);
      if (locale === "en") {
        fallbackCatalog = customFallbackCatalog ? { ...fallbackCatalog, ...nsCatalog } : merged;
      }
      loadedSet.add(namespace);
    }
  }

  async function commitLocale(
    targetLocale: RuntimeLocale,
    targetFormatLocale: string,
    nextPreference?: LanguagePreference,
    persistPreference = false,
  ): Promise<I18nSwitchResult> {
    const seq = ++loadSeq;
    setPendingPreference(nextPreference ?? null);
    setStatus("loading");

    try {
      const initialActive = getActiveNamespaces();
      const needBoot = !bootLoaded.has(targetLocale);
      let loadedBoot: CompiledCatalog | undefined;
      const tasks: Promise<unknown>[] = [];
      if (needBoot) {
        tasks.push(
          Promise.resolve(loadCatalog(targetLocale))
            .then(extractCatalog)
            .then((boot) => {
              loadedBoot = boot;
            }),
        );
      }
      for (const ns of getMissingNamespaces(targetLocale, initialActive)) {
        tasks.push(loadAndMergeNamespace(targetLocale, ns));
      }
      if (targetLocale !== "en") {
        for (const ns of getMissingNamespaces("en", initialActive)) {
          tasks.push(loadAndMergeNamespace("en", ns));
        }
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
        if (seq !== loadSeq) {
          return { ok: false, stale: true };
        }
      }

      if (loadedBoot !== undefined) {
        const existing = catalogCache.get(targetLocale);
        const merged: CompiledCatalog = existing ? { ...loadedBoot, ...existing } : loadedBoot;
        catalogCache.set(targetLocale, merged);
        bootLoaded.add(targetLocale);
      }

      while (true) {
        const active = getActiveNamespaces();
        const missingTarget = getMissingNamespaces(targetLocale, active);
        const missingEn = targetLocale === "en" ? [] : getMissingNamespaces("en", active);
        if (missingTarget.length === 0 && missingEn.length === 0) break;
        await Promise.all([
          ...missingTarget.map((ns) => loadAndMergeNamespace(targetLocale, ns)),
          ...missingEn.map((ns) => loadAndMergeNamespace("en", ns)),
        ]);
        if (seq !== loadSeq) {
          return { ok: false, stale: true };
        }
      }

      const catalog = catalogCache.get(targetLocale) ?? initialCatalog;
      commitTranslator(targetLocale, targetFormatLocale, catalog);
      if (nextPreference !== undefined) {
        setPreference(nextPreference);
        if (persistPreference) {
          writeStorage(nextPreference === "system" ? null : nextPreference);
        }
      }
      setPendingPreference(null);
      applyHtmlLang(doc, targetLocale);
      setStatus("ready");
      return { ok: true, locale: targetLocale, formatLocale: targetFormatLocale };
    } catch {
      if (seq !== loadSeq) {
        return { ok: false, stale: true };
      }
      const currentLocale = untrack(translator).locale;
      const message = startupText(currentLocale, "startup.catalogLoadFailed");
      setPendingPreference(null);
      setStatus("error");
      applyHtmlLang(doc, currentLocale);
      return { ok: false, stale: false, error: message };
    }
  }

  async function ensureNamespaces(namespaces: readonly LazyI18nNamespace[]): Promise<void> {
    const unique = [...new Set(namespaces)];
    if (unique.length === 0) return;

    for (const ns of unique) {
      pendingNamespaceCounts.set(ns, (pendingNamespaceCounts.get(ns) ?? 0) + 1);
    }
    try {
      while (true) {
        const activeLocale = untrack(translator).locale;
        const missingActive = getMissingNamespaces(activeLocale, unique);
        const missingEn = activeLocale === "en" ? [] : getMissingNamespaces("en", unique);
        if (missingActive.length === 0 && missingEn.length === 0) break;
        await Promise.all([
          ...missingActive.map((ns) => loadAndMergeNamespace(activeLocale, ns)),
          ...missingEn.map((ns) => loadAndMergeNamespace("en", ns)),
        ]);
      }
      for (const ns of unique) acquiredNamespaces.add(ns);
      refreshActiveTranslator();
    } finally {
      for (const ns of unique) {
        const next = (pendingNamespaceCounts.get(ns) ?? 1) - 1;
        if (next <= 0) pendingNamespaceCounts.delete(ns);
        else pendingNamespaceCounts.set(ns, next);
      }
    }
  }

  function hasNamespaces(namespaces: readonly LazyI18nNamespace[]): boolean {
    const active = translator().locale;
    const activeLoaded = loadedNamespaces.get(active);
    const enLoaded = loadedNamespaces.get("en");
    for (const ns of namespaces) {
      if (!activeLoaded?.has(ns) || !enLoaded?.has(ns)) return false;
    }
    return true;
  }

  function resolveFromEnvironment(storedOverride?: string | null) {
    return resolveLocale({
      search: readSearch(),
      allowQueryOverride,
      allowPseudo,
      nativeLocale: readNativeLocale(),
      storedPreference: storedOverride !== undefined ? storedOverride : readStorage(),
      navigatorLanguages: readNavigatorLanguages(),
      navigatorLanguage: readNavigatorLanguage(),
      enabledLocales,
    });
  }

  function resolveInitialLocale(): ResolvedLocale {
    return resolveFromEnvironment();
  }

  async function init(): Promise<I18nSwitchResult> {
    const stored = readStorage();
    const pref = parseLanguagePreference(stored, enabledLocales) ?? "system";
    const resolved = resolveFromEnvironment(stored);
    return commitLocale(resolved.locale, resolved.formatLocale, pref);
  }

  function failImmediate(): I18nSwitchResult {
    loadSeq += 1;
    const currentLocale = untrack(translator).locale;
    const message = startupText(currentLocale, "startup.catalogLoadFailed");
    setPendingPreference(null);
    setStatus("error");
    applyHtmlLang(doc, currentLocale);
    return { ok: false, stale: false, error: message };
  }

  async function setLocale(
    locale: RuntimeLocale,
    formatLocale?: string,
  ): Promise<I18nSwitchResult> {
    if (!isRuntimeLocale(locale)) return failImmediate();
    const resolvedFormat = formatLocale ?? (locale === PSEUDO_LOCALE ? "en" : locale);
    return commitLocale(locale, resolvedFormat);
  }

  async function setLanguagePreference(nextPref: LanguagePreference): Promise<I18nSwitchResult> {
    if (nextPref === "system") {
      const resolved = resolveFromEnvironment("system");
      return commitLocale(resolved.locale, resolved.formatLocale, "system", true);
    }
    if (!enabledLocales.includes(nextPref)) return failImmediate();
    return commitLocale(nextPref, nextPref, nextPref, true);
  }

  function translate<K extends PlainMessageKey>(key: K, ...args: PlainTranslateArgs<K>): string {
    return translator().t(key, ...args);
  }

  return {
    i18n: translator,
    t: translate,
    preference,
    pendingPreference,
    status,
    resolveInitialLocale,
    init,
    setLocale,
    setLanguagePreference,
    ensureNamespaces,
    hasNamespaces,
  };
}

const defaultRuntime = createI18nRuntime();
registerPlatformTranslator((key, params) => defaultRuntime.i18n().formatKey(key, params));
registerActiveFormatLocaleReader(() => defaultRuntime.i18n().formatLocale);
registerActiveTranslatorReader(() => defaultRuntime.i18n());
registerErrorTranslatorReader(() => defaultRuntime.i18n());

export const i18n = defaultRuntime.i18n;
export const t = defaultRuntime.t;
export const localePreference = defaultRuntime.preference;
export const pendingLocalePreference = defaultRuntime.pendingPreference;
export const i18nStatus = defaultRuntime.status;
export const resolveInitialLocale = defaultRuntime.resolveInitialLocale;
export const initI18n = defaultRuntime.init;
export const setLocale = defaultRuntime.setLocale;
export const setLanguagePreference = defaultRuntime.setLanguagePreference;
export const ensureI18nNamespaces = defaultRuntime.ensureNamespaces;
export const hasI18nNamespaces = defaultRuntime.hasNamespaces;
