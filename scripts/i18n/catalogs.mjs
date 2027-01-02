import path from "node:path";
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";
import { isBootCatalogKey, LAZY_I18N_NAMESPACES } from "../../src/lib/i18n/namespaces.ts";
import { validateI18nCatalogs } from "./compile.mjs";
import { pseudoLocalizeEntry } from "./pseudo.mjs";

const prefix = "virtual:ren-i18n/";
const resolvedId = (locale, namespace = "") =>
  namespace ? `\0i18n-catalog-${locale}-${namespace}.js` : `\0i18n-catalog-${locale}.js`;

function registerLocaleModules(modules, locale) {
  modules.set(resolvedId(locale), { locale, namespace: null });
  for (const namespace of LAZY_I18N_NAMESPACES) {
    modules.set(resolvedId(locale, namespace), { locale, namespace });
  }
}

function unregisterLocaleModules(modules, locale) {
  modules.delete(resolvedId(locale));
  for (const namespace of LAZY_I18N_NAMESPACES) {
    modules.delete(resolvedId(locale, namespace));
  }
}

export function createCatalogPlugin(rootDir) {
  const modules = new Map();
  for (const locale of SUPPORTED_LOCALES) registerLocaleModules(modules, locale);
  let catalogs;

  return {
    name: "ren:i18n-catalogs",
    configResolved({ command, mode }) {
      if (command === "serve" || mode === "gallery" || mode === "test") {
        registerLocaleModules(modules, PSEUDO_LOCALE);
      } else {
        unregisterLocaleModules(modules, PSEUDO_LOCALE);
      }
    },
    resolveId(id) {
      if (!id.startsWith(prefix)) return null;
      const spec = id.slice(prefix.length);
      const slash = spec.indexOf("/");
      const resolved =
        slash === -1
          ? resolvedId(spec)
          : !spec.includes("/", slash + 1)
            ? resolvedId(spec.slice(0, slash), spec.slice(slash + 1))
            : null;
      return resolved && modules.has(resolved) ? resolved : null;
    },
    load(id) {
      const target = modules.get(id);
      if (!target) return null;
      if (!catalogs) {
        const { byLocale, errors } = validateI18nCatalogs(rootDir);
        if (errors.length) throw new Error(errors.join("\n"));
        catalogs = byLocale;
      }
      const pseudo = target.locale === PSEUDO_LOCALE;
      const entries = catalogs.get(pseudo ? "en" : target.locale);
      const selected = [];
      for (const [key, entry] of entries) {
        const inBoot = isBootCatalogKey(entry.domain, key);
        if (target.namespace === null ? inBoot : entry.domain === target.namespace && !inBoot) {
          selected.push([key, pseudo ? pseudoLocalizeEntry(entry) : entry.compiled]);
        }
      }
      const catalog = Object.fromEntries(selected);
      return `export const catalog = ${JSON.stringify(catalog)};\n`;
    },
    configureServer(server) {
      const dirs = ["catalogs", "glossaries"].map((name) =>
        path.join(rootDir, "src/lib/i18n", name),
      );
      const invalidate = (file) => {
        if (!dirs.some((dir) => path.resolve(file).startsWith(dir + path.sep))) return;
        catalogs = undefined;
        for (const id of modules.keys()) {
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
