import type { Locale } from "../locales.ts";
import type { CompiledCatalog } from "../messages.ts";

export type LazyCatalogLoader = () => Promise<{ readonly catalog: CompiledCatalog }>;

export const CATALOG_LOADERS: Readonly<Record<Locale, LazyCatalogLoader>> = {
  en: () => import("virtual:ren-i18n/en"),
  ja: () => import("virtual:ren-i18n/ja"),
  es: () => import("virtual:ren-i18n/es"),
  "zh-Hans": () => import("virtual:ren-i18n/zh-Hans"),
  "zh-Hant": () => import("virtual:ren-i18n/zh-Hant"),
  ko: () => import("virtual:ren-i18n/ko"),
  de: () => import("virtual:ren-i18n/de"),
  fr: () => import("virtual:ren-i18n/fr"),
  "pt-BR": () => import("virtual:ren-i18n/pt-BR"),
};
