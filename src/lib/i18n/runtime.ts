import { createSignal, type Accessor } from "solid-js";
import { registerActiveFormatLocaleReader } from "../dateFormat";
import { registerErrorTranslatorReader } from "../errorText";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import { nativeShell } from "../platform/platform";
import { registerPlatformTranslator } from "../platform/platformText";
import { CATALOG_LOADERS } from "./generated/loaders.ts";
import type { PlainMessageKey } from "./generated/types.ts";
import {
  ENABLED_LOCALES,
  LANGUAGE_STORAGE_KEY,
  PSEUDO_LOCALE,
  isRuntimeLocale,
  parseLanguagePreference,
  resolveLocale,
  type LanguagePreference,
  type Locale,
  type LocaleResolutionSource,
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
import { startupText } from "./startup.ts";

export type I18nLoadStatus = "idle" | "loading" | "ready" | "error";

export interface CatalogModule {
  readonly catalog: CompiledCatalog;
}

export type CatalogLoader = (locale: RuntimeLocale) => Promise<CatalogModule>;

export type I18nSwitchResult =
  | { readonly ok: true; readonly locale: RuntimeLocale; readonly formatLocale: string }
  | { readonly ok: false; readonly stale: true }
  | { readonly ok: false; readonly stale: false; readonly error: string };

export interface I18nRuntimeOptions {
  readonly loadCatalog?: CatalogLoader;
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

export interface I18nRuntime {
  readonly i18n: Accessor<Translator>;
  readonly t: <K extends PlainMessageKey>(key: K, ...args: PlainTranslateArgs<K>) => string;
  readonly preference: Accessor<LanguagePreference>;
  readonly pendingPreference: Accessor<LanguagePreference | null>;
  readonly status: Accessor<I18nLoadStatus>;
  readonly error: Accessor<string | null>;
  readonly source: Accessor<LocaleResolutionSource>;
  readonly resolveInitialLocale: () => ResolvedLocale;
  readonly init: () => Promise<I18nSwitchResult>;
  readonly setLocale: (locale: RuntimeLocale, formatLocale?: string) => Promise<I18nSwitchResult>;
  readonly setLanguagePreference: (preference: LanguagePreference) => Promise<I18nSwitchResult>;
}

const EMPTY_CATALOG: CompiledCatalog = Object.freeze({});

export function defaultCatalogLoader(locale: RuntimeLocale): Promise<CatalogModule> {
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

  const catalogCache = new Map<RuntimeLocale, CompiledCatalog>();
  let fallbackCatalog: CompiledCatalog | undefined = options.fallbackCatalog;
  if (options.initialCatalog) {
    catalogCache.set("en", options.initialCatalog);
    fallbackCatalog ??= options.initialCatalog;
  }

  const initialPref = parseLanguagePreference(readStorage(), enabledLocales) ?? "system";
  const initialTranslator = createTranslator({
    locale: "en",
    formatLocale: "en",
    catalog: options.initialCatalog ?? EMPTY_CATALOG,
    ...(fallbackCatalog ? { fallbackCatalog } : {}),
  });

  const [translator, setTranslator] = createSignal<Translator>(initialTranslator);
  const [preference, setPreference] = createSignal<LanguagePreference>(initialPref);
  const [pendingPreference, setPendingPreference] = createSignal<LanguagePreference | null>(null);
  const [status, setStatus] = createSignal<I18nLoadStatus>(
    options.initialCatalog ? "ready" : "idle",
  );
  const [error, setError] = createSignal<string | null>(null);
  const [source, setSource] = createSignal<LocaleResolutionSource>("default");

  let loadSeq = 0;

  async function commitLocale(
    targetLocale: RuntimeLocale,
    targetFormatLocale: string,
    nextSource: LocaleResolutionSource,
    nextPreference?: LanguagePreference,
    persistPreference = false,
  ): Promise<I18nSwitchResult> {
    const seq = ++loadSeq;
    setPendingPreference(nextPreference ?? null);
    setStatus("loading");
    setError(null);

    try {
      let catalog = catalogCache.get(targetLocale);
      if (!catalog) {
        const mod: unknown = await loadCatalog(targetLocale);
        if (seq !== loadSeq) {
          return { ok: false, stale: true };
        }
        const loaded =
          typeof mod === "object" && mod !== null && "catalog" in mod
            ? (mod as { readonly catalog?: unknown }).catalog
            : undefined;
        if (!isCatalogRecord(loaded)) {
          throw new Error();
        }
        catalog = loaded;
        catalogCache.set(targetLocale, catalog);
        if (targetLocale === "en" && !fallbackCatalog) {
          fallbackCatalog = catalog;
        }
      } else if (seq !== loadSeq) {
        return { ok: false, stale: true };
      }

      const nextTranslator = createTranslator({
        locale: targetLocale,
        formatLocale: targetFormatLocale,
        catalog,
        ...(fallbackCatalog && targetLocale !== "en" ? { fallbackCatalog } : {}),
      });

      setTranslator(nextTranslator);
      setSource(nextSource);
      if (nextPreference !== undefined) {
        setPreference(nextPreference);
        if (persistPreference) {
          writeStorage(nextPreference === "system" ? null : nextPreference);
        }
      }
      setPendingPreference(null);
      applyHtmlLang(doc, targetLocale);
      setStatus("ready");
      setError(null);
      return { ok: true, locale: targetLocale, formatLocale: targetFormatLocale };
    } catch {
      if (seq !== loadSeq) {
        return { ok: false, stale: true };
      }
      const currentLocale = translator().locale;
      const message = startupText(currentLocale, "startup.catalogLoadFailed");
      setPendingPreference(null);
      setStatus("error");
      setError(message);
      applyHtmlLang(doc, currentLocale);
      return { ok: false, stale: false, error: message };
    }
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
    return commitLocale(resolved.locale, resolved.formatLocale, resolved.source, pref, false);
  }

  function failImmediate(): I18nSwitchResult {
    loadSeq += 1;
    const currentLocale = translator().locale;
    const message = startupText(currentLocale, "startup.catalogLoadFailed");
    setPendingPreference(null);
    setStatus("error");
    setError(message);
    applyHtmlLang(doc, currentLocale);
    return { ok: false, stale: false, error: message };
  }

  async function setLocale(
    locale: RuntimeLocale,
    formatLocale?: string,
  ): Promise<I18nSwitchResult> {
    if (!isRuntimeLocale(locale)) return failImmediate();
    const resolvedFormat = formatLocale ?? (locale === PSEUDO_LOCALE ? "en" : locale);
    return commitLocale(locale, resolvedFormat, "query");
  }

  async function setLanguagePreference(nextPref: LanguagePreference): Promise<I18nSwitchResult> {
    if (nextPref === "system") {
      const resolved = resolveFromEnvironment("system");
      return commitLocale(resolved.locale, resolved.formatLocale, resolved.source, "system", true);
    }
    if (!enabledLocales.includes(nextPref)) return failImmediate();
    return commitLocale(nextPref, nextPref, "storage", nextPref, true);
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
    error,
    source,
    resolveInitialLocale,
    init,
    setLocale,
    setLanguagePreference,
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
export const i18nError = defaultRuntime.error;
export const resolveInitialLocale = defaultRuntime.resolveInitialLocale;
export const initI18n = defaultRuntime.init;
export const setLocale = defaultRuntime.setLocale;
export const setLanguagePreference = defaultRuntime.setLanguagePreference;
