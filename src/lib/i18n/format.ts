import { PSEUDO_LOCALE, type RuntimeLocale } from "./locales.ts";

const DEFAULT_CACHE_LIMIT = 64;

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

function serializeOptions(options: object | undefined): string {
  if (!options) return "";
  const entries = Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

function cacheKey(locale: string, options: object | undefined): string {
  return `${locale}\0${serializeOptions(options)}`;
}

const dateTimeCache = createBoundedCache<Intl.DateTimeFormat>();
const numberCache = createBoundedCache<Intl.NumberFormat>();
const pluralRulesCache = createBoundedCache<Intl.PluralRules>();
const listCache = createBoundedCache<Intl.ListFormat>();
const relativeTimeCache = createBoundedCache<Intl.RelativeTimeFormat>();
const collatorCache = createBoundedCache<Intl.Collator>();

function getOrCreate<V>(cache: BoundedCache<V>, key: string, create: () => V): V {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const created = create();
  cache.set(key, created);
  return created;
}

export function getDateTimeFormat(
  locale: string,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return getOrCreate(
    dateTimeCache,
    cacheKey(locale, options),
    () => new Intl.DateTimeFormat(locale, options),
  );
}

export function getNumberFormat(
  locale: string,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  return getOrCreate(
    numberCache,
    cacheKey(locale, options),
    () => new Intl.NumberFormat(locale, options),
  );
}

export function getPluralRules(
  locale: string,
  options?: Intl.PluralRulesOptions,
): Intl.PluralRules {
  return getOrCreate(
    pluralRulesCache,
    cacheKey(locale, options),
    () => new Intl.PluralRules(locale, options),
  );
}

export function getListFormat(locale: string, options?: Intl.ListFormatOptions): Intl.ListFormat {
  return getOrCreate(
    listCache,
    cacheKey(locale, options),
    () => new Intl.ListFormat(locale, options),
  );
}

export function getRelativeTimeFormat(
  locale: string,
  options?: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
  return getOrCreate(
    relativeTimeCache,
    cacheKey(locale, options),
    () => new Intl.RelativeTimeFormat(locale, options),
  );
}

export function getCollator(locale: string, options?: Intl.CollatorOptions): Intl.Collator {
  return getOrCreate(
    collatorCache,
    cacheKey(locale, options),
    () => new Intl.Collator(locale, options),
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
