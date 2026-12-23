const formats = new Map<string, Intl.DateTimeFormat>();
const MAX_FORMATS = 64;

export function dateFormat(
  locale: string | string[] | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  const cached = formats.get(key);
  if (cached) return cached;
  if (formats.size >= MAX_FORMATS) formats.clear();
  const format = new Intl.DateTimeFormat(locale, options);
  formats.set(key, format);
  return format;
}

export function localDateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const { locale, timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return dateFormat(locale, { timeZone, ...options });
}
