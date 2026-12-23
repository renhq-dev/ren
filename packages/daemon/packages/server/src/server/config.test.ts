import { measureMainThreadWork } from "../test-utils/main-thread-work.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { loadConfig, resolveConfigFromPersisted, resolveReloadableConfig } from "./config.js";
import { loadPersistedConfig } from "./persisted-config.js";

const roots: string[] = [];

describe("server config", () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("resolves reloadable settings without resolving the startup password", async () => {
    const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-config-auth-reload-"));
    roots.push(renHome);
    const env = { REN_DAEMON_PASSWORD: "synthetic-audit-password" };
    const persisted = loadPersistedConfig(renHome);
    const startup = resolveConfigFromPersisted(renHome, persisted, { env });
    const { result: reloaded, blockingMs } = await measureMainThreadWork(
      "config resolve main-thread work",
      () =>
        resolveReloadableConfig(
          { ...persisted, daemon: { ...persisted.daemon, appendSystemPrompt: "Reloaded" } },
          { env },
        ),
    );
    expect(reloaded).not.toHaveProperty("auth");
    expect(reloaded.appendSystemPrompt).toBe("Reloaded");
    expect(startup.auth?.password).toBeTypeOf("string");
    expect(blockingMs).toBeLessThan(50);
  });

  test("idle runtime cleanup defaults on and supports a host-wide opt-out", async () => {
    const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-config-idle-cleanup-"));
    roots.push(renHome);
    expect(loadConfig(renHome, { env: {} }).idleRuntimeCleanup).toBe(true);
    await writeFile(
      path.join(renHome, "config.json"),
      JSON.stringify({ agents: { idleRuntimeCleanup: false } }),
    );
    expect(loadConfig(renHome, { env: {} }).idleRuntimeCleanup).toBe(false);
  });

  test("loads the provider catalog refresh timeout", async () => {
    const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-config-provider-timeout-"));
    roots.push(renHome);
    await writeFile(
      path.join(renHome, "config.json"),
      JSON.stringify({ agents: { catalogRefreshTimeoutMs: 180_000 } }),
    );

    const config = loadConfig(renHome, { env: {} });

    expect(config.providerCatalogRefreshTimeoutMs).toBe(180_000);
  });

  test("resolves reload state from the supplied validated snapshot", async () => {
    const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-config-snapshot-"));
    roots.push(renHome);
    const snapshot = loadPersistedConfig(renHome);
    await writeFile(
      path.join(renHome, "config.json"),
      JSON.stringify({
        ...snapshot,
        daemon: { ...snapshot.daemon, appendSystemPrompt: "Edited" },
      }),
    );

    expect(resolveConfigFromPersisted(renHome, snapshot, { env: {} }).appendSystemPrompt).not.toBe(
      "Edited",
    );
    expect(loadConfig(renHome, { env: {} }).appendSystemPrompt).toBe("Edited");
  });

  test("a new ren home trusts no hosted browser origins", async () => {
    const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-config-default-origins-"));
    roots.push(renHome);

    const config = loadConfig(renHome, { env: {} });

    expect(config.corsAllowedOrigins).toEqual([]);
  });

  test("records mutable and startup launch overrides by persisted leaf", async () => {
    const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-config-overrides-"));
    roots.push(renHome);
    const config = loadConfig(renHome, {
      env: {
        REN_DAEMON_LISTEN: "127.0.0.1:7000",
        REN_DAEMON_PASSWORD: "secret",
        REN_DAEMON_TRUSTED_PROXIES: "true",
        REN_DAEMON_LOG_FILE_PATH: "custom.log",
      },
    });

    expect(config.configReload?.overrideControlledPaths).toEqual([
      "daemon.auth.password",
      "daemon.listen",
      "daemon.trustedProxies",
      "log.file.path",
    ]);
    expect(config.listen).toBe("127.0.0.1:7000");
    expect(config.trustedProxies).toBe(true);
    expect(config.log?.file?.path).toBe("custom.log");
  });

  test("classifies speech overrides", () => {
    const config = resolveConfigFromPersisted(
      "/tmp/ren-speech-override-classification",
      { version: 1, features: { dictation: { enabled: true, stt: { provider: "local" } } } },
      { env: { REN_DAEMON_DICTATION_LOCAL_STT_MODEL: "parakeet-tdt-0.6b-v2-int8" } },
    );

    expect(config.configReload?.overrideControlledPaths).toEqual(["features.dictation.stt.model"]);
  });
});

test("loads private plugin registry settings through the configuration boundary", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ren-registry-config-"));
  try {
    const pluginRegistries = { "plugins.example.test": { authorization: "Bearer fixture" } };
    await writeFile(path.join(home, "config.json"), JSON.stringify({ pluginRegistries }));
    const config = loadConfig(home, {
      env: { REN_DAEMON_PLUGIN_REGISTRY: "https://plugins.example.test/internal" },
    });
    expect(config.pluginRegistryUrl).toBe("https://plugins.example.test/internal");
    expect(config.pluginRegistries).toEqual(pluginRegistries);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
