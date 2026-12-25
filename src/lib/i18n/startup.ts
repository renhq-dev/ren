import { STARTUP_CATALOGS } from "./generated/startup.ts";
import type { StartupMessageKey } from "./generated/types.ts";
import { PSEUDO_LOCALE, type RuntimeLocale } from "./locales.ts";

export type { StartupMessageKey };

export function startupText(locale: RuntimeLocale, key: StartupMessageKey): string {
  if (locale === PSEUDO_LOCALE) {
    return `[${STARTUP_CATALOGS.en[key]}]`;
  }
  return STARTUP_CATALOGS[locale][key];
}
