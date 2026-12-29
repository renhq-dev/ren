import { BuiltinPluginLoader } from "../plugins/builtin/index.js";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";

import pino from "pino";
import {
  createRenDaemon,
  type RenDaemonConfig,
  type RenDaemonDependencies,
  type RenSpeechConfig,
} from "../bootstrap.js";
import type { AgentClient, AgentProvider } from "../agent/agent-sdk-types.js";
import { createTestAgentClients } from "./fake-agent-client.js";
import type { AgentProfile } from "@ren/protocol/messages";

interface TestRenDaemonOptions {
  authenticationOptions?: NonNullable<
    Parameters<typeof createRenDaemon>[2]
  >["authenticationOptions"];
  daemonVersion?: string;
  corsAllowedOrigins?: string[];
  hostnames?: RenDaemonConfig["hostnames"];
  listen?: string;
  listenPort?: number;
  logger?: Parameters<typeof createRenDaemon>[1];
  mcpEnabled?: boolean;
  mcpDebug?: boolean;
  isDev?: boolean;
  agentClients?: Partial<Record<AgentProvider, AgentClient>>;
  providerOverrides?: RenDaemonConfig["providerOverrides"];
  providerCatalogRefreshTimeoutMs?: RenDaemonConfig["providerCatalogRefreshTimeoutMs"];
  renHomeRoot?: string;
  workDir?: string;
  cleanup?: boolean;
  speech?: RenSpeechConfig;
  dictationFinalTimeoutMs?: number;
  auth?: RenDaemonConfig["auth"];
  trustedProxies?: RenDaemonConfig["trustedProxies"];
  agentProfiles?: AgentProfile[];
  pluginsEnabled?: RenDaemonConfig["pluginsEnabled"];
  pluginRegistryUrl?: RenDaemonConfig["pluginRegistryUrl"];
  builtinPlugins?: BuiltinPluginLoader;
  renFeatures?: boolean;
  lazyTerminalWorker?: boolean;
  plugins?: RenDaemonConfig["plugins"];
  onLifecycleIntent?: RenDaemonConfig["onLifecycleIntent"];
  startOwnerListener?: RenDaemonDependencies["startOwnerListener"];
}

export interface TestRenDaemon {
  config: RenDaemonConfig;
  daemon: Awaited<ReturnType<typeof createRenDaemon>>;
  port: number;
  ownerEndpoint: string | undefined;
  renHome: string;
  workDir: string;
  close: () => Promise<void>;
}

const TEST_DAEMON_START_TIMEOUT_MS = 20_000;

async function startDaemonWithTimeout(
  daemon: Awaited<ReturnType<typeof createRenDaemon>>,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeoutHandle = setTimeout(() => {
      const timeoutError = new Error(
        `Timed out starting test daemon after ${timeoutMs}ms`,
      ) as Error & { code?: string };
      timeoutError.code = "TEST_DAEMON_START_TIMEOUT";
      reject(timeoutError);
    }, timeoutMs);

    daemon.start().then(
      () => {
        clearTimeout(timeoutHandle);
        resolve();
        return;
      },
      (error) => {
        clearTimeout(timeoutHandle);
        reject(error);
      },
    );
  });
}

/**
 * Start an isolated in-process daemon for tests only. Executable daemon
 * processes must boot through `scripts/supervisor-entrypoint.ts`.
 */
