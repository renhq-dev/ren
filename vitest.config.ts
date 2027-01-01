import path from "node:path";
import type { Plugin } from "vite";
import solid from "@solidjs/vite-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };
import { createPseudoCatalogPlugin } from "./scripts/i18n/pseudo.mjs";
import { createWhatsNewPlugin } from "./scripts/i18n/whats-new.mjs";

const SRC = path.join(import.meta.dirname, "src") + path.sep;
const HEAVY_SCRIPT_TESTS = [
  "scripts/paseo/**/*.test.ts",
  "scripts/sandbox/sandbox.test.ts",
  "scripts/deployIos.test.ts",
  "scripts/pack.test.ts",
];
const { meta: WHATS_NEW_META, plugin: whatsNewPlugin } = createWhatsNewPlugin(import.meta.dirname);
const pseudoCatalogPlugin = createPseudoCatalogPlugin(import.meta.dirname);

function registerLazyImports(): Plugin {
  return {
    name: "ren:register-lazy-imports",
    enforce: "post",
    async transform(code, id) {
      if (!id.startsWith(SRC) || /\.test\.tsx?$/.test(id)) return null;
      const ids = new Set<string>();
      for (const [, specifier] of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
        if (!specifier) continue;
        const resolved = await this.resolve(specifier, id);
        if (resolved?.id.startsWith(SRC)) ids.add(resolved.id);
      }
      if (!ids.size) return null;
      return {
        code: `${code}\nglobalThis.__registerLazyImports?.(${JSON.stringify([...ids])});`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [whatsNewPlugin, pseudoCatalogPlugin],
  define: {
    __REN_VERSION__: JSON.stringify(pkg.version),
    __REN_BUNDLE_MANIFEST__: JSON.stringify({
      bundleId: "test",
      builtAt: "2026-01-01T00:00:00.000Z",
      minNativeApi: 1,
      appVersion: pkg.version,
    }),
    __REN_WHATS_NEW_META__: JSON.stringify(WHATS_NEW_META),
  },
  test: {
    env: {
      NODE_COMPILE_CACHE:
        process.env.NODE_COMPILE_CACHE ??
        path.join(import.meta.dirname, "node_modules/.cache/vitest-node"),
    },
    execArgv: ["--no-experimental-webstorage"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        resolve: {
          alias: [
            {
              find: /^solid-js$/,
              replacement: path.join(
                import.meta.dirname,
                "node_modules/solid-js/dist/solid.dev.js",
              ),
            },
            {
              find: /^@solidjs\/web$/,
              replacement: path.join(
                import.meta.dirname,
                "node_modules/@solidjs/web/dist/web.dev.js",
              ),
            },
          ],
        },
        test: {
          name: "node",
          include: ["{src,server,scripts}/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...HEAVY_SCRIPT_TESTS],
          setupFiles: ["src/test/solidDiagnostics.ts", "src/test/i18nSetup.ts"],
          server: { deps: { inline: [/solid-js/, /@solidjs\//] } },
        },
      },
      {
        extends: true,
        test: {
          name: "scripts",
          include: HEAVY_SCRIPT_TESTS,
        },
      },
      {
        extends: true,
        plugins: [solid(), registerLazyImports()],
        test: {
          name: "dom",
          pool: "threads",
          include: ["src/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: [
            "src/test/solidDiagnostics.ts",
            "src/test/i18nSetup.ts",
            "src/test/lazyImports.ts",
            "src/test/resizeObserver.ts",
          ],
        },
      },
    ],
  },
});
