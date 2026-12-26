import { canonicalizeBcp47, PSEUDO_LOCALE, type RuntimeLocale } from "./locales.ts";

const DEFAULT_CACHE_LIMIT = 64;
const FALLBACK_LOCALE = "en";

interface BoundedCache<V> {
  readonly get: (key: string) => V | undefined;
  readonly set: (key: string, value: V) => void;
  readonly clear: () => void;
  readonly size: () => number;
}

function createBoundedCache<V>(limit = DEFAULT_CACHE_LIMIT): BoundedCache<V> {
  const entries = new Map<string, V>();
  return {
    get(key) {
      const value = entries.get(key);
      if (value === undefined) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      if (entries.has(key)) {
        entries.delete(key);
      } else if (entries.size >= limit) {
        const oldest = entries.keys().next();
        if (!oldest.done) entries.delete(oldest.value);
      }
      entries.set(key, value);
    },
    clear() {
      entries.clear();
    },
    size() {
      return entries.size;
    },
  };
}

function normalizeFormatLocale(locale: unknown): string {
  if (typeof locale !== "string") return FALLBACK_LOCALE;
  const trimmed = locale.trim();
  if (!trimmed) return FALLBACK_LOCALE;
  const lower = trimmed.toLowerCase();
  if (lower === "en-xa" || lower === "en_xa") return FALLBACK_LOCALE;
  return canonicalizeBcp47(trimmed) ?? FALLBACK_LOCALE;
}

function serializeOptions(options: unknown): string | null {
  if (options === undefined || options === null) return "";
  if (typeof options !== "object" || Array.isArray(options)) return null;
  try {
    const entries = Object.entries(options)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (entries.length === 0) return "";
    return JSON.stringify(entries);
  } catch {
    return null;
  }
}

function cacheKey(locale: string, serialized: string): string {
  return `${locale}\0${serialized}`;
}

const dateTimeCache = createBoundedCache<Intl.DateTimeFormat>();
const numberCache = createBoundedCache<Intl.NumberFormat>();
const pluralRulesCache = createBoundedCache<Intl.PluralRules>();
const listCache = createBoundedCache<Intl.ListFormat>();
const relativeTimeCache = createBoundedCache<Intl.RelativeTimeFormat>();
const collatorCache = createBoundedCache<Intl.Collator>();

function getOrCreateFormatter<V, O extends object>(
  cache: BoundedCache<V>,
  locale: string,
  options: O | undefined,
  create: (resolvedLocale: string, resolvedOptions?: O) => V,
): V {
  const safeLocale = normalizeFormatLocale(locale);
  const serialized = serializeOptions(options);
  if (serialized !== null) {
    const key = cacheKey(safeLocale, serialized);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    try {
      const created = create(safeLocale, serialized ? options : undefined);
      cache.set(key, created);
      return created;
    } catch {
      void 0;
    }
  }

  const fallbackKey = cacheKey(safeLocale, "");
  const cachedFallback = cache.get(fallbackKey);
  if (cachedFallback !== undefined) return cachedFallback;
  try {
    const created = create(safeLocale, undefined);
    cache.set(fallbackKey, created);
    return created;
  } catch {
    const defaultKey = cacheKey(FALLBACK_LOCALE, "");
    const cachedDefault = cache.get(defaultKey);
    if (cachedDefault !== undefined) return cachedDefault;
    const created = create(FALLBACK_LOCALE, undefined);
    cache.set(defaultKey, created);
    return created;
  }
}

export function getDateTimeFormat(
  locale: string,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return getOrCreateFormatter(
    dateTimeCache,
    locale,
    options,
    (resolvedLocale, resolvedOptions) => new Intl.DateTimeFormat(resolvedLocale, resolvedOptions),
  );
}

export function getNumberFormat(
  locale: string,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  return getOrCreateFormatter(
    numberCache,
    locale,
    options,
    (resolvedLocale, resolvedOptions) => new Intl.NumberFormat(resolvedLocale, resolvedOptions),
  );
}

