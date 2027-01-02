import type { Locale } from "../locales.ts";
import type { CompiledCatalog } from "../messages.ts";
import type { LazyI18nNamespace } from "../namespaces.ts";

export type LazyCatalogLoader = () => Promise<{ readonly catalog: CompiledCatalog }>;

export const CATALOG_LOADERS: Readonly<Record<Exclude<Locale, "en">, LazyCatalogLoader>> = {
  ja: () => import("virtual:ren-i18n/ja"),
  es: () => import("virtual:ren-i18n/es"),
  "zh-Hans": () => import("virtual:ren-i18n/zh-Hans"),
  "zh-Hant": () => import("virtual:ren-i18n/zh-Hant"),
  ko: () => import("virtual:ren-i18n/ko"),
  de: () => import("virtual:ren-i18n/de"),
  fr: () => import("virtual:ren-i18n/fr"),
  "pt-BR": () => import("virtual:ren-i18n/pt-BR"),
};

export const NAMESPACE_LOADERS: Readonly<
  Record<Locale, Readonly<Record<LazyI18nNamespace, LazyCatalogLoader>>>
> = {
  en: {
    settings: () => import("virtual:ren-i18n/en/settings"),
    switcher: () => import("virtual:ren-i18n/en/switcher"),
    terminals: () => import("virtual:ren-i18n/en/terminals"),
    git: () => import("virtual:ren-i18n/en/git"),
    whatsNew: () => import("virtual:ren-i18n/en/whatsNew"),
    schedules: () => import("virtual:ren-i18n/en/schedules"),
    usage: () => import("virtual:ren-i18n/en/usage"),
  },
  ja: {
    settings: () => import("virtual:ren-i18n/ja/settings"),
    switcher: () => import("virtual:ren-i18n/ja/switcher"),
    terminals: () => import("virtual:ren-i18n/ja/terminals"),
    git: () => import("virtual:ren-i18n/ja/git"),
    whatsNew: () => import("virtual:ren-i18n/ja/whatsNew"),
    schedules: () => import("virtual:ren-i18n/ja/schedules"),
    usage: () => import("virtual:ren-i18n/ja/usage"),
  },
  es: {
    settings: () => import("virtual:ren-i18n/es/settings"),
    switcher: () => import("virtual:ren-i18n/es/switcher"),
    terminals: () => import("virtual:ren-i18n/es/terminals"),
    git: () => import("virtual:ren-i18n/es/git"),
    whatsNew: () => import("virtual:ren-i18n/es/whatsNew"),
    schedules: () => import("virtual:ren-i18n/es/schedules"),
    usage: () => import("virtual:ren-i18n/es/usage"),
  },
  "zh-Hans": {
    settings: () => import("virtual:ren-i18n/zh-Hans/settings"),
    switcher: () => import("virtual:ren-i18n/zh-Hans/switcher"),
    terminals: () => import("virtual:ren-i18n/zh-Hans/terminals"),
    git: () => import("virtual:ren-i18n/zh-Hans/git"),
    whatsNew: () => import("virtual:ren-i18n/zh-Hans/whatsNew"),
    schedules: () => import("virtual:ren-i18n/zh-Hans/schedules"),
    usage: () => import("virtual:ren-i18n/zh-Hans/usage"),
  },
  "zh-Hant": {
    settings: () => import("virtual:ren-i18n/zh-Hant/settings"),
    switcher: () => import("virtual:ren-i18n/zh-Hant/switcher"),
    terminals: () => import("virtual:ren-i18n/zh-Hant/terminals"),
    git: () => import("virtual:ren-i18n/zh-Hant/git"),
    whatsNew: () => import("virtual:ren-i18n/zh-Hant/whatsNew"),
    schedules: () => import("virtual:ren-i18n/zh-Hant/schedules"),
    usage: () => import("virtual:ren-i18n/zh-Hant/usage"),
  },
  ko: {
    settings: () => import("virtual:ren-i18n/ko/settings"),
    switcher: () => import("virtual:ren-i18n/ko/switcher"),
    terminals: () => import("virtual:ren-i18n/ko/terminals"),
    git: () => import("virtual:ren-i18n/ko/git"),
    whatsNew: () => import("virtual:ren-i18n/ko/whatsNew"),
    schedules: () => import("virtual:ren-i18n/ko/schedules"),
    usage: () => import("virtual:ren-i18n/ko/usage"),
  },
  de: {
    settings: () => import("virtual:ren-i18n/de/settings"),
    switcher: () => import("virtual:ren-i18n/de/switcher"),
    terminals: () => import("virtual:ren-i18n/de/terminals"),
    git: () => import("virtual:ren-i18n/de/git"),
    whatsNew: () => import("virtual:ren-i18n/de/whatsNew"),
    schedules: () => import("virtual:ren-i18n/de/schedules"),
    usage: () => import("virtual:ren-i18n/de/usage"),
  },
  fr: {
    settings: () => import("virtual:ren-i18n/fr/settings"),
    switcher: () => import("virtual:ren-i18n/fr/switcher"),
    terminals: () => import("virtual:ren-i18n/fr/terminals"),
    git: () => import("virtual:ren-i18n/fr/git"),
    whatsNew: () => import("virtual:ren-i18n/fr/whatsNew"),
    schedules: () => import("virtual:ren-i18n/fr/schedules"),
    usage: () => import("virtual:ren-i18n/fr/usage"),
  },
  "pt-BR": {
    settings: () => import("virtual:ren-i18n/pt-BR/settings"),
    switcher: () => import("virtual:ren-i18n/pt-BR/switcher"),
    terminals: () => import("virtual:ren-i18n/pt-BR/terminals"),
    git: () => import("virtual:ren-i18n/pt-BR/git"),
    whatsNew: () => import("virtual:ren-i18n/pt-BR/whatsNew"),
    schedules: () => import("virtual:ren-i18n/pt-BR/schedules"),
    usage: () => import("virtual:ren-i18n/pt-BR/usage"),
  },
};
