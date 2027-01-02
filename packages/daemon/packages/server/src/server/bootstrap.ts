import { targetUsageResolver } from "./agent/tools/usage-projection.js";
import { createRealpathAwarePathMatcher } from "../utils/path.js";
import { unarchiveWorkspaceAgents } from "./workspace-archive-service.js";
import { prepareStartup } from "./agent/restart-recovery/index.js";
import { unarchiveAgentState } from "./agent/agent-prompt.js";
import { createIdleRuntimeCleanup } from "./agent/idle-runtime-cleanup/index.js";
import {
  agentSubscriptionsSchema,
  createAgentSubscriptions,
  createSqliteAgentSubscriptionStore,
  createSubscriptionObservation,
} from "./agent/agent-subscriptions/index.js";
import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
  type AgentMessageDelivery,
  type AgentMessageQueueStore,
} from "./agent/agent-messages/index.js";
import type { AgentQueueBackend } from "./session/agent-queue-source.js";
import {
  connectWorkspaceGitToRuntimeStore,
  createWorkspaceRuntimeStore,
} from "./workspace-runtime-store/index.js";
import type { PluginRegistries } from "@ren/protocol/plugin-registry";
import {
  authenticateAndResolve,
  runAccessAdmission,
  sanitizeAccessHeaders,
} from "./plugins/access-policy.js";
import { resolvePluginActorAccount } from "./plugins/access-audit.js";
import { describeHookWorkspace } from "./plugins/lifecycle/index.js";
import type { DaemonCaller } from "./authorization/index.js";
import express from "express";
import { createServer as createHTTPServer, type IncomingMessage, type ServerResponse } from "http";
import { mkdir, stat } from "fs/promises";
import { getHostName } from "./host-name.js";
import { applyWindowsNoDefaultCurrentDirectoryInExePath } from "./ren-env.js";
import path from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { Logger } from "pino";

import {
  createDaemonListeners,
  parseListenString,
  formatListenTarget,
  splitListen,
  type ListenTarget,
} from "./listeners.js";
export { parseListenString, formatListenTarget, type ListenTarget } from "./listeners.js";
import {
  createLoopbackAgentEndpoint,
  type LoopbackAgentEndpoint,
} from "./loopback-agent-endpoint.js";

function resolveBoundListenTarget(
  listenTarget: ListenTarget,
  httpServer: ReturnType<typeof createHTTPServer>,
): ListenTarget {
  if (listenTarget.type !== "tcp") {
    return listenTarget;
  }

  const address = httpServer.address();
  if (!address || typeof address === "string") {
    throw new Error("HTTP server did not expose a TCP address after listening");
  }

  return {
    type: "tcp",
    host: listenTarget.host,
    port: address.port,
  };
}

export async function fanOutReconciledWorkspaceUpdates(input: {
  sessions: Iterable<{
    syncWorkspaceGitObserversForExternalWorkspaceIds(): Promise<void>;
    emitWorkspaceUpdatesForExternalWorkspaceIds(workspaceIds: Iterable<string>): Promise<void>;
  }>;
  workspaceIds: readonly string[];
  logger: Pick<Logger, "warn">;
}): Promise<void> {
  await Promise.all(
    Array.from(input.sessions, async (session) => {
      try {
        await session.syncWorkspaceGitObserversForExternalWorkspaceIds();
      } catch (error) {
        input.logger.warn(
          { err: error },
          "Failed to sync workspace Git observers after reconciliation",
        );
      }
      try {
        await session.emitWorkspaceUpdatesForExternalWorkspaceIds(input.workspaceIds);
      } catch (error) {
        input.logger.warn({ err: error }, "Failed to emit workspace updates after reconciliation");
      }
    }),
  );
}

import { VoiceAssistantWebSocketServer, isDaemonOriginAllowed } from "./websocket-server.js";
import { WorkspaceSetupRuntime } from "./workspace-setup-runtime.js";
import { createForgeService } from "../services/forge-registry.js";
import { createForgeResolver } from "../services/forge-resolver.js";
import { createGitHubService } from "../services/github-service.js";
import { createRenWorktree as createRegisteredRenWorktree } from "./ren-worktree-service.js";
import { createWorkspaceProvisioningService } from "./session/workspace-provisioning/workspace-provisioning-service.js";
import { createSingletonAgentCoordinator } from "./ren/singleton-agent.js";
import { reuseOrCreateDirectoryWorkspace } from "./ren/workspace-provisioning.js";
import { createRenWorktreeWorkflow } from "./worktree-session.js";
import type { LocalSpeechProviderConfig } from "./speech/providers/local/config.js";
import { createSpeechService, type SpeechService } from "./speech/speech-runtime.js";
import { createSpeechSettingsOwner } from "./speech/speech-settings.js";
import { AgentManager } from "./agent/agent-manager.js";
import { AgentProjector } from "./agent/agent-projections.js";
import {
  createStoredAgentTimeline,
  timelineSchema,
  type AgentTimeline,
} from "./agent/timeline/index.js";
import { openDaemonDatabase, type DaemonDatabase } from "./database/index.js";
import { creationStoreSchema } from "./creation/index.js";
import { messageReceiptsSchema } from "./message-receipts/index.js";
import { AgentStorage, agentStorageSchema } from "./agent/agent-storage.js";
import { AccessService, accessSchema } from "./access/index.js";
import { pruneExpiredHandoffBundles } from "./ren/context-handoff/index.js";
import { createAgentMcpServer } from "./agent/mcp-server.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import {
  createRenToolCatalog,
  createRenAgentToolManifest,
  type RenToolHostDependencies,
} from "./agent/tools/ren-tools.js";
import type { RenToolRuntimeContext } from "./agent/tools/types.js";
import { providerInstancesSchema } from "./agent/provider-instances/index.js";
import { createAgentProviderRuntime } from "./agent/provider-runtime.js";
import { PROVIDER_BACKGROUND_REFRESH_INTERVAL_MS } from "./agent/provider-refresh-schedule.js";
import { pinWorktreeBranchIdentities } from "./worktree-branch-identities.js";
import { cleanupOrphanedBackgroundWorkspaces } from "./ren/agent-lifecycle.js";
import { clearWorkspaceParentLinks } from "./workspace-parent-links.js";
import { SqliteWorkspaceRegistry, workspaceRegistrySchema } from "./sqlite-workspace-registry.js";
import { WorkspaceReconciliationService } from "./workspace-reconciliation-service.js";
import { FileBackedProjectRegistry } from "./workspace-registry.js";
import { ScheduleService } from "./schedule/service.js";
import { CheckoutDiffManager } from "./checkout-diff-manager.js";
import { DaemonConfigStore, type MutableDaemonConfig } from "./daemon-config-store.js";
import {
  resolveDaemonTools,
  type ResolvedDaemonToolsConfig,
} from "./tools-config.js";
import { createOrchestrationSkills } from "./orchestration-skills/index.js";
import {
  resolveReloadableConfig,
  resolveListenAddress,
  type ResolvedDaemonSettings,
  type CliConfigOverrides,
} from "./config.js";
import { resolveRenToolPolicy } from "./agent/ren-tool-policy.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";
import {
  archivePersistedWorkspaceRecord,
  killTerminalsForWorkspace,
  type ActiveWorkspaceRef,
  type ArchiveDependencies,
} from "./workspace-archive-service.js";
import { WorkspaceArchiveOperations } from "./workspace-archive-operations.js";
import {
  createWorkspaceArchive,
  type WorkspaceArchive,
  type WorkspaceArchiveFactory,
} from "./workspace-archive/index.js";
import { wrapSessionMessage, type SessionOutboundMessage } from "./messages.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import { startWorkerTerminalManager } from "../terminal/worker-terminal-manager.js";
import { withTerminalCreateHook } from "../terminal/terminal-create-hook.js";
import { getAccessPublicKey } from "./ren/access-public-key.js";
import { getOrCreateServerId } from "./server-id.js";
import { resolveDaemonVersion } from "./daemon-version.js";
import type { AgentClient, AgentProvider } from "./agent/agent-sdk-types.js";
import type {
  AgentProfile,
  AgentSkillSelection,
  FirstAgentContext,
  PluginSource,
} from "@ren/protocol/messages";
import type {
  AgentProviderRuntimeSettingsMap,
  ProviderOverride,
} from "./agent/provider-launch-config.js";
import { type PersistedConfig } from "./persisted-config.js";
import { ProjectConfigStore } from "../utils/ren-config-file.js";
import {
  assertWorkspaceAutomationAllowedForWorkspace,
  isCheckoutUntrusted,
} from "./workspace-automation-gate.js";
import {
  createManagedProcessRegistry,
  createSystemManagedProcessTable,
  type ManagedProcessRegistry,
} from "./managed-processes/managed-processes.js";
import { terminateWithTreeKill } from "../utils/tree-kill.js";
import { withTimeout } from "../utils/promise-timeout.js";
import { isHostnameAllowed, type HostnamesConfig } from "./hostnames.js";
import {
  createRequireBearerMiddleware,
  passwordSourceKeyForHttpRequest,
  resolveAgentMcpCaller,
  type DaemonAuthConfig,
  type ResolvedDaemonAuthConfig,
} from "./auth.js";
import { AgentMcpTokenRegistry } from "./agent/mcp-token-registry.js";
import { resolveDaemonPasswordStore } from "./auth/daemon-password-store.js";
import {
  isOwnerSocket,
  isUnixOwnerEndpoint,
  removeStaleUnixSocket,
  startOwnerListener,
  type OwnerListener,
} from "./owner-ipc.js";
import { WorkspaceAutoName } from "./workspace-auto-name.js";
import { createGitMutationService } from "./session/git-mutation/git-mutation-service.js";
import { workspaceIdsOnCheckout } from "./workspace-directory.js";
import { configureGitProcessPolicy } from "../utils/run-git-command.js";
import { resolveGitProcessPolicy } from "../utils/git-process-scheduler.js";
import { acquireDaemonProcessLauncher } from "../utils/spawn.js";
import { resolveFirstAgentPromptTitle } from "./agent/create-agent-title.js";
import {
  createAgentCommand,
  type CreateAgentCommandDependencies,
} from "./agent/create-agent/create.js";
import { PluginService } from "./plugins/index.js";
import { createPluginWorkspaceArchiveCheck } from "./plugins/workspace-archive-check.js";
import { BuiltinPluginLoader } from "./plugins/builtin/index.js";
import type { RenConfig } from "@ren/protocol/ren/config";
import { DEFAULT_REN_CONFIG, isNativeRenPluginId, resolveRenConfig } from "./ren/config.js";
import {
  createMainCheckoutAutoUpdate,
  subscribeMainCheckoutAutoUpdate,
} from "./ren/main-checkout-auto-update/service.js";
import { admissionGuard } from "./ren/host-update/index.js";
import { createRenFeatures, type RenFeatures } from "./ren/features.js";
import { createRenHost } from "./ren/host.js";
import {
  createStateGc,
  daemonOwnsStateDir,
  resolveVisualsDirForHome,
} from "./ren/state-gc.js";
import { renStateDir } from "./ren/state-dir.js";
import { renBuild, renBuiltAt } from "./ren/build.js";
import { ManagedPluginSources } from "./plugins/managed-source.js";

