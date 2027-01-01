import path from "node:path";
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";
import { validateI18nCatalogs } from "./compile.mjs";
import { pseudoLocalizeEntry } from "./pseudo.mjs";

const prefix = "virtual:ren-i18n/";
const resolvedId = (locale) => `\0i18n-catalog-${locale}.js`;

export function createCatalogPlugin(rootDir) {
  const locales = new Map(SUPPORTED_LOCALES.map((locale) => [resolvedId(locale), locale]));
  let catalogs;

  return {
    name: "ren:i18n-catalogs",
    configResolved({ command, mode }) {
      if (command === "serve" || mode === "gallery" || mode === "test") {
        locales.set(resolvedId(PSEUDO_LOCALE), PSEUDO_LOCALE);
      } else {
        locales.delete(resolvedId(PSEUDO_LOCALE));
      }
    },
    resolveId(id) {
      if (!id.startsWith(prefix)) return null;
      const resolved = resolvedId(id.slice(prefix.length));
      return locales.has(resolved) ? resolved : null;
    },
    load(id) {
      const locale = locales.get(id);
      if (!locale) return null;
      if (!catalogs) {
        const { byLocale, errors } = validateI18nCatalogs(rootDir);
        if (errors.length) throw new Error(errors.join("\n"));
        catalogs = byLocale;
      }
      const pseudo = locale === PSEUDO_LOCALE;
      const entries = catalogs.get(pseudo ? "en" : locale);
      const catalog = Object.fromEntries(
        [...entries].map(([key, entry]) => [
          key,
          pseudo ? pseudoLocalizeEntry(entry) : entry.compiled,
        ]),
      );
      return `export const catalog = ${JSON.stringify(catalog)};\n`;
    },
    configureServer(server) {
      const dirs = ["catalogs", "glossaries"].map((name) =>
        path.join(rootDir, "src/lib/i18n", name),
      );
      const invalidate = (file) => {
        if (!dirs.some((dir) => path.resolve(file).startsWith(dir + path.sep))) return;
        catalogs = undefined;
        for (const id of locales.keys()) {
          const mod = server.moduleGraph.getModuleById(id);
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.add(dirs);
      server.watcher.on("change", invalidate);
      server.watcher.on("add", invalidate);
      server.watcher.on("unlink", invalidate);
    },
  };
}
