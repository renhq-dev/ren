import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { loadConfig, resolveReloadableConfig } from "./config.js";
import { DaemonConfigStore } from "./daemon-config-store.js";
import { loadPersistedConfig } from "./persisted-config.js";
import { resolveDaemonTools } from "./tools-config.js";
import { DEFAULT_REN_CONFIG } from "./ren/config.js";

const roots: string[] = [];

async function createRenHome(config: unknown): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "ren-config-tools-"));
  roots.push(root);
  const renHome = path.join(root, ".ren-daemon");
  await mkdir(renHome, { recursive: true });
  await writeFile(path.join(renHome, "config.json"), JSON.stringify(config, null, 2));
  return renHome;
}

describe("daemon.tools and daemon.mcp config resolution", () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("defaults tools.enabled and every group to true on fresh installs", async () => {
    const home = await createRenHome({ version: 1 });
    const config = loadConfig(home, { env: {} });

    expect(config.tools).toEqual({
      enabled: true,
      groups: {
        orchestration: true,
        schedules: true,
      },
    });
    expect(config.mcpEnabled).toBe(true);
  });

  test("reads explicit daemon.tools config including individual group overrides", async () => {
    const home = await createRenHome({
      version: 1,
      daemon: {
        tools: {
          enabled: true,
          groups: {
            orchestration: false,
            schedules: false,
          },
        },
      },
    });
    const config = loadConfig(home, { env: {} });

    expect(config.tools).toEqual({
      enabled: true,
      groups: {
        orchestration: false,
        schedules: false,
      },
    });
  });

  test.each([
    { mcp: false, tools: true },
    { mcp: true, tools: false },
    { mcp: false, tools: false },
  ])("keeps daemon.mcp.enabled=$mcp apart from daemon.tools.enabled=$tools", async (choice) => {
    const home = await createRenHome({
      version: 1,
      daemon: { mcp: { enabled: choice.mcp }, tools: { enabled: choice.tools } },
    });
    const config = loadConfig(home, { env: {} });

    expect(config.mcpEnabled).toBe(choice.mcp);
    expect(config.tools?.enabled).toBe(choice.tools);
  });

  test("a launch override controls only the setting it names", async () => {
    const home = await createRenHome({ version: 1, daemon: { tools: { enabled: true } } });

    const noMcp = loadConfig(home, { env: {}, cli: { mcpEnabled: false } });
    expect(noMcp.mcpEnabled).toBe(false);
    expect(noMcp.tools?.enabled).toBe(true);
    expect(noMcp.configReload?.overrideControlledPaths).toEqual(["daemon.mcp.enabled"]);

    const noTools = loadConfig(home, { env: {}, cli: { toolsEnabled: false } });
    expect(noTools.mcpEnabled).toBe(true);
    expect(noTools.tools?.enabled).toBe(false);
    expect(noTools.configReload?.overrideControlledPaths).toEqual(["daemon.tools.enabled"]);
  });

  test("DaemonConfigStore patches tools and preserves group choices across master off/on", async () => {
    const home = await createRenHome({ version: 1 });
    const store = new DaemonConfigStore(home, {
      tools: {
        enabled: true,
        groups: {
          orchestration: true,
          schedules: true,
        },
      },
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
    });

    await store.patch({ tools: { groups: { schedules: false } } });
    expect(store.get().tools).toEqual({
      enabled: true,
      groups: {
        orchestration: true,
        schedules: false,
      },
    });

    await store.patch({ tools: { enabled: false } });
    expect(store.get().tools).toEqual({
      enabled: false,
      groups: {
        orchestration: true,
        schedules: false,
      },
    });

    await store.patch({ tools: { enabled: true } });
    expect(store.get().tools?.groups).toEqual({
      orchestration: true,
      schedules: false,
    });
    expect(loadPersistedConfig(home).daemon?.tools).toEqual({
      enabled: true,
      groups: {
        schedules: false,
      },
    });
  });

  test("live reload applies daemon.tools changes without restart", async () => {
    const home = await createRenHome({ version: 1 });
    const toMutable = (persisted: ReturnType<typeof loadPersistedConfig>) => {
      const reloaded = resolveReloadableConfig(persisted, { env: {} });
      return {
        mutable: {
          tools: resolveDaemonTools(reloaded.tools),
          mcp: { enabled: reloaded.mcpEnabled ?? true },
          providers: {},
          metadataGeneration: { providers: [] },
          ren: DEFAULT_REN_CONFIG,
          appendSystemPrompt: "",
        },
        overrideControlledPaths: reloaded.overrideControlledPaths,
      };
    };
    const initial = loadPersistedConfig(home);
    const store = new DaemonConfigStore(home, toMutable(initial).mutable, undefined, {
      startupPersisted: initial,
      reloadSource: { resolve: toMutable },
    });

    await store.patch({ tools: { enabled: false, groups: { schedules: true } } });
    const persistedAfterPatch = loadPersistedConfig(home);
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({
        ...persistedAfterPatch,
        daemon: {
          ...persistedAfterPatch.daemon,
          tools: {
            enabled: true,
            groups: { orchestration: false, schedules: true },
          },
        },
      }),
    );

    const reloadResult = await store.reload();
    expect(reloadResult.restartRequiredPaths).toEqual([]);
    expect(reloadResult.appliedPaths).toEqual([
      "daemon.tools.enabled",
      "daemon.tools.groups.orchestration",
    ]);
    expect(store.get().tools).toEqual({
      enabled: true,
      groups: {
        orchestration: false,
        schedules: true,
      },
    });
  });
});
