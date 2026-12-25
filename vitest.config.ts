import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import solid from "vite-plugin-solid";
import { configDefaults, defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };
import { parseCurrentReleaseNotes } from "./src/lib/platform/changelog.ts";

const SRC = path.join(import.meta.dirname, "src") + path.sep;
const HEAVY_SCRIPT_TESTS = [
  "scripts/paseo/**/*.test.ts",
  "scripts/sandbox/sandbox.test.ts",
  "scripts/deployIos.test.ts",
  "scripts/pack.test.ts",
];
const WHATS_NEW = (() => {
  try {
    const markdown = fs.readFileSync(path.join(import.meta.dirname, "CHANGELOG.md"), "utf8");
    return parseCurrentReleaseNotes(markdown, pkg.version);
  } catch {
    return null;
  }
})();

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
  define: {
    __REN_VERSION__: JSON.stringify(pkg.version),
    __REN_BUNDLE_MANIFEST__: JSON.stringify({
      bundleId: "test",
      builtAt: "2026-01-01T00:00:00.000Z",
      minNativeApi: 1,
      appVersion: pkg.version,
    }),
    __REN_WHATS_NEW__: JSON.stringify(WHATS_NEW),
  },
  test: {
    execArgv: ["--no-experimental-webstorage"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        resolve: {
          alias: [
            { find: /^solid-js$/, replacement: "solid-js/dist/solid.js" },
            { find: /^solid-js\/store$/, replacement: "solid-js/store/dist/store.js" },
          ],
        },
        test: {
          name: "node",
          include: ["{src,server,scripts}/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...HEAVY_SCRIPT_TESTS],
          setupFiles: ["src/test/i18nSetup.ts"],
          server: { deps: { inline: [/solid-js/] } },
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
          include: ["src/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: [
            "src/test/i18nSetup.ts",
            "src/test/lazyImports.ts",
            "src/test/resizeObserver.ts",
          ],
        },
      },
    ],
  },
});
