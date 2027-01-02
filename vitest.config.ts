import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Plugin } from "vite";
import solid from "@solidjs/vite-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };
import { createCatalogPlugin } from "./scripts/i18n/catalogs.mjs";
import { createWhatsNewPlugin } from "./scripts/i18n/whats-new.mjs";
import { createLucideIconPlugin } from "./scripts/lucideIconPlugin.mjs";

const stateDir = mkdtempSync(path.join(os.tmpdir(), "ren-vitest-"));
process.once("exit", () => rmSync(stateDir, { recursive: true, force: true }));

const SRC = path.join(import.meta.dirname, "src") + path.sep;
const SCRIPT_PROJECT_TESTS = [
  "scripts/paseo/**/*.test.ts",
  "scripts/sandbox/sandbox.test.ts",
  "scripts/deployIos.test.ts",
  "scripts/pack.test.ts",
  "scripts/oxlint-ren.test.ts",
];
const { meta: WHATS_NEW_META, plugin: whatsNewPlugin } = createWhatsNewPlugin(import.meta.dirname);
const catalogPlugin = createCatalogPlugin(import.meta.dirname);
const lucideIconPlugin = createLucideIconPlugin(import.meta.dirname);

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

const LOCATION_TESTS = ["src/components/setup/HostSetup.test.tsx"];

function domProject(
  name: string,
  pool: "threads" | "vmThreads",
  include: string[],
  exclude: string[] = [],
) {
  return {
    extends: true as const,
    plugins: [lucideIconPlugin, solid(), registerLazyImports()],
    test: {
      name,
      pool,
      include,
      exclude: [...configDefaults.exclude, ...exclude],
      environment: "jsdom",
      setupFiles: [
        "src/test/solidDiagnostics.ts",
        "src/test/i18nSetup.ts",
        "src/test/lazyImports.ts",
        "src/test/resizeObserver.ts",
      ],
    },
  };
}

export default defineConfig({
  plugins: [whatsNewPlugin, catalogPlugin],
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
      REN_STATE_DIR: stateDir,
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
          isolate: false,
          sequence: { setupFiles: "list" },
          include: ["{src,server,scripts}/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...SCRIPT_PROJECT_TESTS],
          setupFiles: [
            "src/test/resetNode.ts",
            "src/test/solidDiagnostics.ts",
            "src/test/i18nSetup.ts",
          ],
          server: { deps: { inline: [/solid-js/, /@solidjs\//, "marked", "dompurify"] } },
        },
      },
      {
        extends: true,
        test: {
          name: "scripts",
          include: SCRIPT_PROJECT_TESTS,
        },
      },
      domProject("dom", "vmThreads", ["src/**/*.test.tsx"], LOCATION_TESTS),
      domProject("dom-location", "threads", LOCATION_TESTS),
    ],
  },
});