const MCP_DEBUG_BATCH_LIMIT = 10;
const MCP_DEBUG_SECRET = "[redacted]";

function describeMcpRequest(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { shape: value === null ? "null" : typeof value };
  }
  const request = value as Record<string, unknown>;
  return {
    shape: "request",
    ...(typeof request.jsonrpc === "string" ? { jsonrpc: request.jsonrpc } : {}),
    ...(typeof request.method === "string" ? { method: request.method } : {}),
    hasId: "id" in request,
    hasParams: "params" in request,
  };
}

function describeMcpDebugPayload(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value)) return describeMcpRequest(value);
  const sampled = value.slice(0, MCP_DEBUG_BATCH_LIMIT).map(describeMcpRequest);
  return {
    shape: "batch",
    count: value.length,
    sampled,
    ...(sampled.length < value.length ? { skipped: value.length - sampled.length } : {}),
  };
}

export interface RenSpeechConfig {
  dictationEnabled: boolean;
  // Resolved whether or not dictation is on, so models can be downloaded and deleted while it is off.
  local: LocalSpeechProviderConfig;
}

export type DaemonLifecycleIntent =
  | {
      type: "shutdown";
      clientId: string;
      requestId: string;
      reason: string;
      keepTerminals: boolean;
    }
  | {
      type: "restart";
      clientId: string;
      requestId: string;
      reason: string;
      keepTerminals: boolean;
    }
  | {
      type: "fatal";
      reason: string;
      keepTerminals: false;
    };

export interface RenDaemonConfig {
  listen: string;
  renHome: string;
  daemonVersion?: string;
  worktreesRoot?: string;
  corsAllowedOrigins: string[];
  hostnames?: HostnamesConfig;
  trustedProxies?: true | string[];
  tools?: Partial<ResolvedDaemonToolsConfig>;
  mcpEnabled?: boolean;
  usageEnabled?: boolean;
  git?: {
    maxProcessesPerSecond: number;
    maxProcessConcurrency: number;
  };
  appendSystemPrompt?: string;
  agentProfiles?: AgentProfile[];
  skillSelection?: AgentSkillSelection;
  pluginsEnabled?: boolean;
  plugins?: Record<string, PluginSource>;
  ren?: RenConfig;
  pluginRegistries?: PluginRegistries;
  pluginRegistryUrl?: string;
  mcpDebug: boolean;
  isDev?: boolean;
  agentClients: Partial<Record<AgentProvider, AgentClient>>;
  agentStoragePath: string;
  auth?: DaemonAuthConfig;
  speech?: RenSpeechConfig;
  dictationFinalTimeoutMs?: number;
  agentProviderSettings?: AgentProviderRuntimeSettingsMap;
  idleRuntimeCleanup?: boolean;
  providerCatalogRefreshTimeoutMs?: number;
  metadataGeneration?: {
    providers?: Array<{
      provider: string;
      model?: string;
      thinkingOptionId?: string;
    }>;
    instructions?: string;
  };
  providerOverrides?: Record<string, ProviderOverride>;
  log?: PersistedConfig["log"];
  onLifecycleIntent?: (intent: DaemonLifecycleIntent) => void;
  managedProcesses?: ManagedProcessRegistry;
  configReload?: {
    env: NodeJS.ProcessEnv;
    cli?: CliConfigOverrides;
    overrideControlledPaths: string[];
    startupPersisted: PersistedConfig;
  };
}

export interface RenDaemon {
  config: RenDaemonConfig;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  terminalManager: TerminalManager;
  start(): Promise<void>;
  /** Stops the daemon. Terminals keep running for the next daemon only with keepTerminals. */
  stop(options?: { keepTerminals?: boolean }): Promise<void>;
  getListenTarget(): ListenTarget | null;
  getOwnerEndpoint(): string | undefined;
  getServerId(): string;
  reconcileWorkspaces(): Promise<void>;
}

export interface RenDaemonDependencies {
  authenticationOptions?: ConstructorParameters<
    typeof import("./authentication/index.js").AuthenticationService
  >[0];
  builtinPlugins?: BuiltinPluginLoader;
  renFeatures?: boolean;
  lazyTerminalWorker?: boolean;
  speechService?: SpeechService;
  /** Where workspace reconciliation reads checkouts. Defaults to the daemon's Git service. */
  reconciliationCheckouts?: Pick<WorkspaceGitServiceImpl, "getCheckout">;
  startOwnerListener?: typeof startOwnerListener;
}

function resolveBuiltinPluginLoader(dependencies: RenDaemonDependencies): BuiltinPluginLoader {
  return dependencies.builtinPlugins ?? new BuiltinPluginLoader();
}

function createBootstrapManagedProcessRegistry(
  config: Pick<RenDaemonConfig, "renHome" | "managedProcesses">,
  logger: Logger,
): ManagedProcessRegistry {
  if (config.managedProcesses) {
    return config.managedProcesses;
  }

  return createManagedProcessRegistry({
    renHome: config.renHome,
    processTable: createSystemManagedProcessTable(),
    terminateProcess: terminateWithTreeKill,
    logger,
  });
}

async function reconcileManagedProcessLedger(
  managedProcesses: ManagedProcessRegistry,
  logger: Logger,
): Promise<void> {
  const reapResult = await managedProcesses.reapStale();
  if (reapResult.checked > 0 || reapResult.errors.length > 0) {
    logger.info(reapResult, "Managed helper process ledger reconciled");
  }
}

function resolveExpressTrustProxySetting(config: RenDaemonConfig): true | string[] {
  return config.trustedProxies ?? ["loopback"];
}

function createInitialMetadataGenerationConfig(
  config: ResolvedDaemonSettings,
): MutableDaemonConfig["metadataGeneration"] {
  const instructions = config.metadataGeneration?.instructions?.trim();
  return {
    providers: config.metadataGeneration?.providers ?? [],
    ...(instructions ? { instructions } : {}),
  };
}

function resolveReloadEnv(config: RenDaemonConfig): NodeJS.ProcessEnv {
  return config.configReload?.env ?? process.env;
}

function isListenOverridden(config: RenDaemonConfig): boolean {
  return config.configReload?.overrideControlledPaths.includes("daemon.listen") === true;
}

function createInitialMutableDaemonConfig(config: ResolvedDaemonSettings): MutableDaemonConfig {
  const providers = config.providerOverrides ?? {};
  const tools = resolveDaemonTools(config.tools);
  const initialConfig: MutableDaemonConfig = {
    tools: { enabled: tools.enabled, groups: { ...tools.groups } },
    mcp: { enabled: config.mcpEnabled ?? true },
    ...(config.hostnames !== undefined ? { hostnames: config.hostnames } : {}),
    cors: { allowedOrigins: config.corsAllowedOrigins },
    trustedProxies: config.trustedProxies ?? ["loopback"],
    git: config.git ?? resolveGitProcessPolicy({ env: process.env }),
    ...(config.providerCatalogRefreshTimeoutMs !== undefined
      ? { catalogRefreshTimeoutMs: config.providerCatalogRefreshTimeoutMs }
      : {}),
    usage: { enabled: config.usageEnabled !== false },
    providers,
    metadataGeneration: createInitialMetadataGenerationConfig(config),
    idleRuntimeCleanup: config.idleRuntimeCleanup !== false,
    appendSystemPrompt: config.appendSystemPrompt ?? "",
    pluginsEnabled: config.pluginsEnabled ?? false,
    plugins: config.plugins ?? {},
    ren: config.ren ?? DEFAULT_REN_CONFIG,
    skills: { selection: config.skillSelection },
  };

  if (config.agentProfiles !== undefined) {
    initialConfig.agentProfiles = config.agentProfiles;
  }

  return initialConfig;
}

export async function createRenDaemon(
  config: RenDaemonConfig,
  rootLogger: Logger,
  dependencies: RenDaemonDependencies = {},
): Promise<RenDaemon> {
  applyWindowsNoDefaultCurrentDirectoryInExePath(process.env);
  const logger = rootLogger.child({ module: "bootstrap" });
  // Start the tiny Linux process-launcher helper before loading SQLite, registries,
  // or workspaces while daemon RSS is small so the one-time helper fork() stays cheap.
  const releaseProcessLauncher = await acquireDaemonProcessLauncher({
    socketBaseDir: path.join(config.renHome, "run"),
    logger: rootLogger.child({ module: "process-launcher" }),
  });
  let database: DaemonDatabase | null = null;
  let timeline: AgentTimeline | null = null;
  try {
    configureGitProcessPolicy(config.git ?? resolveGitProcessPolicy({ env: process.env }));
    await mkdir(config.renHome, { recursive: true });
    database = openDaemonDatabase({
      path: path.join(config.renHome, "ren.db"),
      modules: [
        timelineSchema,
        agentMessageQueueSchema,
        agentSubscriptionsSchema,
        accessSchema,
        workspaceRegistrySchema,
        creationStoreSchema,
        messageReceiptsSchema,
        agentStorageSchema,
        providerInstancesSchema,
      ],
      logger: rootLogger.child({ module: "database" }),
    });
    timeline = createStoredAgentTimeline(database);
    const agentMessageQueueStore = createSqliteAgentMessageQueueStore(database);
    return await assembleRenDaemon({
      config,
      logger,
      dependencies,
      database,
      timeline,
      agentMessageQueueStore,
      releaseProcessLauncher,
    });
  } catch (error) {
    try {
      if (timeline) {
        await timeline.close();
      }
      database?.close();
    } finally {
      await releaseProcessLauncher().catch(() => undefined);
    }
    throw error;
  }
}

