export const SUPPORTED_LOCALES = [
  "en",
  "ja",
  "es",
  "zh-Hans",
  "zh-Hant",
  "ko",
  "de",
  "fr",
  "pt-BR",
] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const PSEUDO_LOCALE = "en-XA" as const;

export type RuntimeLocale = Locale | typeof PSEUDO_LOCALE;

export const ENABLED_LOCALES: readonly Locale[] = [...SUPPORTED_LOCALES];

export const LANGUAGE_STORAGE_KEY = "ren:language:v1";

export const SYSTEM_LANGUAGE_PREFERENCE = "system" as const;

export type LanguagePreference = typeof SYSTEM_LANGUAGE_PREFERENCE | Locale;

export const LOCALE_AUTONYMS: Readonly<Record<Locale, string>> = Object.freeze({
  en: "English",
  ja: "日本語",
  es: "Español",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  ko: "한국어",
  de: "Deutsch",
  fr: "Français",
  "pt-BR": "Português (Brasil)",
});

export const PSEUDO_LOCALE_AUTONYM = "Pseudo (en-XA)";

type LocaleResolutionSource = "query" | "native" | "storage" | "navigator" | "default";

export interface ResolveLocaleInput {
  readonly search?: string | null;
  readonly allowQueryOverride?: boolean;
  readonly allowPseudo?: boolean;
  readonly nativeLocale?: string | null;
  readonly storedPreference?: string | null;
  readonly navigatorLanguages?: readonly string[] | null;
  readonly navigatorLanguage?: string | null;
  readonly enabledLocales?: readonly Locale[];
}

export interface ResolvedLocale {
  readonly locale: RuntimeLocale;
  readonly formatLocale: string;
  readonly source: LocaleResolutionSource;
}

const SUPPORTED_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);
const BCP47_TAG_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{1,8})*$/;
const TRADITIONAL_ZH_REGIONS = new Set(["TW", "HK", "MO"]);
const ZH_REGION_ALIASES = new Map([
  ["158", "TW"],
  ["344", "HK"],
  ["446", "MO"],
]);
const MAX_TAG_LENGTH = 64;

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === "string" && SUPPORTED_SET.has(value);
}

export function isRuntimeLocale(value: unknown): value is RuntimeLocale {
  return value === PSEUDO_LOCALE || isSupportedLocale(value);
}

function parseBcp47Tag(raw: unknown): Intl.Locale | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_TAG_LENGTH) return null;
  const normalized = trimmed.replace(/_/g, "-");
  if (!BCP47_TAG_RE.test(normalized)) return null;

  try {
    const parsed = new Intl.Locale(normalized);
    if (parsed.language !== "zh" && parsed.language !== "cmn") return parsed;
    const region = parsed.region && ZH_REGION_ALIASES.get(parsed.region);
    if (region) return new Intl.Locale(parsed, { language: "zh", region });
    return parsed.language === "cmn" ? new Intl.Locale(parsed, { language: "zh" }) : parsed;
  } catch {
    return null;
  }
}

export function canonicalizeBcp47(tag: string): string | null {
  return parseBcp47Tag(tag)?.toString() ?? null;
}

function mapTagToSupportedLocale(parsed: Intl.Locale): Locale | null {
  switch (parsed.language) {
    case "en":
      return "en";
    case "ja":
      return "ja";
    case "es":
      return "es";
    case "ko":
      return "ko";
    case "de":
      return "de";
    case "fr":
      return "fr";
    case "pt":
      return "pt-BR";
    case "zh": {
      if (parsed.script === "Hans") return "zh-Hans";
      if (parsed.script === "Hant") return "zh-Hant";
      if (parsed.region && TRADITIONAL_ZH_REGIONS.has(parsed.region)) return "zh-Hant";
      return "zh-Hans";
    }
    default:
      return null;
  }
}

function matchLocaleTag(
  tag: unknown,
  allowed: readonly Locale[],
  allowPseudo = false,
): Pick<ResolvedLocale, "locale" | "formatLocale"> | null {
  const parsed = parseBcp47Tag(tag);
  if (!parsed) return null;
  const formatLocale = parsed.toString();
  if (formatLocale === PSEUDO_LOCALE) {
    return allowPseudo ? { locale: PSEUDO_LOCALE, formatLocale: "en" } : null;
  }
  const locale = mapTagToSupportedLocale(parsed);
  return locale && allowed.includes(locale) ? { locale, formatLocale } : null;
}

export function matchSupportedLocale(
  tag: string | null | undefined,
  options?: {
    readonly allowed?: readonly Locale[];
    readonly allowPseudo?: boolean;
  },
): RuntimeLocale | null {
  const allowed = options?.allowed ?? SUPPORTED_LOCALES;
  return matchLocaleTag(tag, allowed, options?.allowPseudo)?.locale ?? null;
}

export function parseLanguagePreference(
  value: string | null | undefined,
  allowed: readonly Locale[] = SUPPORTED_LOCALES,
): LanguagePreference | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === SYSTEM_LANGUAGE_PREFERENCE) return SYSTEM_LANGUAGE_PREFERENCE;
  const matched = matchSupportedLocale(trimmed, { allowed, allowPseudo: false });
  return matched && matched !== PSEUDO_LOCALE ? matched : null;
}

function readQueryLang(search: string | null | undefined): string | null {
  if (typeof search !== "string" || !search) return null;
  const params = new URLSearchParams(search);
  return params.get("lang");
}

export function resolveLocale(input: ResolveLocaleInput): ResolvedLocale {
  const enabledLocales = input.enabledLocales ?? ENABLED_LOCALES;
  const allowQueryOverride = input.allowQueryOverride === true;
  const allowPseudo = input.allowPseudo === true;

  if (allowQueryOverride) {
    const queryLang = readQueryLang(input.search);
    if (queryLang) {
      const matched = matchSupportedLocale(queryLang, {
        allowed: SUPPORTED_LOCALES,
        allowPseudo,
      });
      if (matched) {
        return {
          locale: matched,
          formatLocale: matched === PSEUDO_LOCALE ? "en" : matched,
          source: "query",
        };
      }
    }
  }

  const native = matchLocaleTag(input.nativeLocale, enabledLocales);
  if (native) return { ...native, source: "native" };

  const stored = parseLanguagePreference(input.storedPreference, enabledLocales);
  if (stored && stored !== "system") {
    return {
      locale: stored,
      formatLocale: stored,
      source: "storage",
    };
  }

  if (Array.isArray(input.navigatorLanguages)) {
    for (const candidate of input.navigatorLanguages) {
      const resolved = matchLocaleTag(candidate, enabledLocales);
      if (resolved) return { ...resolved, source: "navigator" };
    }
  }
  const primary = matchLocaleTag(input.navigatorLanguage, enabledLocales);
  if (primary) return { ...primary, source: "navigator" };

  return {
    locale: "en",
    formatLocale: "en",
    source: "default",
  };
}
