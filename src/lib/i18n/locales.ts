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

export type LocaleResolutionSource = "query" | "native" | "storage" | "navigator" | "default";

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
const SCRIPT_RE = /^[a-zA-Z]{4}$/;
const REGION_RE = /^(?:[a-zA-Z]{2}|\d{3})$/;
const TRADITIONAL_ZH_REGIONS = new Set(["TW", "HK", "MO"]);
const MAX_TAG_LENGTH = 64;

interface ParsedTag {
  readonly language: string;
  readonly script: string | null;
  readonly region: string | null;
  readonly canonical: string;
}

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === "string" && SUPPORTED_SET.has(value);
}

export function isRuntimeLocale(value: unknown): value is RuntimeLocale {
  return value === PSEUDO_LOCALE || isSupportedLocale(value);
}

function parseBcp47Tag(raw: string): ParsedTag | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_TAG_LENGTH) return null;
  const normalized = trimmed.replace(/_/g, "-");
  if (!BCP47_TAG_RE.test(normalized)) return null;

  const parts = normalized.split("-");
  const first = parts[0];
  if (!first) return null;
  const language = first.toLowerCase();

  let script: string | null = null;
  let region: string | null = null;
  let index = 1;

  while (index < parts.length) {
    const subtag = parts[index];
    if (!subtag || subtag.length === 1) break;
    if (!script && SCRIPT_RE.test(subtag)) {
      script = subtag.slice(0, 1).toUpperCase() + subtag.slice(1).toLowerCase();
      index++;
      continue;
    }
    if (!region && REGION_RE.test(subtag)) {
      region = subtag.toUpperCase();
      index++;
      continue;
    }
    index++;
  }

  let canonical: string;
  try {
    const [resolved] = Intl.getCanonicalLocales(normalized);
    if (!resolved) return null;
    canonical = resolved;
  } catch {
    return null;
  }

  return { language, script, region, canonical };
}

export function canonicalizeBcp47(tag: string): string | null {
  return parseBcp47Tag(tag)?.canonical ?? null;
}

function mapTagToSupportedLocale(parsed: ParsedTag): Locale | null {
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

export function matchSupportedLocale(
  tag: string | null | undefined,
  options?: {
    readonly allowed?: readonly Locale[];
    readonly allowPseudo?: boolean;
  },
): RuntimeLocale | null {
  if (typeof tag !== "string") return null;
  const trimmed = tag.trim();
  if (!trimmed || trimmed.length > MAX_TAG_LENGTH) return null;
  const normalized = trimmed.replace(/_/g, "-");
  if (normalized.toLowerCase() === "en-xa") {
    return options?.allowPseudo === true ? PSEUDO_LOCALE : null;
  }
  const parsed = parseBcp47Tag(normalized);
  if (!parsed) return null;
  const matched = mapTagToSupportedLocale(parsed);
  if (!matched) return null;
  const allowed = options?.allowed ?? SUPPORTED_LOCALES;
  return allowed.includes(matched) ? matched : null;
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

function resolveFormatLocaleForTag(locale: RuntimeLocale, rawTag: string | null): string {
  if (locale === PSEUDO_LOCALE) return "en";
  if (!rawTag) return locale;
  const parsed = parseBcp47Tag(rawTag);
  if (!parsed) return locale;
  if (mapTagToSupportedLocale(parsed) !== locale) return locale;
  return parsed.canonical;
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

  if (typeof input.nativeLocale === "string" && input.nativeLocale.trim() !== "system") {
    const matched = matchSupportedLocale(input.nativeLocale, {
      allowed: enabledLocales,
      allowPseudo: false,
    });
    if (matched) {
      return {
        locale: matched,
        formatLocale: resolveFormatLocaleForTag(matched, input.nativeLocale),
        source: "native",
      };
    }
  }

  const stored = parseLanguagePreference(input.storedPreference, enabledLocales);
  if (stored && stored !== "system") {
    return {
      locale: stored,
      formatLocale: stored,
      source: "storage",
    };
  }

  const candidates: string[] = [];
  if (Array.isArray(input.navigatorLanguages)) {
    for (const lang of input.navigatorLanguages) {
      if (typeof lang === "string" && lang.trim()) candidates.push(lang);
    }
  }
  if (typeof input.navigatorLanguage === "string" && input.navigatorLanguage.trim()) {
    candidates.push(input.navigatorLanguage);
  }

  for (const candidate of candidates) {
    const matched = matchSupportedLocale(candidate, {
      allowed: enabledLocales,
      allowPseudo: false,
    });
    if (matched) {
      return {
        locale: matched,
        formatLocale: resolveFormatLocaleForTag(matched, candidate),
        source: "navigator",
      };
    }
  }

  return {
    locale: "en",
    formatLocale: "en",
    source: "default",
  };
}