/** What `createRenDaemon` opens before assembling the daemon around it. */
interface RenDaemonAssembly {
  config: RenDaemonConfig;
  logger: Logger;
  dependencies: RenDaemonDependencies;
  database: DaemonDatabase;
  timeline: AgentTimeline;
  agentMessageQueueStore: AgentMessageQueueStore;
  releaseProcessLauncher: () => Promise<void>;
}

async function assembleRenDaemon({
  config,
  logger,
  dependencies,
  database,
  timeline,
  agentMessageQueueStore,
  releaseProcessLauncher,
}: RenDaemonAssembly): Promise<RenDaemon> {
  const bootstrapStart = performance.now();
  const elapsed = () => `${(performance.now() - bootstrapStart).toFixed(0)}ms`;
  const daemonVersion = config.daemonVersion ?? resolveDaemonVersion(import.meta.url);
  const initialMutableConfig = createInitialMutableDaemonConfig(config);
  const speechService =
    dependencies.speechService ??
    createSpeechService({
      logger,
      speechConfig: config.speech,
    });
  logger.info({ elapsed: elapsed() }, "Speech service created");
  const daemonConfigStore = new DaemonConfigStore(config.renHome, initialMutableConfig, logger, {
    startupPersisted: config.configReload?.startupPersisted,
    speech: createSpeechSettingsOwner({
      renHome: config.renHome,
      env: resolveReloadEnv(config),
      speechService,
    }),
    reloadSource: {
      resolve: (persisted) => {
        const reloaded = resolveReloadableConfig(persisted, {
          env: resolveReloadEnv(config),
          cli: config.configReload?.cli,
        });
        return {
          mutable: createInitialMutableDaemonConfig(reloaded),
          listen: config.configReload
            ? resolveListenAddress(resolveReloadEnv(config), config.configReload.cli, persisted)
            : persisted.daemon?.listen,
          overrideControlledPaths: reloaded.overrideControlledPaths,
        };
      },
    },
  });
  const orchestrationSkills = createOrchestrationSkills(daemonConfigStore);
  void orchestrationSkills.autoUpdate().catch((error) => {
    logger.error({ err: error }, "Failed to maintain orchestration skills at startup");
  });
  const admitWork = admissionGuard(config.renHome);
  const workspaceBackingListeners = new Set<(workspaceId: string) => void>();
  const notifyWorkspaceBackingChanged = (workspaceIds: Iterable<string>) => {
    for (const workspaceId of workspaceIds) {
      for (const listener of workspaceBackingListeners) listener(workspaceId);
    }
  };
  const serverId = getOrCreateServerId(config.renHome, { logger });
  const toolHosts = () => {
    if (!wsServer) throw new Error("Daemon is not accepting host operations");
    return wsServer.toolHosts(OWNER_PERMISSIONS);
  };
  const renFeatures: RenFeatures | null =
    dependencies.renFeatures === false
      ? null
      : createRenFeatures(
          createRenHost({
            routing: { serverId, renHome: config.renHome, hosts: toolHosts },
            agentManager: () => agentManager,
            agentStorage: () => agentStorage,
            workspaceRegistry: () => workspaceRegistry,
            workflowWorkspace: async (id) => workspaceRegistry?.get(id) ?? null,
            workflowProvider: (provider, cwd) =>
              providerSnapshotManager.getProvider({ provider, cwd, wait: true }),
            toolsEnabled: () => mcpEnabled && getCurrentToolsConfig().enabled,
            daemonConfigStore,
            builtInSkills: orchestrationSkills,
            logger,
            publishStoredRecord: async (record) => wsServer?.publishStoredAgentRecord(record),
            publishWorkspaceUpdates: (workspaceIds) => emitWorkspaceUpdatesExternal(workspaceIds),
            onWorkspaceBackingChanged: (listener) => {
              workspaceBackingListeners.add(listener);
              return () => {
                workspaceBackingListeners.delete(listener);
              };
            },
          }),
          { home: config.renHome, agents: () => agentManager, schedules: () => scheduleService.activeRunCount },
        );
  const pluginRuntime: PluginService = new PluginService(logger, daemonConfigStore, daemonVersion, {
    authenticationOptions: dependencies.authenticationOptions,
    usageAgents: {
      hasAgent: (id) => agentManager.getAgent(id) !== null,
      hasStoredAgent: async (id) => (await agentStorage.get(id)) !== null,
      usageSession: (id) => agentManager.usageSession(id),
      usageProviders: () => providerSnapshotManager.listUsageProviders(),
      resolveLaunch: (provider) => providerSnapshotManager.resolveUsageLaunch(provider),
      isProviderActive: (provider, options) =>
        providerSnapshotManager.isProviderActiveForUsage(provider, options),
    },
    managedSources: new ManagedPluginSources(config.renHome, {
      registries: config.pluginRegistries,
      defaultUrl: config.pluginRegistryUrl,
    }),
    builtinPlugins: resolveBuiltinPluginLoader(dependencies),
    nativePlugins: renFeatures?.plugins,
    isReservedPluginId: renFeatures ? isNativeRenPluginId : undefined,
    settingsDirectory: path.join(config.renHome, "plugin-settings"),
    dataDirectory: path.join(config.renHome, "plugin-data"),
    onRequiredPluginFailure: ({ pluginId, reason }) => {
      const message = `Required plugin "${pluginId}" stopped unexpectedly (${reason}). Stopping daemon to fail closed. Fix the plugin, or clear the required flag with "ren-daemon plugin unrequire ${pluginId} --offline" or in config.json.`;
      logger.fatal({ pluginId, reason }, message);
      if (config.onLifecycleIntent) {
        config.onLifecycleIntent({
          type: "fatal",
          reason: message,
          keepTerminals: false,
        });
        return;
      }
      void stop({ keepTerminals: false }).catch((stopError) => {
        logger.error({ err: stopError }, "Failed to stop daemon after required plugin failure");
      });
    },
  });

  const managedProcesses = createBootstrapManagedProcessRegistry(config, logger);
  // Reconcile the helper-process ledger in the background so it never blocks the
  // daemon from coming up; terminating a live leftover can take a few seconds.
  // Best-effort, so a failure is logged here rather than crashing startup.
  void reconcileManagedProcessLedger(managedProcesses, logger).catch((error) => {
    logger.warn({ err: error }, "Failed to reconcile managed helper process ledger");
  });

  // Per-agent capability tokens authenticating local agent processes to the
  // Agent MCP endpoint (/_internal/mcp/agents). Random 256-bit tokens kept strictly in
  // memory and revoked on close, archive, delete, or daemon shutdown.
  const agentMcpTokens = new AgentMcpTokenRegistry();

  const listenTarget = parseListenString(splitListen(config.listen)[0]);

  const app = express();
  app.set("trust proxy", resolveExpressTrustProxySetting(config));
  daemonConfigStore.onFieldChange("trustedProxies", (value) => {
    app.set("trust proxy", value ?? ["loopback"]);
  });
  let boundListenTarget: ListenTarget | null = null;
  let loopbackAgentEndpoint: LoopbackAgentEndpoint | null = null;
  let workspaceRegistry: SqliteWorkspaceRegistry | null = null;
  const terminalManager = withTerminalCreateHook(
    await startWorkerTerminalManager({
      renHome: config.renHome,
      renVersion: daemonVersion,
      logger,
      eagerLaunch: !dependencies.lazyTerminalWorker,
    }),
    pluginRuntime,
  );

  const projectConfigStore = new ProjectConfigStore();
  const workspaceSetupRuntime = new WorkspaceSetupRuntime();
  const workspaceArchiveOperations = new WorkspaceArchiveOperations();
  let configuredHostnames = config.hostnames;
  daemonConfigStore.onFieldChange("hostnames", (value) => {
    configuredHostnames = value as HostnamesConfig | undefined;
  });
  let wsServer: VoiceAssistantWebSocketServer | null = null;

  // Host allowlist / DNS rebinding protection (vite-like semantics).
  // Validate the accepted connection so extra TCP listeners also enforce the allowlist.
  app.use((req, res, next) => {
    if (req.socket.localPort !== undefined) {
      const hostHeader = typeof req.headers.host === "string" ? req.headers.host : undefined;
      if (!isHostnameAllowed(hostHeader, configuredHostnames)) {
        res.status(403).json({ error: "Invalid Host header" });
        return;
      }
    }
    next();
  });

  // CORS - allow same-origin + configured origins
  const fixedAllowedOrigins = [
    // For TCP, add localhost variants
    ...(listenTarget.type === "tcp"
      ? [
          `http://${listenTarget.host}:${listenTarget.port}`,
          `http://localhost:${listenTarget.port}`,
          `http://127.0.0.1:${listenTarget.port}`,
        ]
      : []),
  ];
  const allowedOrigins = new Set([...config.corsAllowedOrigins, ...fixedAllowedOrigins]);
  daemonConfigStore.onFieldChange("cors.allowedOrigins", (value) => {
    allowedOrigins.clear();
    for (const origin of [...((value as string[] | undefined) ?? []), ...fixedAllowedOrigins]) {
      allowedOrigins.add(origin);
    }
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isDaemonOriginAllowed(origin, req.headers.host ?? null, allowedOrigins)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  let ownerListener: OwnerListener | null = null;
  const passwordStore = resolveDaemonPasswordStore(config.auth, (hash) =>
    daemonConfigStore.persistAuthPasswordHash(hash),
  );
  daemonConfigStore.attachPasswordOwner(passwordStore);
  const accessService = new AccessService({
    database,
    renHome: config.renHome,
    serverId,
    daemonPublicKeyB64: getAccessPublicKey(config.renHome),
    passwordStore,
    logger: logger.child({ module: "access" }),
  });
  const daemonAuth: ResolvedDaemonAuthConfig = {
    getPasswordHash: () => passwordStore.getPasswordHash(),
    verifyPassword: (token, options) => passwordStore.verify(token, options),
    managedByEnv: passwordStore.getStatus().managedByEnv,
    passwordStore,
    accessService,
    authorizeHttpWithPlugins: async ({ headers, remoteAddress, peer }) => {
      const sanitizedHeaders = sanitizeAccessHeaders(headers);
      const auth = await authenticateAndResolve({
        connection: {
          transport: "http",
          peer,
          ...(remoteAddress ? { remoteAddress } : {}),
          ...(typeof headers.host === "string" ? { host: headers.host } : {}),
          ...(typeof headers.origin === "string" ? { origin: headers.origin } : {}),
          ...(typeof headers["user-agent"] === "string"
            ? { userAgent: headers["user-agent"] }
            : {}),
          ...(sanitizedHeaders ? { headers: sanitizedHeaders } : {}),
        },
        authenticate: pluginRuntime.accessAuthenticators.authenticate,
        resolveIdentity: (identity) => accessService.resolvePluginAuthenticatedAccount(identity),
      });
      if (auth.kind === "abstain") return auth;
      if (auth.kind === "rejected") {
        return {
          kind: "rejected",
          status: auth.status,
          message: auth.message ?? auth.reason,
          ...(auth.action ? { action: auth.action } : {}),
        };
      }
      const accountId = auth.admission.accountId ?? auth.admission.principalId;
      return {
        kind: "admitted",
        accountId,
        permissions: auth.admission.permissions,
        ...(auth.admission.permissionCeiling !== undefined
          ? { permissionCeiling: auth.admission.permissionCeiling }
          : {}),
        ...(auth.admission.scope !== undefined ? { scope: auth.admission.scope } : {}),
        ...(auth.admission.expiresAt !== undefined ? { expiresAt: auth.admission.expiresAt } : {}),
        ...(auth.admission.sessionMetadata !== undefined
          ? { sessionMetadata: auth.admission.sessionMetadata }
          : {}),
      };
    },
    checkHttpAdmitWithPlugins: async ({
      accountId,
      authMethod,
      permissions,
      permissionCeiling,
      scope,
      expiresAt,
      sessionMetadata,
    }) => {
      const finalized = await runAccessAdmission({
        authMethod,
        transport: "http",
        originTransport: "direct",
        resumed: false,
        accountId,
        permissions: permissions ?? accessService.resolveAccount(accountId)?.permissions ?? [],
        permissionCeiling,
        scope,
        expiresAt,
        sessionMetadata,
        checkAccessAdmitBefore: (request, context) =>
          pluginRuntime.checkAccessAdmitBefore(request, context),
        resolveActorAccount: (id) => resolvePluginActorAccount(accessService, id),
        refresh: (params) => accessService.refreshAdmission(params),
      });
      if (!finalized || finalized.kind === "rejected") {
        return {
          allowed: false as const,
          message: finalized ? (finalized.message ?? finalized.reason) : "Access denied",
          ...(finalized?.action ? { action: finalized.action } : {}),
        };
      }
      return {
        allowed: true as const,
        ...(finalized.scope !== undefined ? { scope: finalized.scope } : {}),
      };
    },
  };
  app.use(
    createRequireBearerMiddleware(daemonAuth, (context) => {
      logger.warn(context, "Rejected HTTP request with invalid daemon password");
    }),
  );

  app.use(express.json());

  // Health check endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  app.get("/api/status", (_req, res) => {
    const passwordStatus = passwordStore.getStatus();
    res.json({
      status: "server_info",
      serverId,
      hostname: getHostName(),
      version: daemonVersion,
      renBuild,
      renBuiltAt,
      listen: formatListenTarget(boundListenTarget ?? listenTarget),
      passwordConfigured: passwordStatus.configured,
      passwordManagedByEnv: passwordStatus.managedByEnv,
    });
  });

  const httpServer = createHTTPServer(app);
  const listeners = createDaemonListeners({
    http: httpServer,
    listen: config.listen,
    overridden: isListenOverridden(config),
    getMain: () => boundListenTarget,
  });
  daemonConfigStore.attachListeners(listeners);

  const agentStorage = new AgentStorage(config.agentStoragePath, logger, { database });
  const projectRegistry = new FileBackedProjectRegistry(
    path.join(config.renHome, "projects", "projects.json"),
    logger,
  );
  workspaceRegistry = new SqliteWorkspaceRegistry({
    database,
    renHome: config.renHome,
    logger,
  });
  const github = createGitHubService();
  const forgeResolver = createForgeResolver({
    createService: (forge) => (forge === "github" ? github : createForgeService(forge)),
  });
  const workspaceGitService = new WorkspaceGitServiceImpl({
    logger,
    renHome: config.renHome,
    worktreesRoot: config.worktreesRoot,
    deps: {
      forgeResolver,
    },
  });
  const workspaceRuntimeStore = createWorkspaceRuntimeStore();
  connectWorkspaceGitToRuntimeStore(workspaceGitService, workspaceRuntimeStore);
  workspaceRegistry.subscribeToMutations(async (mutation) => {
    if (mutation.kind === "remove" && mutation.workspace) {
      const cwd = path.resolve(mutation.workspace.cwd);
      const workspaces = await workspaceRegistry.listActive();
      const hasActiveWorkspace = workspaces.some(
        (workspace) => !workspace.archivedAt && path.resolve(workspace.cwd) === cwd,
      );
      if (!hasActiveWorkspace) workspaceRuntimeStore.remove(cwd);
    }
    if (
      mutation.kind === "remove" ||
      mutation.kind === "archive" ||
      (mutation.kind === "upsert" && !mutation.workspace?.archivedAt)
    ) {
      notifyWorkspaceBackingChanged([mutation.workspaceId]);
    }
    if (mutation.kind === "archive" && mutation.workspace) {
      pluginRuntime.emit(
        "workspace.archive.after",
        {
          workspace: describeHookWorkspace(mutation.workspace),
        },
        mutation.caller,
      );
    }
  });
  const workspaceProvisioning = createWorkspaceProvisioningService({
    getArchivingAt: (id) => workspaceArchiveOperations.getArchivingAt(id),
    renHome: config.renHome,
    unarchiveWorkspaceAgents: (request) =>
      unarchiveWorkspaceAgents({
        ...request,
        agentStorage,
        unarchiveAgent: (id) => unarchiveAgentState(agentStorage, agentManager, id),
        sessionLogger: logger,
      }),
    lifecycle: pluginRuntime,
    serverId,
    projectRegistry,
    workspaceRegistry,
    workspaceGitService,
    isDirectory: async (target) => (await stat(target).catch(() => null))?.isDirectory() ?? false,
    projectConfigStore,
    logger,
  });
  const agentProviderRuntime = await createAgentProviderRuntime({
    renHome: config.renHome,
    database,
    logger,
    snapshotManager: {
      refreshTimeoutMs: config.providerCatalogRefreshTimeoutMs,
      runtimeSettings: config.agentProviderSettings,
      providerOverrides: config.providerOverrides,
      workspaceGitService,
      managedProcesses,
      extraClients: config.agentClients,
      backgroundRefresh: { intervalMs: PROVIDER_BACKGROUND_REFRESH_INTERVAL_MS },
    },
  });
  const providerSnapshotManager = agentProviderRuntime.snapshotManager;
  daemonConfigStore.onFieldChange("catalogRefreshTimeoutMs", (value) => {
    providerSnapshotManager.setRefreshTimeoutMs(typeof value === "number" ? value : undefined);
  });
  daemonConfigStore.onFieldChange("git.maxProcessesPerSecond", () => {
    const git = daemonConfigStore.get().git;
    if (git) configureGitProcessPolicy(git);
  });
  daemonConfigStore.onFieldChange("git.maxProcessConcurrency", () => {
    const git = daemonConfigStore.get().git;
    if (git) configureGitProcessPolicy(git);
  });
  const initialAgentManagerState = providerSnapshotManager.getAgentManagerProviderState();
  const handoffsDir = path.join(config.renHome, "handoffs");
  try {
    pruneExpiredHandoffBundles(handoffsDir);
  } catch (error) {
    logger.warn({ err: error, handoffsDir }, "Could not prune expired handoff bundles at startup");
  }
  const agentManager: AgentManager = new AgentManager({
    admitWork,
    pluginLifecycle: pluginRuntime,
    pluginSessions: pluginRuntime,
    clients: initialAgentManagerState.clients,
    providerDefinitions: initialAgentManagerState.providerDefinitions,
    registry: agentStorage,
    serverId,
    handoffsDir,
    timeline,
    launchCredentials: renFeatures?.launchCredentials,
    appendSystemPrompt: config.appendSystemPrompt,
    onWorkspaceStateMayHaveChanged: ({ cwd }) => {
      workspaceGitService.onWorkspaceStateMayHaveChanged(cwd);
    },
    clearWorkspaceParentLinks: (input) => clearWorkspaceParentLinks(workspaceRegistry, input),
    mcpTokenRegistry: agentMcpTokens,
    resolveRenToolPolicy: (provider) =>
      resolveRenToolPolicy(provider, daemonConfigStore.get().providers),
    resolveWorkspaceProjectResourceApproval: async (workspaceId, cwd) => {
      const workspace = await workspaceRegistry.get(workspaceId);
      return (
        workspace !== null &&
        workspace.archivedAt === null &&
        workspace.untrustedSource === undefined &&
        createRealpathAwarePathMatcher(workspace.cwd)(cwd)
      );
    },
    logger,
  });
  const agentProjector = new AgentProjector({
    agentManager,
    providerSnapshotManager,
  });
  const runningAgentCwdById = new Map<string, string>();
  const unsubscribeRunningAgentInvalidation = agentManager.subscribe((event) => {
    if (event.type === "agent_removed") {
      const previousCwd = runningAgentCwdById.get(event.agentId);
      runningAgentCwdById.delete(event.agentId);
      if (previousCwd) {
        workspaceGitService.markUnwatchedStateStale(previousCwd);
      }
      return;
    }
    if (event.type !== "agent_state" || event.agent.internal) {
      return;
    }
    const previousCwd = runningAgentCwdById.get(event.agent.id);
    if (event.agent.lifecycle === "running") {
      runningAgentCwdById.set(event.agent.id, event.agent.cwd);
      return;
    }
    if (previousCwd) {
      runningAgentCwdById.delete(event.agent.id);
      workspaceGitService.markUnwatchedStateStale(previousCwd);
    }
  });
  const syncPluginProviders = () => {
    agentManager.updateProviderRegistry(
      providerSnapshotManager.replacePluginProviders(pluginRuntime.getProviderRegistrations()),
    );
  };
  const forgetWhatCredentialsProduced = (providers: readonly AgentProvider[]) => {
    for (const provider of providers) agentManager.invalidateProviderAvailability(provider);
    pluginRuntime.invalidateUsageForProviders(providers);
  };
  const unsubscribeInstanceSecrets = providerSnapshotManager.onInstanceSecretsChanged(
    forgetWhatCredentialsProduced,
  );
  const unsubscribeAuthenticationProviders =
    pluginRuntime.authentication?.subscribe((sourceId) => {
      forgetWhatCredentialsProduced(
        providerSnapshotManager.invalidateAuthenticationSource(sourceId),
      );
    }) ?? (() => {});
  const unsubscribePluginProviders =
    pluginRuntime.subscribeProviderRegistrations(syncPluginProviders);
  const unsubscribeObservedUsage = agentManager.onUsageObserved((agentId, observation) =>
    pluginRuntime.observeUsage(agentId, observation),
  );

  await agentStorage.initialize();
  await prepareStartup(agentStorage);
  logger.info({ elapsed: elapsed() }, "Agent storage initialized");
  await Promise.all([projectRegistry.initialize(), workspaceRegistry.initialize()]);
  await pinWorktreeBranchIdentities({ workspaceRegistry, logger });
  await cleanupOrphanedBackgroundWorkspaces({ workspaceRegistry, agentStorage, logger });
  logger.info({ elapsed: elapsed() }, "Workspace registries initialized");
  const workspaceReconciliation = new WorkspaceReconciliationService({
    serverId,
    renHome: config.renHome,
    projectRegistry,
    workspaceRegistry,
    logger,
    workspaceGitService: dependencies.reconciliationCheckouts ?? workspaceGitService,
    onProjectUpdate: (update) => wsServer?.publishProjectUpdate(update),
    onWorkspacesChanged: async (workspaceIds) => {
      notifyWorkspaceBackingChanged(workspaceIds);
      await fanOutReconciledWorkspaceUpdates({
        sessions: wsServer?.listSessions() ?? [],
        workspaceIds,
        logger,
      });
    },
  });
  // Its pass runs Git in project directories and writes the registries, so both teardown paths
  // wait for it before they close the database and hand those directories back.
  let reconciliationDisposal: Promise<void> | null = null;
  const disposeWorkspaceReconciliation = () =>
    (reconciliationDisposal ??= withTimeout({
      promise: workspaceReconciliation.dispose(),
      timeoutMs: AGENT_CLOSE_TIMEOUT_MS,
      label: "finish workspace reconciliation",
    }).catch((error) =>
      logger.warn({ err: error }, "Workspace reconciliation did not finish before shutdown"),
    ));
  await workspaceReconciliation.start();
  void workspaceReconciliation.reconcileNow().catch((error) => {
    logger.warn({ err: error }, "Initial workspace reconciliation failed");
  });
  const checkoutDiffManager = new CheckoutDiffManager({
    logger,
    workspaceGitService,
    workspaceRuntimeStore,
  });
  const archiveWorkspaceRecordExternal = async (
    workspaceId: string,
    archivedAt?: string,
  ) => {
    await archivePersistedWorkspaceRecord({
      workspaceId,
      workspaceRegistry,
      archivedAt,
    });
  };
  const ensureWorkspaceForCreateExternal = async (
    cwd: string,
    firstAgentContext?: FirstAgentContext,
    context?: { background?: boolean; callerWorkspaceId?: string },
  ): Promise<string> => {
    const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
      cwd,
      resolveFirstAgentPromptTitle(firstAgentContext),
      undefined,
      context,
    );
    if (firstAgentContext && !workspace.background) {
      workspaceAutoName.scheduleForDirectory({
        workspaceId: workspace.workspaceId,
        cwd: workspace.cwd,
        firstAgentContext,
      });
    }
    return workspace.workspaceId;
  };
  const listActiveWorkspacesExternal = async (): Promise<ActiveWorkspaceRef[]> => {
    const workspaces = await workspaceRegistry.listActive();
    return workspaces
      .filter((workspace) => !workspace.archivedAt)
      .map((workspace) => ({
        workspaceId: workspace.workspaceId,
        cwd: workspace.cwd,
        kind: workspace.kind,
        worktreeRoot: workspace.worktreeRoot,
        isRenOwnedWorktree: workspace.isRenOwnedWorktree,
        isRenOwnedDirectory: workspace.isRenOwnedDirectory,
        mainRepoRoot: workspace.mainRepoRoot,
        worktreeManagerPluginId: workspace.worktreeManagerPluginId,
        untrustedSource: workspace.untrustedSource,
      }));
  };
  const markWorkspaceArchiving = (workspaceIds: Iterable<string>, archivingAt: string) =>
    workspaceArchiveOperations.markArchiving(workspaceIds, archivingAt);
  const clearWorkspaceArchiving = (workspaceIds: Iterable<string>) =>
    workspaceArchiveOperations.clearArchiving(workspaceIds);
  const emitWorkspaceUpdatesExternal = async (workspaceIds: Iterable<string>) => {
    if (wsServer) await wsServer.publishWorkspaceUpdates(workspaceIds);
    else notifyWorkspaceBackingChanged(workspaceIds);
  };
  const ensureWorkspaceForCreateAndBroadcastExternal = async (
    cwd: string,
    firstAgentContext?: FirstAgentContext,
    context?: { background?: boolean; callerWorkspaceId?: string },
  ): Promise<string> => {
    const workspaceId = await ensureWorkspaceForCreateExternal(cwd, firstAgentContext, context);
    await emitWorkspaceUpdatesExternal([workspaceId]);
    return workspaceId;
  };
  const emitWorkspaceUpdateForCwdExternal = async (cwd: string) => {
    const workspaceIds = workspaceIdsOnCheckout(await workspaceRegistry.listActive(), cwd);
    await emitWorkspaceUpdatesExternal(workspaceIds);
  };
  const emitExternalSessionMessage = (message: SessionOutboundMessage) => {
    wsServer?.broadcast(wrapSessionMessage(message));
  };
  const workspaceAutoName = new WorkspaceAutoName({
    agentManager,
    workspaceRegistry,
    workspaceGitService,
    projectConfigStore,
    providerSnapshotManager,
    readDaemonConfig: () => ({ metadataGeneration: daemonConfigStore.get().metadataGeneration }),
    gitMutation: createGitMutationService({
      workspaceGitService,
      logger,
    }),
    emitWorkspaceUpdateForCwd: emitWorkspaceUpdateForCwdExternal,
    emitWorkspaceUpdateForWorkspaceId: async (workspaceId) => {
      await emitWorkspaceUpdatesExternal([workspaceId]);
    },
    logger,
  });

  // Every daemon and session archive caller builds its WorkspaceArchive here, so plugin
  // `workspace.archive.before` checks apply to the app, CLI, MCP, schedules and auto-archive alike.
  const pluginWorkspaceArchiveCheck = createPluginWorkspaceArchiveCheck({
    plugins: pluginRuntime,
    getWorkspace: (workspaceIdToCheck) => workspaceRegistry.get(workspaceIdToCheck),
  });
  const workspaceArchiveFactory: WorkspaceArchiveFactory = (archiveDeps) =>
    createWorkspaceArchive(archiveDeps, { extraChecks: [pluginWorkspaceArchiveCheck] });
  const buildDaemonWorkspaceArchiveDependencies = (
    overrides: Partial<ArchiveDependencies> = {},
  ): ArchiveDependencies => ({
    lifecycle: pluginRuntime,
    renHome: config.renHome,
    renWorktreesBaseRoot: config.worktreesRoot,
    worktreeManagers: pluginRuntime,
    workspaceArchiveOperations,
    github,
    workspaceGitService,
    projectConfigStore,
    agentManager,
    agentStorage,
    listActiveWorkspaces: listActiveWorkspacesExternal,
    getWorkspace: (workspaceIdToGet) => workspaceRegistry.get(workspaceIdToGet),
    archiveWorkspaceRecord: (workspaceIdToArchive, archivedAt) =>
      archiveWorkspaceRecordExternal(workspaceIdToArchive, archivedAt),
    emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
    markWorkspaceArchiving,
    clearWorkspaceArchiving,
    killTerminalsForWorkspace: (workspaceIdToKill) =>
      killTerminalsForWorkspace(
        { terminalManager, sessionLogger: overrides.sessionLogger ?? logger },
        workspaceIdToKill,
      ),
    stopWorkspaceSetup: (workspaceIdToStop) => workspaceSetupRuntime.stop(workspaceIdToStop),
    assertWorkspaceAutomationAllowed: (guardedWorkspaceId) =>
      assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, guardedWorkspaceId),
    isCheckoutUntrusted: (checkoutPath) => isCheckoutUntrusted(workspaceRegistry, checkoutPath),
    sessionLogger: logger,
    ...overrides,
  });
  const createDaemonWorkspaceArchive = (
    overrides?: Partial<ArchiveDependencies>,
  ): WorkspaceArchive =>
    workspaceArchiveFactory(buildDaemonWorkspaceArchiveDependencies(overrides));

  const mainCheckoutAutoUpdate = createMainCheckoutAutoUpdate({
    logger,
    isEnabled: () => resolveRenConfig(daemonConfigStore.get().ren).mainCheckoutAutoUpdate.enabled,
    listProjects: () => projectRegistry.list(),
    resolveDefaultBaseBranch: (input) => workspaceProvisioning.resolveDefaultBaseBranch(input),
    listAgents: () => agentManager.listAgents({ includeInternal: true }),
    onUpdated: (rootPath) => workspaceGitService.onWorkspaceStateMayHaveChanged(rootPath),
  });
  workspaceGitService.onRepoFetched(({ gitCommonDir }) => {
    void mainCheckoutAutoUpdate.afterFetch(gitCommonDir);
  });
  const unsubscribeMainCheckoutAutoUpdate = subscribeMainCheckoutAutoUpdate(
    agentManager,
    mainCheckoutAutoUpdate,
    logger,
  );

  const createRenWorktreeForTools = async (
    input: Parameters<typeof createRenWorktreeWorkflow>[1],
  ) => {
    return createRenWorktreeWorkflow(
      {
        lifecycle: pluginRuntime,
        renHome: config.renHome,
        worktreesRoot: config.worktreesRoot,
        createRenWorktree: async (workflowInput) => {
          return createRegisteredRenWorktree(workflowInput, {
            lifecycle: pluginRuntime,
            worktreeManagers: pluginRuntime,
            github,
            workspaceGitService,
            workspaceProvisioning,
          });
        },
        warmWorkspaceGitData: async (workspace) => {
          await Promise.all(
            wsServer
              ?.listSessions()
              .map((session) => session.warmWorkspaceGitDataForWorkspace(workspace)) ?? [],
          );
        },
        autoNameWorkspaceBranchForFirstAgent: (autoNameInput) =>
          workspaceAutoName.scheduleForWorktree(autoNameInput),
        emitWorkspaceUpdateForWorkspaceId: async (workspaceId) => {
          await emitWorkspaceUpdatesExternal([workspaceId]);
        },
        cacheWorkspaceSetupSnapshot: () => {},
        startWorkspaceSetup: (workspaceId, operation) =>
          workspaceSetupRuntime.start(workspaceId, operation),
        assertWorkspaceAutomationAllowed: (guardedWorkspaceId) =>
          assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, guardedWorkspaceId),
        emit: emitExternalSessionMessage,
        sessionLogger: logger,
        terminalManager,
        projectConfigStore,
      },
      input,
    );
  };

  const createAgentCommandDependencies: CreateAgentCommandDependencies = {
    agentManager,
    agentStorage,
    logger,
    renHome: config.renHome,
    worktreesRoot: config.worktreesRoot,
    terminalManager,
    providerSnapshotManager,
    createRenWorktree: createRenWorktreeForTools,
    ensureWorkspaceForCreate: ensureWorkspaceForCreateAndBroadcastExternal,
  };
  const createAgent = (input: Parameters<typeof createAgentCommand>[1]) =>
    createAgentCommand(createAgentCommandDependencies, input);
  const singletonAgents = createSingletonAgentCoordinator({ agentManager, agentStorage });
  const createScheduleLocalWorkspaceExternal = async (input: {
    cwd: string;
    firstAgentContext: FirstAgentContext;
    caller?: DaemonCaller;
  }) => {
    const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
      input.cwd,
      resolveFirstAgentPromptTitle(input.firstAgentContext),
      undefined,
      { inheritWorktreeProject: true, ...(input.caller ? { caller: input.caller } : {}) },
    );
    workspaceAutoName.scheduleForDirectory({
      workspaceId: workspace.workspaceId,
      cwd: workspace.cwd,
      firstAgentContext: input.firstAgentContext,
    });
    await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
    return workspace;
  };
  const createScheduleRenWorktreeExternal = async (input: {
    cwd: string;
    firstAgentContext: FirstAgentContext;
    caller?: DaemonCaller;
  }) => {
    const result = await createRenWorktreeForTools({
      cwd: input.cwd,
      firstAgentContext: input.firstAgentContext,
      ...(input.caller ? { caller: input.caller } : {}),
    });
    await emitWorkspaceUpdatesExternal([result.workspace.workspaceId]);
    return result;
  };
  const archiveScheduleWorkspaceExternal = async (workspaceId: string) => {
    const result = await createDaemonWorkspaceArchive().archive({
      scope: { kind: "workspace", workspaceId },
      requestId: "schedule-run-finish",
    });
    if (result.status === "blocked") {
      logger.warn(
        { workspaceId, warnings: result.warnings },
        "Scheduled run workspace stayed active because archive checks returned warnings",
      );
    }
  };
  const scheduleService = new ScheduleService({
    admitWork,
    renHome: config.renHome,
    logger,
    agentManager,
    agentStorage,
    createAgent,
    createDirectoryWorkspace: createScheduleLocalWorkspaceExternal,
    createRenWorktreeWorkspace: createScheduleRenWorktreeExternal,
    archiveWorkspace: archiveScheduleWorkspaceExternal,
  });
  // Only occurrences before recovery count as downtime. Later slots wait for plugin startup.
  await scheduleService.recover();

  agentManager.setArchivedQueueBoundary({
    pendingIds: (agentId) => wsServer?.agentMessages.pendingMessageIds(agentId) ?? [],
    pendingSources: (agentId) => wsServer?.agentMessages.pendingMessageSources(agentId) ?? [],
    clearArchived: async (agentId, options) => {
      if (!wsServer) return { cleared: false, unclearedIds: [] };
      try {
        await wsServer.agentMessages.clearRecipient(agentId, "archived", options);
        return { cleared: true };
      } catch (err) {
        logger.warn({ err, agentId }, "Could not clear archived agent's queue");
        return {
          cleared: false,
          unclearedIds: wsServer.agentMessages.unclearedMessageIds(agentId),
        };
      }
    },
  });

  const agentSubscriptions = createAgentSubscriptions({
    store: createSqliteAgentSubscriptionStore(database),
    serverId,
    logger,
    messages: () => {
      if (!wsServer) throw new Error("Daemon is not accepting agent messages");
      return wsServer.agentMessages;
    },
    callerIsActive: async (agentId) => {
      const record = await agentStorage.get(agentId);
      return record ? !record.archivedAt : Boolean(agentManager.getAgent(agentId));
    },
    ...createSubscriptionObservation({
      agentManager,
      agentStorage,
      agentProjector,
      serverId,
      logger,
      holdPermissionNotices: () => pluginRuntime.hasHook("agent.permission.before"),
      messages: () => {
        if (!wsServer) throw new Error("Daemon is not accepting agent messages");
        return wsServer.agentMessages;
      },
      hosts: toolHosts,
    }),
  });

  agentManager.setAwaitedAgents(agentSubscriptions);
  agentManager.setAgentDetachedCallback(async (agentId) => {
    await agentSubscriptions
      .onAgentDetached(agentId)
      .catch((err) =>
        logger.warn({ err, agentId }, "Could not remove parent-bound subscriptions on detach"),
      );
  });

  agentManager.setAgentArchivedCallback(async (agentId, context) => {
    wsServer?.agentQueue.evict({ agentId });
    await agentSubscriptions
      .onAgentClosed({
        agentId,
        reason: "archived",
        actorAgentId: context?.actorAgentId,
        title: context?.title,
        wasActive: context?.wasActive ?? false,
        hasQueuedMessageFrom: context?.hasQueuedMessageFrom,
      })
      .catch((err) =>
        logger.warn({ err, agentId }, "Could not update agent subscriptions on archive"),
      );
    try {
      await scheduleService.completeForAgent(agentId);
    } catch (error) {
      logger.warn({ err: error, agentId }, "Failed to complete schedules for archived agent");
    }
  });
  logger.info({ elapsed: elapsed() }, "Schedule service recovered");
  logger.info({ elapsed: elapsed() }, "Loading persisted agent registry");
  // Startup loads persisted agent history once before restoring the registry.
  const persistedRecordCount = await agentStorage.countAll();
  logger.info(
    { elapsed: elapsed() },
    `Agent registry loaded (${persistedRecordCount} record${persistedRecordCount === 1 ? "" : "s"}); agents will initialize on demand`,
  );
  logger.info({ elapsed: elapsed() }, "Preparing MCP runtime");

  /** A deleted agent's queue and subscriptions go with it, awaited before delete teardown releases its guard. */
  function connectAgentMessageLifecycle(
    agentMessages: AgentMessageDelivery,
    agentQueue: AgentQueueBackend,
  ): void {
    agentManager.setAgentRemovedCallback(async (agentId, context) => {
      await agentMessages
        .clearRecipient(
          agentId,
          "deleted",
          context?.title !== undefined ? { recipientTitle: context.title } : undefined,
        )
        .catch((err) => logger.warn({ err, agentId }, "Could not clear deleted agent's queue"));
      await agentSubscriptions
        .onAgentClosed({
          agentId,
          reason: "deleted",
          title: context?.title,
          wasActive: context?.wasActive ?? false,
          hasQueuedMessageFrom: context?.hasQueuedMessageFrom,
        })
        .catch((err) =>
          logger.warn({ err, agentId }, "Could not update agent subscriptions on delete"),
        );
      agentQueue.evict({ agentId });
    });
    agentMessages.onWithdrawn(
      ({ recipientId, recipientTitle, id, reason, source, actorAgentId, alreadyAnnounced }) => {
        if (reason === "withdrawn" || alreadyAnnounced) return;
        return agentSubscriptions.onQueuedMessageDropped({
          recipientId,
          ...(recipientTitle !== undefined ? { title: recipientTitle } : {}),
          messageId: id,
          reason,
          source,
          actorAgentId,
        });
      },
    );
  }

  const idleRuntimeCleanup = createIdleRuntimeCleanup({
    enabled: daemonConfigStore.get().idleRuntimeCleanup !== false,
    runtimes: () => agentManager.getRuntimeCleanupCandidates(),
    isProtected: (agentId) =>
      agentSubscriptions.hasPendingForCaller(agentId) ||
      (wsServer?.agentMessages.hasPending(agentId) ?? false),
    logger,
  });

  const stateDir = renStateDir();
  const ownsStateDir = renFeatures !== null && daemonOwnsStateDir(config.renHome, stateDir);
  const stateGc = createStateGc({
    database,
    renHome: config.renHome,
    handoffsDir,
    ...(renFeatures
      ? {
          visualsDir: resolveVisualsDirForHome(config.renHome, stateDir),
          workflowFiles: renFeatures.workflowFiles,
          ...(ownsStateDir
            ? {
                pruneSwarms: renFeatures.pruneSwarms,
                pruneWorkflows: renFeatures.pruneWorkflows,
              }
            : {}),
        }
      : {}),
    logger,
  });

  const unsubscribeIdleRuntimeCleanup = connectIdleRuntimeCleanupConfig(
    daemonConfigStore,
    idleRuntimeCleanup,
  );

  const resolveCallerToolPolicy = (runtime: RenToolRuntimeContext) =>
    runtime.renToolPolicy ??
    (runtime.callerAgentId ? agentManager.getRenToolPolicy(runtime.callerAgentId) : undefined);

  const createAgentToolHostDependencies = (
    runtime: RenToolRuntimeContext,
  ): RenToolHostDependencies => ({
    agentSubscriptions: () => agentSubscriptions,
    agentMessages: () => {
      if (!wsServer) throw new Error("Daemon is not accepting agent messages");
      return wsServer.agentMessages;
    },
    serverId,
    hosts: toolHosts,
    agentManager,
    agentStorage,
    terminalManager,
    scheduleService,
    providerSnapshotManager,
    daemonConfigStore,
    resolveTargetUsageReports: targetUsageResolver(
      providerSnapshotManager,
      pluginRuntime.resolveTargetUsageReports.bind(pluginRuntime),
      logger,
    ),
    github,
    workspaceGitService,
    projectConfigStore,
    worktreeManagers: pluginRuntime,
    workspaceArchiveOperations,
    createWorkspaceArchive: createDaemonWorkspaceArchive,
    assertWorkspaceAutomationAllowed: (guardedWorkspaceId) =>
      assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, guardedWorkspaceId),
    isCheckoutUntrusted: (checkoutPath) => isCheckoutUntrusted(workspaceRegistry, checkoutPath),
    listActiveWorkspaces: listActiveWorkspacesExternal,
    archiveWorkspaceRecord: (workspaceId, archivedAt) =>
      archiveWorkspaceRecordExternal(workspaceId, archivedAt),
    lifecycle: pluginRuntime,
    emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
    workspaceRegistry,
    projectRegistry,
    workspaceRuntimeStore,
    getArchivingAt: (workspaceId) => workspaceArchiveOperations.getArchivingAt(workspaceId),
    createDirectoryWorkspace: async (cwd, title, projectId, context) => {
      const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
        cwd,
        title,
        projectId,
        context,
      );
      await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
      return workspace;
    },
    reuseDirectoryWorkspace: async (input) => {
      const result = await reuseOrCreateDirectoryWorkspace(
        {
          workspaceRegistry,
          workspaceGitService,
          workspaceArchiveOperations,
          workspaceProvisioning,
          renHome: config.renHome,
          worktreesRoot: config.worktreesRoot,
        },
        input,
      );
      if (!result.reused) {
        await emitWorkspaceUpdatesExternal([result.workspace.workspaceId]);
      }
      return result;
    },
    singletonAgents,
    createManagedDirectoryWorkspace: async (input) => {
      const workspace = await workspaceProvisioning.createWorkspaceForManagedDirectory(input);
      await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
      return workspace;
    },
    markWorkspaceArchiving,
    clearWorkspaceArchiving,
    ensureWorkspaceForCreate: createAgentCommandDependencies.ensureWorkspaceForCreate,
    createRenWorktree: createAgentCommandDependencies.createRenWorktree,
    toolsConfig: getCurrentToolsConfig(),
    renToolPolicy: resolveCallerToolPolicy(runtime),
    workflowWorker: runtime.callerAgentId
      ? renFeatures?.isWorkflowWorker(runtime.callerAgentId)
      : false,
    renTools: renFeatures?.tools({
      agentId: runtime.callerAgentId,
      policy: resolveCallerToolPolicy(runtime),
    }),
    renHome: config.renHome,
    worktreesRoot: config.worktreesRoot,
    callerAgentId: runtime.callerAgentId,
    logger,
  });
  const createAgentToolCatalog = (runtime: RenToolRuntimeContext) =>
    createRenToolCatalog(createAgentToolHostDependencies(runtime));
  const getCurrentToolsConfig = () => resolveDaemonTools(daemonConfigStore.get().tools);
  let mcpEnabled = config.mcpEnabled ?? true;
  const setAgentProviderToolsEnabled = (enabled: boolean) => {
    agentProviderRuntime.setRenToolCatalogFactory(
      enabled ? () => createRenAgentToolManifest(createAgentToolHostDependencies({})) : null,
    );
  };
  agentManager.setRenToolCatalogFactory(createAgentToolCatalog);
  const initialTools = getCurrentToolsConfig();
  const initialInject = mcpEnabled && initialTools.enabled;
  agentManager.setRenToolsEnabled(initialInject);
  setAgentProviderToolsEnabled(initialInject);

  {
    const agentMcpRoute = "/_internal/mcp/agents";

    // Stateless serving: createMcpHandler builds a fresh server per request and
    // serves both protocol eras — modern 2026-07-28 (per-request envelope) and
    // 2025-era clients through its stateless legacy fallback. No per-session
    // state is retained between requests, matching the previous
    // `sessionIdGenerator: undefined` transport.
    const createAgentMcpSession = async (callerAgentId?: string) => {
      if (callerAgentId) {
        await agentManager.refreshPluginTools(callerAgentId);
      }
      const agentMcpServer = await createAgentMcpServer(
        createAgentToolHostDependencies({
          callerAgentId,
          renToolPolicy: callerAgentId
            ? agentManager.getRenToolPolicy(callerAgentId)
            : undefined,
        }),
      );

      const handler = createMcpHandler(() => agentMcpServer, {
        legacy: "stateless",
        onerror: (err: Error) => {
          logger.error({ err }, "Agent MCP transport error");
        },
      });
      return { handler };
    };

    const parseQueryCallerAgentId = (raw: unknown): string | undefined => {
      if (typeof raw === "string") return raw;
      if (Array.isArray(raw)) {
        const strings = raw.filter((value): value is string => typeof value === "string");
        if (strings.length === 0) return undefined;
        return new Set(strings).size === 1 ? strings[0] : strings.join(",");
      }
      return undefined;
    };

    const runAgentMcpRequest = async (
      req: express.Request,
      res: express.Response,
    ): Promise<void> => {
      // Authenticate before inspecting endpoint enablement so
      // unauthenticated requests cannot probe daemon state or drop credentials
      // to become owner callers.
      const caller = await resolveAgentMcpCaller({
        authorizationHeader: req.header("authorization"),
        queryCallerAgentId: parseQueryCallerAgentId(req.query.callerAgentId),
        resolveAgentToken: (token) => agentMcpTokens.resolve(token),
        localIpc: isOwnerSocket(req.socket),
        sourceKey: passwordSourceKeyForHttpRequest(req),
        accessService,
      });
      if (caller.kind === "unauthorized") {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      if (caller.kind === "forbidden") {
        res.status(403).json({ error: caller.reason });
        return;
      }
      if (caller.kind === "throttled") {
        res.status(429).json({ error: "Too many authentication attempts" });
        return;
      }
      if (caller.kind === "agent" && !agentManager.isAgentMcpCallerActive(caller.agentId)) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const callerAgentId = caller.kind === "agent" ? caller.agentId : caller.callerAgentId;
      if (!mcpEnabled) {
        res.status(404).json({ error: "Agent MCP endpoint disabled" });
        return;
      }
      if (config.mcpDebug) {
        logger.debug(
          {
            method: req.method,
            url: req.originalUrl,
            sessionId: req.header("mcp-session-id"),
            authorization: req.header("authorization") ? MCP_DEBUG_SECRET : undefined,
            body: describeMcpDebugPayload(req.body),
          },
          "Agent MCP request",
        );
      }
      try {
        // Stateless: GET (standalone SSE) and DELETE (session termination) have no
        // meaning without sessions. The MCP client tolerates 405 on the GET stream
        // and never issues a DELETE because it is never handed a session id.
        if (req.method !== "POST") {
          res.status(405).json({
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message: "Method not allowed",
            },
            id: null,
          });
          return;
        }
        const { handler } = await createAgentMcpSession(callerAgentId);
        try {
          // express.json() already consumed the stream, so hand the parsed body over.
          await toNodeHandler(handler)(
            req as unknown as IncomingMessage,
            res as unknown as ServerResponse,
            req.body,
          );
        } finally {
          await handler.close();
        }
      } catch (err) {
        logger.error({ err }, "Failed to handle Agent MCP request");
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message: "Internal MCP server error",
            },
            id: null,
          });
        }
      }
    };

    const handleAgentMcpRequest: express.RequestHandler = (req, res) => {
      void runAgentMcpRequest(req, res);
    };

    app.post(agentMcpRoute, handleAgentMcpRequest);
    app.get(agentMcpRoute, handleAgentMcpRequest);
    app.delete(agentMcpRoute, handleAgentMcpRequest);
    logger.info({ route: agentMcpRoute, enabled: mcpEnabled }, "Agent MCP route mounted");

    loopbackAgentEndpoint = createLoopbackAgentEndpoint({ handleAgentMcpRequest });
  }

  logger.info({ elapsed: elapsed() }, "Bootstrap complete, ready to start listening");

  const start = async () => {
    let mainStarted = false;
    try {
      const startOwner = dependencies.startOwnerListener ?? startOwnerListener;
      const ownerIsSoleListener =
        listenTarget.type === "socket" && isUnixOwnerEndpoint(config.renHome, listenTarget.path);
      try {
        ownerListener = await startOwner(config.renHome, httpServer);
      } catch (error) {
        if (ownerIsSoleListener) {
          throw error;
        }
        logger.warn(
          { err: error },
          "Failed to start local owner IPC listener; continuing without local owner IPC",
        );
        ownerListener = null;
      }
      if (!ownerListener && ownerIsSoleListener) {
        throw new Error(
          "Local owner IPC listener is unavailable and no network listener is configured",
        );
      }

      const sharedEndpoint =
        listenTarget.type === "socket" &&
        ownerListener !== null &&
        path.resolve(listenTarget.path) === path.resolve(ownerListener.endpoint);
      if (listenTarget.type === "socket" && !sharedEndpoint) {
        await removeStaleUnixSocket(listenTarget.path);
      }
      // Start main HTTP server
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          httpServer.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          httpServer.off("error", onError);
          mainStarted = true;
          const logAndResolve = async () => {
            boundListenTarget = resolveBoundListenTarget(listenTarget, httpServer);
            if (!loopbackAgentEndpoint) {
              throw new Error("Loopback agent endpoint was not initialized");
            }
            const startedAgentEndpoint = await loopbackAgentEndpoint.start(boundListenTarget);
            if (startedAgentEndpoint.dedicated) {
              logger.info(
                {
                  host: startedAgentEndpoint.target.host,
                  port: startedAgentEndpoint.target.port,
                  elapsed: elapsed(),
                },
                `Internal loopback agent endpoint listening on http://${startedAgentEndpoint.target.host}:${startedAgentEndpoint.target.port}`,
              );
            }
            const mcpBaseUrl = loopbackAgentEndpoint.getMcpBaseUrl();
            agentManager.setMcpBaseUrl(mcpBaseUrl);
            const syncAgentToolsState = () => {
              const currentTools = getCurrentToolsConfig();
              const inject = mcpEnabled && currentTools.enabled;
              agentManager.setRenToolsEnabled(inject);
              setAgentProviderToolsEnabled(inject);
            };
            syncAgentToolsState();
            daemonConfigStore.onFieldChange("mcp.enabled", (value) => {
              mcpEnabled = value !== false;
              syncAgentToolsState();
            });
            daemonConfigStore.onFieldChange("tools", () => {
              syncAgentToolsState();
            });
            daemonConfigStore.onFieldChange("appendSystemPrompt", (value) => {
              agentManager.setAppendSystemPrompt(typeof value === "string" ? value : "");
            });
            if (boundListenTarget.type === "tcp") {
              logger.info(
                {
                  host: boundListenTarget.host,
                  port: boundListenTarget.port,
                  authRequired: !!config.auth?.password,
                  elapsed: elapsed(),
                },
                `Server listening on http://${boundListenTarget.host}:${boundListenTarget.port}`,
              );
            } else {
              logger.info(
                {
                  path: boundListenTarget.path,
                  authRequired: !!config.auth?.password,
                  elapsed: elapsed(),
                },
                `Server listening on ${boundListenTarget.path}`,
              );
            }
            if (config.auth?.password) {
              logger.info("Daemon password authentication enabled");
            }

            wsServer = new VoiceAssistantWebSocketServer(
              httpServer,
              logger,
              serverId,
              agentManager,
              agentStorage,
              config.renHome,
              daemonConfigStore,
              mcpBaseUrl,
              {
                getAllowedOrigins: () => allowedOrigins,
                getHostnames: () => configuredHostnames,
                startPaused: true,
                projectConfigStore,
                mainCheckoutAutoUpdate,
                onWorkspaceBackingChanged: notifyWorkspaceBackingChanged,
                sidebar: renFeatures?.sidebar,
                database,
              },
              workspaceAutoName,
              workspaceRuntimeStore,
              daemonAuth,
              speechService,
              terminalManager,
              {
                finalTimeoutMs: config.dictationFinalTimeoutMs,
              },
              daemonVersion,
              (intent) => {
                try {
                  config.onLifecycleIntent?.(intent);
                } catch (error) {
                  logger.error({ err: error, intent }, "Failed to handle daemon lifecycle intent");
                }
              },
              projectRegistry,
              workspaceRegistry,
              scheduleService,
              checkoutDiffManager,
              undefined,
              workspaceGitService,
              github,
              providerSnapshotManager,
              {
                listen: formatListenTarget(boundListenTarget ?? listenTarget),
                getListenStatus: listeners.refreshStatus,
                isTailscaleEndpoint: listeners.isTailscaleEndpoint,
                worktreesRoot: config.worktreesRoot,
              },
              workspaceSetupRuntime,
              pluginRuntime,
              workspaceArchiveOperations,
              agentMessageQueueStore,
              workspaceArchiveFactory,
              singletonAgents,
            );
            await wsServer.initializeReceiptStores();
            pluginRuntime.bindRenSessionHost(wsServer);
            await pluginRuntime.start();
            // Scheduled runs open agents, so dispatch waits until plugins have started.
            await scheduleService.start();
            providerSnapshotManager.settlePluginProviders();
            connectAgentMessageLifecycle(wsServer.agentMessages, wsServer.agentQueue);
            // Queues are restored before anything can prompt an agent or observe it as finished.
            await wsServer.agentMessages.start();
            // Restore PR watches before subscriptions evaluate whether targets have settled.
            await renFeatures?.prWatchesRestored();
            await agentSubscriptions.start();
            await listeners.apply(config.listen);
            wsServer.beginAcceptingConnections();
            stateGc.start();
          };

          logAndResolve().then(resolve, reject);
        };
        if (sharedEndpoint) {
          onListening();
          return;
        }
        httpServer.once("error", onError);
        httpServer.once("listening", onListening);

        if (listenTarget.type === "tcp") {
          httpServer.listen(listenTarget.port, listenTarget.host);
        } else {
          httpServer.listen(listenTarget.path);
        }
      });

      // Start speech service after listening so synchronous Sherpa native
      // model loading doesn't block the server from accepting connections.
      speechService.start();
    } catch (error) {
      stateGc.stop();
      await disposeWorkspaceReconciliation();
      await scheduleService.stop().catch(() => undefined);
      agentMcpTokens.clear();
      await ownerListener?.close().catch(() => undefined);
      ownerListener = null;
      unsubscribeAuthenticationProviders();
      unsubscribeInstanceSecrets();
      unsubscribePluginProviders();
      unsubscribeObservedUsage();
      unsubscribeRunningAgentInvalidation();
      runningAgentCwdById.clear();
      unsubscribeMainCheckoutAutoUpdate();
      await pluginRuntime.stopAllPlugins().catch(() => undefined);
      await agentProviderRuntime.shutdown().catch(() => undefined);
      await listeners.stop();
      await loopbackAgentEndpoint?.stop().catch(() => undefined);
      if (mainStarted) {
        httpServer.closeAllConnections();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
      await wsServer?.agentMessages.close().catch(() => undefined);
      wsServer?.closeReceiptStores();
      try {
        await timeline.close();
        database.close();
      } finally {
        await releaseProcessLauncher().catch(() => undefined);
      }
      throw error;
    }
  };

  const stop = async (options?: { keepTerminals?: boolean }) => {
    try {
      const keepTerminals = options?.keepTerminals === true;
      let terminalShutdownError: unknown = null;
      agentMcpTokens.clear();
      // Stop tracking plugin provider registrations before anything tears plugins
      // down, so plugin shutdown cannot withdraw a provider from under an agent
      // that is still open. Plugins themselves are stopped once every session
      // they serve has been closed, further down.
      unsubscribeAuthenticationProviders();
      unsubscribeInstanceSecrets();
      unsubscribePluginProviders();
      unsubscribeObservedUsage();
      unsubscribeRunningAgentInvalidation();
      runningAgentCwdById.clear();
      unsubscribeMainCheckoutAutoUpdate();
      // Starts no more Git work from here on; the pass under way is awaited below.
      void disposeWorkspaceReconciliation();
      stateGc.stop();
      unsubscribeIdleRuntimeCleanup();
      await idleRuntimeCleanup.close();
      // Freeze both ingress and registration before taking the agent closure snapshot.
      wsServer?.prepareForShutdown();
      await agentSubscriptions.close();
      // Queued messages stay saved. Only a dispatch already in flight is given time to commit.
      await withTimeout({
        promise: wsServer?.agentMessages.close() ?? Promise.resolve(),
        timeoutMs: AGENT_CLOSE_TIMEOUT_MS,
        label: "finish agent message dispatches",
      }).catch((error) =>
        logger.warn({ err: error }, "Agent message dispatches did not finish before shutdown"),
      );
      agentManager.prepareForShutdown();
      await closeAllAgents(logger, agentManager);
      await withTimeout({
        promise: pluginRuntime.drainEvents(),
        timeoutMs: AGENT_CLOSE_TIMEOUT_MS,
        label: "drain plugin lifecycle events",
      }).catch((error) => logger.warn({ err: error }, "Plugin lifecycle events did not finish"));
      let shutdownFlushTimedOut = false;
      await withTimeout({
        promise: agentManager.flushForShutdown(),
        timeoutMs: AGENT_CLOSE_TIMEOUT_MS,
        label: "flush agent shutdown tasks",
      }).catch((error) => {
        shutdownFlushTimedOut = true;
        logger.warn({ err: error }, "Agent shutdown tasks did not finish before provider shutdown");
      });
      await agentStorage.flush().catch(() => undefined);
      await agentProviderRuntime.shutdown();
      if (shutdownFlushTimedOut) {
        await withTimeout({
          promise: agentManager.flushForShutdown(),
          timeoutMs: AGENT_CLOSE_TIMEOUT_MS,
          label: "flush agent shutdown tasks after provider shutdown",
        }).catch((error) =>
          logger.warn(
            { err: error },
            "Agent shutdown tasks did not finish after provider shutdown",
          ),
        );
        await agentStorage.flush().catch(() => undefined);
      }
      await pluginRuntime.stopAllPlugins();
      try {
        if (keepTerminals) {
          await terminalManager.detach();
          logger.info("Terminals left running for the next daemon");
        } else {
          await terminalManager.closeTerminals();
        }
      } catch (error) {
        // Finish the rest of the shutdown, then report it: the supervisor and `daemon stop`
        // retry the cleanup from the record the reaper kept.
        terminalShutdownError = error;
        logger.error({ err: error }, "Terminal shutdown failed");
      }
      await speechService.stop();
      await scheduleService.stop().catch(() => undefined);
      await listeners.stop();
      if (wsServer) {
        await wsServer.close();
      }
      forgeResolver.dispose();
      await loopbackAgentEndpoint?.stop();
      // Force-drop remaining sockets so httpServer.close() resolves promptly.
      // We've already closed wsServer (which sent ws-layer close frames) and
      // stopped every other service, so anything still attached is a TCP
      // socket whose higher-level shutdown hasn't fully released it (e.g.
      // upgraded WS sockets in the closing handshake, or HTTP keep-alive
      // sockets in CLOSE_WAIT). closeIdleConnections() does not catch
      // upgraded sockets, so we use closeAllConnections() here.
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
      await ownerListener?.close();
      ownerListener = null;
      if (terminalShutdownError) {
        throw terminalShutdownError;
      }
    } finally {
      await ownerListener?.close().catch(() => undefined);
      ownerListener = null;
      wsServer?.closeReceiptStores();
      await disposeWorkspaceReconciliation();
      // A failed shutdown step must not leave ren.db open or leak the launcher lease.
      try {
        await timeline.close();
        database.close();
      } finally {
        await releaseProcessLauncher().catch(() => undefined);
      }
    }
  };

  return {
    config,
    agentManager,
    agentStorage,
    terminalManager,
    start,
    stop,
    getListenTarget: () => boundListenTarget,
    getOwnerEndpoint: () => ownerListener?.endpoint,
    getServerId: () => serverId,
    reconcileWorkspaces: () => workspaceReconciliation.reconcileNow(),
  };
}

