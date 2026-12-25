const MAX_FORMATS = 64;
const DEFAULT_FORMAT_LOCALE = "en";
const formats = new Map<string, Intl.DateTimeFormat>();
let readActiveFormatLocale: (() => string) | null = null;

export const GREGORIAN_LATIN_LOCALE = "en-US-u-ca-gregory-nu-latn";

export function registerActiveFormatLocaleReader(reader: () => string): void {
  readActiveFormatLocale = reader;
}

function getActiveFormatLocale(): string {
  return readActiveFormatLocale?.() ?? DEFAULT_FORMAT_LOCALE;
}

function cacheKey(locale: string | readonly string[], options: Intl.DateTimeFormatOptions): string {
  const entries = Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([locale, entries]);
}

function getCachedDateTimeFormat(
  locale: string | readonly string[],
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = cacheKey(locale, options);
  const cached = formats.get(key);
  if (cached) {
    formats.delete(key);
    formats.set(key, cached);
    return cached;
  }
  if (formats.size >= MAX_FORMATS) {
    const oldest = formats.keys().next();
    if (!oldest.done) formats.delete(oldest.value);
  }
  const format = new Intl.DateTimeFormat(
    typeof locale === "string" ? locale : [...locale],
    options,
  );
  formats.set(key, format);
  return format;
}

function resolveLocaleInput(
  locale: string | readonly string[] | undefined,
): string | readonly string[] {
  if (typeof locale === "string") {
    return locale.length > 0 ? locale : getActiveFormatLocale();
  }
  if (locale !== undefined) {
    const valid: string[] = [];
    for (const entry of locale) {
      if (entry.length > 0) valid.push(entry);
    }
    if (valid.length > 0) return valid;
  }
  return getActiveFormatLocale();
}

export function dateFormat(
  locale: string | readonly string[] | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return getCachedDateTimeFormat(resolveLocaleInput(locale), options);
}

export function localDateFormat(
  options: Intl.DateTimeFormatOptions,
  locale?: string | { readonly formatLocale: string },
): Intl.DateTimeFormat {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  const resolvedLocale =
    typeof locale === "string"
      ? locale.length > 0
        ? locale
        : getActiveFormatLocale()
      : locale !== undefined
        ? locale.formatLocale
        : getActiveFormatLocale();
  return getCachedDateTimeFormat(resolvedLocale, { timeZone, ...options });
}
