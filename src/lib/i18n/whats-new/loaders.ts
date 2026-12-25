import type { LocalizedReleaseNotes } from "../../platform/changelog.ts";
import type { Locale } from "../locales.ts";

export interface LazyWhatsNewModule {
  readonly notes: LocalizedReleaseNotes | null;
}

export type LazyWhatsNewLoader = () => Promise<LazyWhatsNewModule>;

export const WHATS_NEW_LOADERS: Readonly<Record<Locale, LazyWhatsNewLoader>> = {
  en: () => import("virtual:ren-whats-new/en"),
  ja: () => import("virtual:ren-whats-new/ja"),
  es: () => import("virtual:ren-whats-new/es"),
  "zh-Hans": () => import("virtual:ren-whats-new/zh-Hans"),
  "zh-Hant": () => import("virtual:ren-whats-new/zh-Hant"),
  ko: () => import("virtual:ren-whats-new/ko"),
  de: () => import("virtual:ren-whats-new/de"),
  fr: () => import("virtual:ren-whats-new/fr"),
  "pt-BR": () => import("virtual:ren-whats-new/pt-BR"),
};

export const PSEUDO_WHATS_NEW_LOADER: LazyWhatsNewLoader = () =>
  import("virtual:ren-whats-new/en-XA");
