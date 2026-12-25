import type { Locale } from "../locales.ts";
import type { CompiledCatalog } from "../messages.ts";

export type LazyCatalogLoader = () => Promise<{ readonly catalog: CompiledCatalog }>;

export const CATALOG_LOADERS: Readonly<Record<Locale, LazyCatalogLoader>> = {
  en: () => import("./catalogs/en.ts"),
  ja: () => import("./catalogs/ja.ts"),
  es: () => import("./catalogs/es.ts"),
  "zh-Hans": () => import("./catalogs/zh-Hans.ts"),
  "zh-Hant": () => import("./catalogs/zh-Hant.ts"),
  ko: () => import("./catalogs/ko.ts"),
  de: () => import("./catalogs/de.ts"),
  fr: () => import("./catalogs/fr.ts"),
  "pt-BR": () => import("./catalogs/pt-BR.ts"),
};

export const PSEUDO_CATALOG_LOADER: LazyCatalogLoader = () => import("./catalogs/en-XA.ts");