/**
 * Closing an agent asks its provider to close the session and waits for the
 * answer. A provider that never answers must not hold the daemon open, so a
 * close that outlives this deadline is abandoned; `agentProviderRuntime`
 * shutdown runs next and rejects the request that was still pending.
 */
const AGENT_CLOSE_TIMEOUT_MS = 5_000;

async function closeAllAgents(logger: Logger, agentManager: AgentManager): Promise<void> {
  const agents = agentManager.listAgents({ includeInternal: true });
  await Promise.all(
    agents.map(async (agent) => {
      try {
        await withTimeout({
          promise: agentManager.closeAgent(agent.id),
          timeoutMs: AGENT_CLOSE_TIMEOUT_MS,
          label: `close agent ${agent.id}`,
        });
      } catch (err) {
        logger.error({ err, agentId: agent.id }, "Failed to close agent");
      }
    }),
  );
}

export function connectIdleRuntimeCleanupConfig(
  store: DaemonConfigStore,
  cleanup: Pick<ReturnType<typeof createIdleRuntimeCleanup>, "setEnabled">,
): () => void {
  cleanup.setEnabled(store.get().idleRuntimeCleanup !== false);
  return store.onFieldChange("idleRuntimeCleanup", (value) => cleanup.setEnabled(value !== false));
}
