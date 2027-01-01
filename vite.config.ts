import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { buildAllowedHosts, hasAllowedOrigin, resolveDaemonUrl } from "./server/httpUtils.ts";
import { createLocalRoutes } from "./server/localRoutes.ts";
import { BUNDLE_MANIFEST_FILE, createBundleManifest } from "./src/lib/platform/bundleManifest.ts";
import { createCatalogPlugin } from "./scripts/i18n/catalogs.mjs";
import { createWhatsNewPlugin } from "./scripts/i18n/whats-new.mjs";
import { isOptimizedDepModuleId, resolveDevServerMode } from "./server/devServer.ts";

const ALLOWED_DEV_HOSTS = buildAllowedHosts(os.hostname(), process.env.REN_ALLOWED_HOSTS);
const REN_VERSION = (
  JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "package.json"), "utf8")) as {
    version: string;
  }
).version;

function gitRevision(): string | null {
  try {
    return (
      execFileSync("git", ["rev-parse", "--short", "HEAD"], {
        cwd: import.meta.dirname,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

const { meta: WHATS_NEW_META, plugin: whatsNewPlugin } = createWhatsNewPlugin(import.meta.dirname);
const catalogPlugin = createCatalogPlugin(import.meta.dirname);

const BROWSER_TARGET = ["chrome121", "edge121", "firefox128", "safari17", "ios17"];

const BUNDLE_MANIFEST = createBundleManifest({
  revision: gitRevision(),
  appVersion: REN_VERSION,
  now: new Date(),
  nonce: crypto.randomBytes(3).toString("hex"),
});

export default defineConfig({
  ...(process.env.REN_SANDBOX_VITE_CACHE && { cacheDir: process.env.REN_SANDBOX_VITE_CACHE }),
  define: {
    __REN_VERSION__: JSON.stringify(REN_VERSION),
    __REN_BUNDLE_MANIFEST__: JSON.stringify(BUNDLE_MANIFEST),
    __REN_WHATS_NEW_META__: JSON.stringify(WHATS_NEW_META),
  },
  css:
    process.env.NODE_ENV === "production"
      ? { modules: { generateScopedName: "_[hash:base64:6]" } }
      : {},
  plugins: [
    solid(),
    whatsNewPlugin,
    catalogPlugin,
    {
      name: "strip-optimized-dep-sourcemaps",
      apply: "serve",
      enforce: "post",
      transform(code, id) {
        if (isOptimizedDepModuleId(id)) {
          return { code: `${code}\n`, map: { mappings: "" } };
        }
        return null;
      },
    },
    {
      name: "bundle-manifest",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: BUNDLE_MANIFEST_FILE,
          source: `${JSON.stringify(BUNDLE_MANIFEST, null, 2)}\n`,
        });
      },
    },
    {
      name: "local-assets",
      configureServer: (server) => {
        const localRoutes = createLocalRoutes({
          bundleManifest: BUNDLE_MANIFEST,
          daemonUrl: resolveDaemonUrl(process.env),
          serverMode: resolveDevServerMode(process.env),
        });
        server.middlewares.use(localRoutes.middleware);
        server.httpServer?.on(
          "upgrade",
          (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
            localRoutes.upgrade(req, socket, head, ALLOWED_DEV_HOSTS);
          },
        );
        server.httpServer?.once("close", () => localRoutes.close());
      },
    },
  ],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "boot", tags: ["$initial"] },
            { name: "AppShell", test: "AppShell.tsx" },
          ],
        },
      },
    },
    chunkSizeWarningLimit: 1500,
    target: BROWSER_TARGET,
    cssTarget: BROWSER_TARGET,
  },
  server: {
    host: true,
    port: 5174,
    allowedHosts: ALLOWED_DEV_HOSTS,
    proxy: {
      "^/ws(?:\\?|$)": {
        target: resolveDaemonUrl(process.env),
        ws: true,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReqWs", (proxyReq, req, socket) => {
            if (!hasAllowedOrigin(req)) {
              proxyReq.destroy();
              socket.destroy();
              return;
            }
            proxyReq.removeHeader("origin");
          });
        },
      },
    },
  },
});