export function getPluralRules(
  locale: string,
  options?: Intl.PluralRulesOptions,
): Intl.PluralRules {
  return getOrCreateFormatter(
    pluralRulesCache,
    locale,
    options,
    (resolvedLocale, resolvedOptions) => new Intl.PluralRules(resolvedLocale, resolvedOptions),
  );
}

export function getListFormat(locale: string, options?: Intl.ListFormatOptions): Intl.ListFormat {
  return getOrCreateFormatter(
    listCache,
    locale,
    options,
    (resolvedLocale, resolvedOptions) => new Intl.ListFormat(resolvedLocale, resolvedOptions),
  );
}

export function getRelativeTimeFormat(
  locale: string,
  options?: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
  return getOrCreateFormatter(
    relativeTimeCache,
    locale,
    options,
    (resolvedLocale, resolvedOptions) =>
      new Intl.RelativeTimeFormat(resolvedLocale, resolvedOptions),
  );
}

export function getCollator(locale: string, options?: Intl.CollatorOptions): Intl.Collator {
  return getOrCreateFormatter(
    collatorCache,
    locale,
    options,
    (resolvedLocale, resolvedOptions) => new Intl.Collator(resolvedLocale, resolvedOptions),
  );
}

export function clearFormatterCaches(): void {
  dateTimeCache.clear();
  numberCache.clear();
  pluralRulesCache.clear();
  listCache.clear();
  relativeTimeCache.clear();
  collatorCache.clear();
}

export function getFormatterCacheSizes(): Readonly<{
  dateTime: number;
  number: number;
  pluralRules: number;
  list: number;
  relativeTime: number;
  collator: number;
}> {
  return {
    dateTime: dateTimeCache.size(),
    number: numberCache.size(),
    pluralRules: pluralRulesCache.size(),
    list: listCache.size(),
    relativeTime: relativeTimeCache.size(),
    collator: collatorCache.size(),
  };
}

export interface LocaleFormatters {
  readonly messageLocale: RuntimeLocale;
  readonly formatLocale: string;
  readonly date: (value: Date | number, options?: Intl.DateTimeFormatOptions) => string;
  readonly number: (value: number, options?: Intl.NumberFormatOptions) => string;
  readonly plural: (value: number, options?: Intl.PluralRulesOptions) => Intl.LDMLPluralRule;
  readonly list: (values: readonly string[], options?: Intl.ListFormatOptions) => string;
  readonly relativeTime: (
    value: number,
    unit: Intl.RelativeTimeFormatUnit,
    options?: Intl.RelativeTimeFormatOptions,
  ) => string;
  readonly compare: (a: string, b: string, options?: Intl.CollatorOptions) => number;
}

export function createFormatters(
  messageLocale: RuntimeLocale,
  formatLocale?: string,
): LocaleFormatters {
  const effectiveMessageLocale = messageLocale === PSEUDO_LOCALE ? "en" : messageLocale;
  const resolvedFormatLocale = formatLocale ?? effectiveMessageLocale;

  return Object.freeze({
    messageLocale,
    formatLocale: resolvedFormatLocale,
    date(value: Date | number, options?: Intl.DateTimeFormatOptions): string {
      return getDateTimeFormat(resolvedFormatLocale, options).format(value);
    },
    number(value: number, options?: Intl.NumberFormatOptions): string {
      return getNumberFormat(resolvedFormatLocale, options).format(value);
    },
    plural(value: number, options?: Intl.PluralRulesOptions): Intl.LDMLPluralRule {
      return getPluralRules(effectiveMessageLocale, options).select(value);
    },
    list(values: readonly string[], options?: Intl.ListFormatOptions): string {
      return getListFormat(effectiveMessageLocale, options).format(values);
    },
    relativeTime(
      value: number,
      unit: Intl.RelativeTimeFormatUnit,
      options?: Intl.RelativeTimeFormatOptions,
    ): string {
      return getRelativeTimeFormat(effectiveMessageLocale, options).format(value, unit);
    },
    compare(a: string, b: string, options?: Intl.CollatorOptions): number {
      return getCollator(resolvedFormatLocale, options).compare(a, b);
    },
  });
}