export async function createTestRenDaemon(
  options: TestRenDaemonOptions = {},
): Promise<TestRenDaemon> {
  const maxAttempts = 8;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { config, renHomeRoot, renHome, workDir, createdDirs } =
      await prepareTestDaemonConfig(options);
    const logger = options.logger ?? pino({ level: "silent" });
    const daemon = await createRenDaemon(config, logger, {
      authenticationOptions: options.authenticationOptions,
      builtinPlugins: options.builtinPlugins ?? new BuiltinPluginLoader(undefined, []),
      renFeatures: options.renFeatures ?? false,
      lazyTerminalWorker: options.lazyTerminalWorker ?? true,
      startOwnerListener: options.startOwnerListener,
    });
    try {
      await startDaemonWithTimeout(daemon, TEST_DAEMON_START_TIMEOUT_MS);
      const listenTarget = daemon.getListenTarget();
      if (!listenTarget || listenTarget.type !== "tcp") {
        throw new Error("Test daemon did not expose a bound TCP listen target");
      }

      const close = async (): Promise<void> => {
        await daemon.stop().catch(() => undefined);
        await daemon.agentManager.flush().catch(() => undefined);
        if (options.cleanup ?? true) {
          await new Promise((r) => setTimeout(r, 50));
          await removeDirs([renHomeRoot, workDir]);
        }
      };

      return {
        config,
        daemon,
        port: listenTarget.port,
        ownerEndpoint: daemon.getOwnerEndpoint(),
        renHome,
        workDir,
        close,
      };
    } catch (error) {
      lastError = error;
      await daemon.stop().catch(() => undefined);
      // A failed attempt removes only what it created: a caller-supplied home keeps its serverId.
      await removeDirs(createdDirs);

      if (
        (!isAddressInUseError(error) && !isStartupTimeoutError(error)) ||
        attempt === maxAttempts - 1
      ) {
        throw error;
      }
    }
  }

  throw lastError ?? new Error("Failed to start test daemon");
}

interface PreparedTestDaemonConfig {
  config: RenDaemonConfig;
  renHomeRoot: string;
  renHome: string;
  workDir: string;
  createdDirs: string[];
}

async function removeDirs(dirs: string[]): Promise<void> {
  await Promise.all(dirs.map((dir) => removeTempDir(dir)));
}

async function createTrackedTempDir(prefix: string, createdDirs: string[]): Promise<string> {
  const dir = await createTempDir(prefix, { cleanup: "manual" });
  createdDirs.push(dir);
  return dir;
}

async function prepareTestDaemonConfig(
  options: TestRenDaemonOptions,
): Promise<PreparedTestDaemonConfig> {
  const createdDirs: string[] = [];
  const renHomeRoot =
    options.renHomeRoot ?? (await createTrackedTempDir("ren-home-", createdDirs));
  const renHome = path.join(renHomeRoot, ".ren-daemon");
  await mkdir(renHome, { recursive: true });
  const workDir = options.workDir ?? (await createTrackedTempDir("ren-work-", createdDirs));
  const listenHost = options.listen ?? "127.0.0.1";
  const listenPort = options.listenPort ?? 0;
  const config: RenDaemonConfig = {
    listen: `${listenHost}:${listenPort}`,
    renHome,
    daemonVersion: options.daemonVersion,
    corsAllowedOrigins: options.corsAllowedOrigins ?? [],
    hostnames: options.hostnames ?? true,
    mcpEnabled: options.mcpEnabled ?? true,
    mcpDebug: options.mcpDebug ?? false,
    isDev: options.isDev,
    agentClients: options.agentClients ?? createTestAgentClients(),
    providerOverrides: options.providerOverrides,
    providerCatalogRefreshTimeoutMs: options.providerCatalogRefreshTimeoutMs,
    agentStoragePath: path.join(renHome, "agents"),
    auth: options.auth,
    trustedProxies: options.trustedProxies,
    speech: options.speech,
    dictationFinalTimeoutMs: options.dictationFinalTimeoutMs,
    agentProfiles: options.agentProfiles,
    pluginsEnabled: options.pluginsEnabled,
    plugins: options.plugins,
    pluginRegistryUrl: options.pluginRegistryUrl,
    onLifecycleIntent: options.onLifecycleIntent,
  };
  return { config, renHomeRoot, renHome, workDir, createdDirs };
}

function isAddressInUseError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { code?: string };
  return record.code === "EADDRINUSE";
}

function isStartupTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { code?: string };
  return record.code === "TEST_DAEMON_START_TIMEOUT";
}
