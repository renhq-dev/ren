export { createRenDaemon, type RenDaemon, type RenDaemonConfig, type RenDaemonDependencies } from "./bootstrap.js";
export { createRootLogger } from "./logger.js";
export { BuiltinPluginLoader } from "./plugins/builtin/index.js";
export { openDaemonDatabase } from "./database/index.js";
export { SqliteTimelineBackend, timelineSchema } from "./agent/timeline/internal/sqlite-backend.js";
export { buildVisualHtml } from "./ren/visuals/html.js";
export { createVisualTools } from "./ren/visuals/tools.js";
export { storeVisual } from "./ren/visuals/store.js";
export { resolveVisualsDirForHome } from "./ren/state-gc.js";
export { reapTerminalWorkers } from "../terminal/terminal-worker-reaper.js";
export { BUILTIN_PROVIDER_IDS } from "@ren/protocol/provider-manifest";
export type { StoredAgentRecord } from "./agent/agent-storage.js";
export type {
  AgentCapabilityFlags,
  AgentClient,
  AgentMode,
  AgentModelDefinition,
  AgentOptionControl,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentProvider,
  AgentRunOptions,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  AgentSlashCommand,
  AgentStreamEvent,
  AgentTimelineItem,
  FetchCatalogOptions,
  ProviderCatalog,
} from "./agent/agent-sdk-types.js";
