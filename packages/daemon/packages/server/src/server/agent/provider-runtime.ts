import { join } from "node:path";
import type { Logger } from "pino";

import type { DaemonDatabase } from "../database/index.js";
import {
  ProviderSnapshotManager,
  type ProviderSnapshotManagerOptions,
} from "./provider-snapshot-manager.js";
import { createProviderInstanceStorage } from "./provider-instances/index.js";
import { claudeInstanceHooks } from "./providers/claude/instance-hooks.js";
import { codexInstanceHooks } from "./providers/codex/instance-hooks.js";
import { OpenCodeBridge } from "./providers/opencode/bridge.js";
import type { RenToolCatalog } from "./tools/types.js";

export interface AgentProviderRuntime {
  snapshotManager: ProviderSnapshotManager;
  setRenToolCatalogFactory(factory: (() => Pick<RenToolCatalog, "tools">) | null): void;
  shutdown(): Promise<void>;
}

interface CreateAgentProviderRuntimeOptions {
  renHome: string;
  database: DaemonDatabase;
  logger: Logger;
  snapshotManager: Omit<ProviderSnapshotManagerOptions, "logger" | "openCodeBridge">;
}

export async function createAgentProviderRuntime(
  options: CreateAgentProviderRuntimeOptions,
): Promise<AgentProviderRuntime> {
  const configuredPort =
    options.snapshotManager.runtimeSettings?.opencode?.env?.REN_DAEMON_OPENCODE_BRIDGE_PORT;
  const port = configuredPort === undefined ? undefined : Number(configuredPort);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    throw new Error("REN_DAEMON_OPENCODE_BRIDGE_PORT must be an integer between 1 and 65535");
  const bridge = new OpenCodeBridge({ renHome: options.renHome, logger: options.logger, port });
  try {
    await bridge.start();
    const snapshotManager = new ProviderSnapshotManager({
      catalogCachePath: join(options.renHome, "cache", "provider-catalogs.json"),
      instanceStorage: createProviderInstanceStorage({
        renHome: options.renHome,
        database: options.database,
      }),
      builtinInstanceHooks: { claude: claudeInstanceHooks, codex: codexInstanceHooks },
      ...options.snapshotManager,
      logger: options.logger.child({ module: "provider-snapshot-manager" }),
      openCodeBridge: bridge,
    });
    let shutdownPromise: Promise<void> | null = null;
    return {
      snapshotManager,
      setRenToolCatalogFactory: (factory) => bridge.setManifestCatalogFactory(factory),
      shutdown: () => {
        shutdownPromise ??= shutdownProviderRuntime(snapshotManager, bridge);
        return shutdownPromise;
      },
    };
  } catch (error) {
    await bridge.close().catch(() => undefined);
    throw error;
  }
}

async function shutdownProviderRuntime(
  snapshotManager: ProviderSnapshotManager,
  bridge: OpenCodeBridge,
): Promise<void> {
  try {
    await snapshotManager.shutdown();
  } finally {
    await bridge.close();
  }
}
