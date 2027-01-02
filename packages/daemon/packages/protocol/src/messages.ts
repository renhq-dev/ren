import { AgentMessageSchema } from "./agent-message.js";
import * as ren from "./ren/wire.js";
import { SingletonKeySchema } from "./ren/singleton.js";
import { TERMINAL_ID_PATTERN } from "./ren/terminal-id.js";
export * from "./ren/wire.js";
import { safeParseSkippingUnknownVariants } from "./validation/unknown-variants.js";
import {
  AgentQueueCollection,
  LiveHeartbeatCollection,
} from "./sync/resources.js";
import {
  DAEMON_PERMISSIONS,
  DaemonPermissionSchema,
  type DaemonPermission,
} from "./daemon-permissions.js";
import {
  HelloClientInfoSchema,
  WSClientTypeSchema,
  DaemonClientsListRequestSchema,
  DaemonClientsListResponseSchema,
} from "./daemon-clients.js";
export * from "./daemon-clients.js";
import {
  HostsListRequestSchema,
  HostsAddRequestSchema,
  HostsUpdateRequestSchema,
  HostsSetLabelRequestSchema,
  HostsRemoveRequestSchema,
  HostsLinkOpenRequestSchema,
  HostsLinkAckSchema,
  HostsRouteOpenRequestSchema,
  HostsRouteFrameRequestSchema,
  HostsRouteCloseRequestSchema,
  HostsListResponseSchema,
  HostsChangedSchema,
  HostsAddResponseSchema,
  HostsUpdateResponseSchema,
  HostsSetLabelResponseSchema,
  HostsRemoveResponseSchema,
  HostsLinkOpenResponseSchema,
  HostsRouteOpenResponseSchema,
  HostsRouteFrameSchema,
  HostsRouteClosedSchema,
} from "./hosts.js";
import {
  AccessAccountAvatarGetRequestSchema,
  AccessAccountAvatarGetResponseSchema,
  AccessAccountAvatarSetRequestSchema,
  AccessAccountAvatarSetResponseSchema,
  AccessAccountRevokeRequestSchema,
  AccessAccountRevokeResponseSchema,
  AccessAccountUpsertExternalRequestSchema,
  AccessAccountUpsertExternalResponseSchema,
  AccessAccountsChangedSchema,
  AccessAccountsListRequestSchema,
  AccessAccountsListResponseSchema,
  AccessAccountUpdateRequestSchema,
  AccessAccountUpdateResponseSchema,
  AccessCredentialRevokeRequestSchema,
  AccessCredentialRevokeResponseSchema,
  AccessInvitationCreateRequestSchema,
  AccessInvitationCreateResponseSchema,
  AccessInvitationListRequestSchema,
  AccessInvitationListResponseSchema,
  AccessInvitationRevokeRequestSchema,
  AccessInvitationRevokeResponseSchema,
  AccessPolicySetRequestSchema,
  AccessPolicySetResponseSchema,
  AccessSessionEvictRequestSchema,
  AccessSessionEvictResponseSchema,
  AccessSessionSetScopeRequestSchema,
  AccessSessionSetScopeResponseSchema,
  AccessStatusGetRequestSchema,
  AccessStatusGetResponseSchema,
  type HelloRejectedAction,
} from "./access.js";
export * from "./access.js";
import {
  PluginRegistryIdentitySchema,
} from "./plugin-registry.js";
import { AuthSourceSchema, AuthAttemptSchema, AuthenticationLinkSchema } from "./authentication.js";
export {
  AuthStatusSchema,
  AuthProblemSchema,
  AuthStepSchema,
  AuthSourceSchema,
  AuthAttemptSchema,
  AuthenticationLinkSchema,
} from "./authentication.js";
export type {
  AuthStatus,
  AuthProblem,
  AuthStep,
  AuthSource,
  AuthAttempt,
} from "./authentication.js";
import { AgentProfileSchema, AgentSkillSelectionSchema } from "./agent-profile.js";
export {
  AgentProfileSchema,
  AgentSkillSelectionSchema,
  type AgentProfile,
  type AgentSkillSelection,
} from "./agent-profile.js";
import { PluginIdSchema, PluginSourceSchema } from "./plugin-config.js";
export {
  PluginIdSchema,
  PluginRequirementsSchema,
  DirectoryPluginSourceSchema,
  PluginSourceSchema,
  type PluginRequirements,
  type PluginSource,
} from "./plugin-config.js";
import { z } from "zod";
import { defineSyncCollectionSchemas } from "./sync/schemas.js";
import { CLIENT_CAPS } from "./client-capabilities.js";
import { AGENT_LIFECYCLE_STATUSES } from "./agent-lifecycle.js";
import { MAX_EXPLICIT_AGENT_TITLE_CHARS } from "./agent-title-limits.js";
import { AgentProviderSchema } from "./provider-manifest.js";
import {
  JsonWireValueSchema,
  PROVIDER_ID_PATTERN,
  ProviderInstanceSettingsSnapshotSchema,
  ProviderOverrideSchema,
  ProviderProfileModelSchema,
} from "./provider-config.js";
import { TOOL_CALL_ICON_NAMES } from "./agent-types.js";
import { ScheduleCadenceSchema, ScheduleSummarySchema } from "./schedule/types.js";
import { EntityMetadataSchema } from "./entity-metadata.js";
import {
  ScheduleCreateRequestSchema,
  ScheduleListRequestSchema,
  ScheduleInspectRequestSchema,
  SchedulePauseRequestSchema,
  ScheduleResumeRequestSchema,
  ScheduleDeleteRequestSchema,
  ScheduleRunOnceRequestSchema,
  ScheduleUpdateRequestSchema,
  ScheduleCreateResponseSchema,
  ScheduleListResponseSchema,
  ScheduleInspectResponseSchema,
  SchedulePauseResponseSchema,
  ScheduleResumeResponseSchema,
  ScheduleDeleteResponseSchema,
  ScheduleRunOnceResponseSchema,
  ScheduleUpdateResponseSchema,
} from "./schedule/rpc-schemas.js";
import {
  SpeechLocalModelsDeleteRequestSchema,
  SpeechLocalModelsDeleteResponseSchema,
  SpeechLocalModelsDownloadRequestSchema,
  SpeechLocalModelsDownloadResponseSchema,
  SpeechLocalModelsListRequestSchema,
  SpeechLocalModelsListResponseSchema,
  SpeechSettingsPatchSchema,
  SpeechSettingsSchema,
} from "./speech/rpc-schemas.js";
import { RenConfigPatchSchema, RenConfigSchema } from "./ren/config.js";
import {
  RenConfigRawSchema,
  RenLifecycleCommandRawSchema,
  RenMetadataGenerationEntrySchema,
  RenMetadataGenerationSchema,
  RenWorktreeConfigRawSchema,
  RenConfigRevisionSchema,
  ProjectConfigRpcErrorSchema,
  type RenConfigRaw,
  type RenConfigRevision,
  type RenMetadataGeneration,
  type RenMetadataGenerationEntry,
  type ProjectConfigRpcError,
} from "./ren-config-schema.js";
export {
  RenConfigRawSchema,
  RenLifecycleCommandRawSchema,
  RenMetadataGenerationEntrySchema,
  RenMetadataGenerationSchema,
  RenWorktreeConfigRawSchema,
  type RenConfigRaw,
  type RenConfigRevision,
  type RenMetadataGeneration,
  type RenMetadataGenerationEntry,
  type ProjectConfigRpcError,
};
// ---------------------------------------------------------------------------
// Mutable daemon config schemas (shared between server store and client)
// ---------------------------------------------------------------------------

export { DAEMON_PERMISSIONS, DaemonPermissionSchema, type DaemonPermission };

export const HexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Must be a hex color");

const MutableDaemonProviderModelSchema = ProviderProfileModelSchema.passthrough();

const MutableDaemonProviderConfigSchema = ProviderOverrideSchema.extend({
  additionalModels: z.array(MutableDaemonProviderModelSchema).optional(),
  models: z.array(MutableDaemonProviderModelSchema).optional(),
}).passthrough();

const MutableDaemonProviderPatchMapSchema = z
  .record(z.string(), MutableDaemonProviderConfigSchema)
  .superRefine((providers, ctx) => {
    for (const providerId of Object.keys(providers)) {
      if (!PROVIDER_ID_PATTERN.test(providerId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [providerId],
          message: `Provider ID "${providerId}" must match ${PROVIDER_ID_PATTERN}.`,
        });
      }
    }
  });

const MutableStructuredGenerationProviderSchema = z
  .object({
    provider: z.string().min(1),
    model: z.string().min(1).optional(),
    thinkingOptionId: z.string().min(1).optional(),
  })
  .passthrough();

const MutableMetadataGenerationConfigSchema = z
  .object({
    providers: z.array(MutableStructuredGenerationProviderSchema).default([]),
    // COMPAT(metadataGenerationInstructions): added in v0.18.0, keep optional while older daemons omit it.
    instructions: z.string().optional(),
  })
  .passthrough();

const MutableMetadataGenerationConfigPatchSchema = z
  .object({
    providers: z.array(MutableStructuredGenerationProviderSchema).optional(),
    // COMPAT(metadataGenerationInstructions): added in v0.18.0, keep optional while older daemons omit it.
    instructions: z.string().optional(),
  })
  .passthrough();

export {
  BUILTIN_TOOL_GROUPS,
  DEFAULT_DAEMON_TOOL_GROUPS,
  type BuiltInToolGroup,
} from "./tool-groups.js";

export const MutableDaemonToolGroupsSchema = z
  .object({
    orchestration: z.boolean().optional(),
    schedules: z.boolean().optional(),
  })
  .passthrough();

export const MutableDaemonToolsConfigSchema = z
  .object({
    enabled: z.boolean(),
    groups: MutableDaemonToolGroupsSchema.optional(),
  })
  .passthrough();

export const MutableDaemonToolsConfigPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    groups: MutableDaemonToolGroupsSchema.optional(),
  })
  .passthrough();

export type MutableDaemonToolGroups = z.infer<typeof MutableDaemonToolGroupsSchema>;
export type MutableDaemonToolsConfig = z.infer<typeof MutableDaemonToolsConfigSchema>;
export type MutableDaemonToolsConfigPatch = z.infer<typeof MutableDaemonToolsConfigPatchSchema>;

export const MutableDaemonConfigSchema = z
  .object({
    mcp: z
      .object({
        enabled: z.boolean(),
      })
      .passthrough(),
    // COMPAT(daemonToolsConfig): added in v0.18.2, optional while older daemons omit it.
    tools: MutableDaemonToolsConfigSchema.optional(),
    hostnames: z.union([z.literal(true), z.array(z.string())]).optional(),
    cors: z
      .object({
        allowedOrigins: z.array(z.string()),
      })
      .passthrough()
      .optional(),
    trustedProxies: z.union([z.literal(true), z.array(z.string())]).optional(),
    git: z
      .object({
        maxProcessesPerSecond: z.number().int().positive(),
        maxProcessConcurrency: z.number().int().positive(),
      })
      .optional(),
    catalogRefreshTimeoutMs: z.number().int().positive().optional(),
    // COMPAT(usageSetting): added in v0.14, remove after 2027-05-01.
    usage: z.object({ enabled: z.boolean() }).optional(),
    providers: z.record(z.string(), MutableDaemonProviderConfigSchema).default({}),
    metadataGeneration: MutableMetadataGenerationConfigSchema.default({ providers: [] }),
    // COMPAT(idleRuntimeCleanupSetting): added in v0.13.0, keep optional while old daemons are supported.
    // Persisted host-wide value, applied live by the daemon.
    idleRuntimeCleanup: z.boolean().optional(),
    appendSystemPrompt: z.string().default(""),
    agentProfiles: z.array(AgentProfileSchema).optional(),
    skills: z.object({ selection: AgentSkillSelectionSchema.optional() }).optional(),
    pluginsEnabled: z.boolean().optional(),
    plugins: z.record(PluginIdSchema, PluginSourceSchema).optional(),
    // COMPAT(speechSettings): added in v0.12.0, optional because older daemons omit it.
    features: SpeechSettingsSchema.optional(),
    ren: RenConfigSchema,
    envOverrides: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export const MutableDaemonConfigPatchSchema = z
  .object({
    // COMPAT(daemonToolsConfig): added in v0.18.2, optional while older clients omit it.
    tools: MutableDaemonToolsConfigPatchSchema.optional(),
    usage: z.object({ enabled: z.boolean() }).optional(),
    providers: MutableDaemonProviderPatchMapSchema.optional(),
    removeProviders: z.array(z.string().min(1)).optional(),
    metadataGeneration: MutableMetadataGenerationConfigPatchSchema.optional(),
    idleRuntimeCleanup: z.boolean().optional(),
    appendSystemPrompt: z.string().optional(),
    agentProfiles: z.array(AgentProfileSchema).optional(),
    pluginsEnabled: z.boolean().optional(),
    plugins: z.record(PluginIdSchema, PluginSourceSchema).optional(),
    features: SpeechSettingsPatchSchema.optional(),
    ren: RenConfigPatchSchema.optional(),
  })
  .partial()
  .passthrough();

export type MutableDaemonConfig = z.infer<typeof MutableDaemonConfigSchema>;
export type MutableDaemonConfigPatch = z.infer<typeof MutableDaemonConfigPatchSchema>;
import type {
  AgentCapabilityFlags,
  AgentMetric,
  AgentModelDefinition,
  AgentMode,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  ProviderStatus,
  AgentRuntimeInfo,
  AgentTimelineItem,
  AgentProviderNotice,
  ToolCallDetail,
  ToolCallTimelineItem,
  AgentUsage,
} from "./agent-types.js";

export const AgentStatusSchema = z.enum(AGENT_LIFECYCLE_STATUSES);

export const AgentModeSchema: z.ZodType<AgentMode> = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
  colorTier: z.string().optional(),
  isUnattended: z.boolean().optional(),
});

const ProviderStatusSchema: z.ZodType<ProviderStatus> = z.enum([
  "ready",
  "loading",
  "error",
  "unavailable",
]);

const AgentSelectOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const AgentProviderNoticeSchema: z.ZodType<AgentProviderNotice> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("info"), message: z.string() }),
  z.object({ type: z.literal("warning"), message: z.string() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export const AgentFeatureToggleSchema = z.object({
  type: z.literal("toggle"),
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  tooltip: z.string().optional(),
  icon: z.string().optional(),
  value: z.boolean(),
});

export const AgentFeatureSelectSchema = z.object({
  type: z.literal("select"),
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  tooltip: z.string().optional(),
  icon: z.string().optional(),
  desktopTrigger: z.enum(["icon", "label"]).optional(),
  value: z.string().nullable(),
  options: z.array(AgentSelectOptionSchema),
});

export const AgentFeatureSchema = z.discriminatedUnion("type", [
  AgentFeatureToggleSchema,
  AgentFeatureSelectSchema,
]);

export const AgentOptionChoiceSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
});

export const AgentOptionToggleControlSchema = z.object({
  type: z.literal("toggle"),
  key: z.string(),
  label: z.string(),
  description: z.string().optional(),
  tooltip: z.string().optional(),
  icon: z.string().optional(),
  defaultValue: z.boolean().optional(),
});

export const AgentOptionSelectControlSchema = z.object({
  type: z.literal("select"),
  key: z.string(),
  label: z.string(),
  description: z.string().optional(),
  tooltip: z.string().optional(),
  icon: z.string().optional(),
  desktopTrigger: z.enum(["icon", "label"]).optional(),
  defaultValue: z.string().optional(),
  choices: z.array(AgentOptionChoiceSchema),
});

export const AgentOptionControlSchema = z.discriminatedUnion("type", [
  AgentOptionToggleControlSchema,
  AgentOptionSelectControlSchema,
]);

const AgentModelDefinitionSchema = z.object({
  provider: AgentProviderSchema,
  id: z.string(),
  aliases: z.array(z.string()).optional(),
  isSelectable: z.boolean().optional(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  contextWindowMaxTokens: z.number().optional(),
  thinkingOptions: z.array(AgentSelectOptionSchema).optional(),
  defaultThinkingOptionId: z.string().optional(),
  legacy: z.boolean().optional(),
}) satisfies z.ZodType<AgentModelDefinition>;

export const ProviderSnapshotEntrySchema = z.object({
  authentication: AuthenticationLinkSchema.optional(),
  provider: AgentProviderSchema,
  status: ProviderStatusSchema,
  authStatus: z.enum(["ready", "not_signed_in"]).optional(),
  enabled: z.boolean().optional().default(true),
  source: z.enum(["builtin", "custom"]).optional(),
  extends: z.string().optional(),
  error: z.string().optional(),
  models: z.array(AgentModelDefinitionSchema).optional(),
  modes: z.array(AgentModeSchema).optional(),
  fetchedAt: z.string().optional(),
  label: z.string().optional(),
  description: z.string().optional(),
  iconSvg: z.string().optional(),
  docsUrl: z.string().optional(),
  defaultModeId: z.string().nullable().optional(),
  launchWrap: z.boolean().optional(),
  shownModels: z.array(z.string()).optional(),
  instanceSettings: ProviderInstanceSettingsSnapshotSchema.optional(),
  signInCommand: z.string().optional(),
});

export const CompactProviderSnapshotModelSchema = AgentModelDefinitionSchema.omit({
  provider: true,
  thinkingOptions: true,
}).extend({
  thinkingSet: z.number().int().nonnegative().optional(),
});

export const ProviderSnapshotThinkingSetSchema = z.object({
  options: z.array(AgentSelectOptionSchema),
  defaultOptionId: z.string().optional(),
});

export const CompactProviderSnapshotEntrySchema = ProviderSnapshotEntrySchema.omit({
  models: true,
}).extend({
  models: z.array(CompactProviderSnapshotModelSchema).optional(),
});

export const CompactProviderSnapshotSchema = z.object({
  entries: z.array(CompactProviderSnapshotEntrySchema),
  thinkingSets: z.array(ProviderSnapshotThinkingSetSchema),
});

export const AgentCapabilityFlagsSchema: z.ZodType<AgentCapabilityFlags> = z
  .object({
    supportsStreaming: z.boolean(),
    supportsSessionPersistence: z.boolean(),
    supportsSessionListing: z.boolean().optional(),
    supportsDynamicModes: z.boolean(),
    supportsMcpServers: z.boolean(),
    supportsReasoningStream: z.boolean(),
    supportsToolInvocations: z.boolean(),
    // COMPAT(rewind): added in v0.1.X, drop when floor >= v0.1.X.
    supportsRewindConversation: z.boolean().optional().default(false),
    // COMPAT(rewind): added in v0.1.X, drop when floor >= v0.1.X.
    supportsRewindFiles: z.boolean().optional().default(false),
    // COMPAT(rewind): added in v0.1.X, drop when floor >= v0.1.X.
    supportsRewindBoth: z.boolean().optional().default(false),
  })
  .catchall(z.boolean());

export const AgentUsageSchema: z.ZodType<AgentUsage> = z.object({
  inputTokens: z.number().optional(),
  cachedInputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  totalCostUsd: z.number().optional(),
  contextWindowMaxTokens: z.number().optional(),
  contextWindowUsedTokens: z.number().optional(),
});

export const AgentMetricSchema: z.ZodType<AgentMetric> = z.object({
  label: z.string(),
  value: z.string(),
  tone: z.enum(["default", "ok", "warning", "danger"]).optional(),
});

const McpStdioServerConfigSchema = z.object({
  type: z.literal("stdio"),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  alwaysLoad: z.boolean().optional(),
});

const McpHttpServerConfigSchema = z.object({
  type: z.literal("http"),
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  alwaysLoad: z.boolean().optional(),
});

const McpSseServerConfigSchema = z.object({
  type: z.literal("sse"),
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  alwaysLoad: z.boolean().optional(),
});

const McpServerConfigSchema = z.discriminatedUnion("type", [
  McpStdioServerConfigSchema,
  McpHttpServerConfigSchema,
  McpSseServerConfigSchema,
]);

export const ProviderOptionsSchema = z.record(z.string(), z.unknown());

const McpToolRefSchema = z.object({
  kind: z.literal("mcp"),
  server: z.string().trim().min(1),
  tool: z.string().trim().min(1),
});

const NativeToolRefSchema = z.object({
  kind: z.literal("tool"),
  name: z.string().trim().min(1),
});

const ToolPolicySchema = z.object({
  preapproved: z.array(z.discriminatedUnion("kind", [McpToolRefSchema, NativeToolRefSchema])),
  unmatched: z.enum(["ask", "deny"]).optional(),
  denyMessage: z.string().optional(),
});

const AgentSessionConfigSchema = z.object({
  provider: AgentProviderSchema,
  cwd: z.string(),
  modeId: z.string().optional(),
  model: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Folded into providerOptions.
  featureValues: z.record(z.string(), z.unknown()).optional(),
  title: z.string().trim().min(1).max(MAX_EXPLICIT_AGENT_TITLE_CHARS).optional().nullable(),
  providerOptions: ProviderOptionsSchema.optional(),
  toolPolicy: ToolPolicySchema.optional(),
  systemPrompt: z.string().optional(),
  mcpServers: z.record(z.string(), McpServerConfigSchema).optional(),
});

const AgentPermissionUpdateSchema = z.record(z.string(), z.unknown());
const AgentPermissionActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
  intent: z.enum(["implement", "implement_resume", "dismiss"]).optional(),
});

export const AgentPermissionResponseSchema: z.ZodType<AgentPermissionResponse> =
  z.discriminatedUnion("behavior", [
    z.object({
      behavior: z.literal("allow"),
      selectedActionId: z.string().optional(),
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      updatedPermissions: z.array(AgentPermissionUpdateSchema).optional(),
    }),
    z.object({
      behavior: z.literal("deny"),
      selectedActionId: z.string().optional(),
      message: z.string().optional(),
      interrupt: z.boolean().optional(),
    }),
  ]);

const McpToolIdentitySchema = z.object({
  server: z.string(),
  tool: z.string(),
});

export const AgentPermissionRequestPayloadSchema: z.ZodType<AgentPermissionRequest, unknown> =
  z.object({
    id: z.string(),
    provider: AgentProviderSchema,
    name: z.string(),
    mcp: McpToolIdentitySchema.optional(),
    kind: z.enum(["tool", "plan", "question", "mode", "other"]),
    title: z.string().optional(),
    description: z.string().optional(),
    input: z.record(z.string(), z.unknown()).optional(),
    detail: z.lazy(() => ToolCallDetailPayloadSchema).optional(),
    suggestions: z.array(AgentPermissionUpdateSchema).optional(),
    actions: z.array(AgentPermissionActionSchema).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  });

const UnknownValueSchema = z.union([
  z.null(),
  z.boolean(),
  z.number(),
  z.string(),
  z.array(z.unknown()),
  z.object({}).passthrough(),
]);

const NonNullUnknownSchema = z.union([
  z.boolean(),
  z.number(),
  z.string(),
  z.array(z.unknown()),
  z.object({}).passthrough(),
]);

const WorktreeSetupCommandSnapshotSchema = z.object({
  index: z.number().int().positive(),
  command: z.string(),
  cwd: z.string(),
  log: z.string().optional().default(""),
  status: z.enum(["running", "completed", "failed"]),
  exitCode: z.number().nullable(),
  durationMs: z.number().nonnegative().optional(),
});

const WorktreeSetupDetailPayloadSchema = z.object({
  type: z.literal("worktree_setup"),
  worktreePath: z.string(),
  branchName: z.string(),
  log: z.string(),
  commands: z.array(WorktreeSetupCommandSnapshotSchema),
  truncated: z.boolean().optional(),
});

const ToolCallDetailPayloadSchema: z.ZodType<ToolCallDetail, unknown> = z.discriminatedUnion(
  "type",
  [
    WorktreeSetupDetailPayloadSchema,
    z.object({
      type: z.literal("shell"),
      command: z.string(),
      cwd: z.string().optional(),
      output: z.string().optional(),
      exitCode: z.number().nullable().optional(),
    }),
    z.object({
      type: z.literal("read"),
      filePath: z.string(),
      content: z.string().optional(),
      offset: z.number().optional(),
      limit: z.number().optional(),
    }),
    z.object({
      type: z.literal("edit"),
      filePath: z.string(),
      oldString: z.string().optional(),
      newString: z.string().optional(),
      unifiedDiff: z.string().optional(),
    }),
    z.object({
      type: z.literal("write"),
      filePath: z.string(),
      content: z.string().optional(),
    }),
    z.object({
      type: z.literal("search"),
      query: z.string(),
      toolName: z.enum(["search", "grep", "glob", "web_search"]).optional(),
      content: z.string().optional(),
      filePaths: z.array(z.string()).optional(),
      webResults: z
        .array(
          z.object({
            title: z.string(),
            url: z.string(),
          }),
        )
        .optional(),
      annotations: z.array(z.string()).optional(),
      numFiles: z.number().optional(),
      numMatches: z.number().optional(),
      durationMs: z.number().optional(),
      durationSeconds: z.number().optional(),
      truncated: z.boolean().optional(),
      mode: z.enum(["content", "files_with_matches", "count"]).optional(),
    }),
    z.object({
      type: z.literal("fetch"),
      url: z.string(),
      prompt: z.string().optional(),
      result: z.string().optional(),
      code: z.number().optional(),
      codeText: z.string().optional(),
      bytes: z.number().optional(),
      durationMs: z.number().optional(),
    }),
    z.object({
      type: z.literal("sub_agent"),
      subAgentType: z.string().optional(),
      description: z.string().optional(),
      childSessionId: z.string().optional(),
      // COMPAT(subagent-log): added in v0.14.1, remove after 2027-04-30. A sub-agent card is a
      // launch marker; apps before v0.14.1 required `log`, so daemons still send it empty.
      log: z.string().optional(),
      // Compat cruft for clients <= 0.1.65-beta.3 that required this field. Producers still
      // emit `[]`; nothing reads it. Drop the field (and the `[]` emissions) once those
      // clients are no longer in the field.
      actions: z
        .array(
          z.object({
            index: z.number().int().positive(),
            toolName: z.string(),
            summary: z.string().optional(),
          }),
        )
        .optional(),
    }),
    z.object({
      type: z.literal("plain_text"),
      label: z.string().optional(),
      text: z.string().optional(),
      icon: z.enum(TOOL_CALL_ICON_NAMES).optional(),
    }),
    z.object({
      type: z.literal("plan"),
      text: z.string(),
    }),
    z.object({
      type: z.literal("unknown"),
      input: UnknownValueSchema,
      output: UnknownValueSchema,
    }),
  ],
);

const ToolCallBasePayloadSchema = z.object({
  agentMessage: AgentMessageSchema.optional(),
  agentNotification: ren.AgentNotificationSchema.optional(),
  type: z.literal("tool_call"),
  callId: z.string(),
  name: z.string(),
  mcp: McpToolIdentitySchema.optional(),
  detail: ToolCallDetailPayloadSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const ToolCallRunningPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("running"),
  error: z.null(),
});

const ToolCallCompletedPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("completed"),
  error: z.null(),
});

const ToolCallFailedPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("failed"),
  error: NonNullUnknownSchema,
});

const ToolCallCanceledPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("canceled"),
  error: z.null(),
});

export const ToolCallTimelineItemPayloadSchema: z.ZodType<ToolCallTimelineItem, unknown> =
  z.discriminatedUnion("status", [
    ToolCallRunningPayloadSchema,
    ToolCallCompletedPayloadSchema,
    ToolCallFailedPayloadSchema,
    ToolCallCanceledPayloadSchema,
  ]);

export const UploadedImageSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  path: z.string(),
});

export const UserMessageAuthorSchema = z.object({
  accountId: z.string(),
  label: z.string(),
  avatarRevision: z.string().nullable().optional(),
});

// zod-aot 0.20.4 miscompiles this as a nested discriminated union by omitting
// the inner tool_call branch from the generated outer dispatch.
export const AgentTimelineItemPayloadSchema: z.ZodType<AgentTimelineItem, unknown> = z.union([
  z.object({
    type: z.literal("user_message"),
    text: z.string(),
    messageId: z.string().optional(),
    clientMessageId: z.string().optional(),
    images: z.array(UploadedImageSchema).optional(),
    attachments: z.array(z.lazy(() => AgentAttachmentSchema)).optional(),
    author: UserMessageAuthorSchema.optional(),
  }),
  z.object({
    type: z.literal("assistant_message"),
    text: z.string(),
    messageId: z.string().optional(),
  }),
  z.object({
    type: z.literal("reasoning"),
    text: z.string(),
  }),
  ToolCallTimelineItemPayloadSchema,
  z.object({
    type: z.literal("todo"),
    items: z.array(
      z.object({
        text: z.string(),
        completed: z.boolean(),
        id: z.string().optional(),
        status: z.enum(["pending", "in_progress", "completed"]).optional(),
        activeForm: z.string().optional(),
      }),
    ),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
  z.object({
    type: z.literal("notification"),
    level: z.enum(["info", "warning", "error"]),
    message: z.string(),
  }),
  z.object({
    type: z.literal("compaction"),
    status: z.enum(["loading", "completed"]),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().optional(),
  }),
  z.object({
    type: z.literal("plugin"),
    id: z.string(),
    pluginId: PluginIdSchema,
    kind: z.string(),
    version: z.number(),
    data: JsonWireValueSchema,
  }),
  z.object({
    type: z.literal("provider_switch"),
    fromProvider: AgentProviderSchema,
    toProvider: AgentProviderSchema,
    fromModel: z.string().nullable().optional(),
    toModel: z.string().nullable().optional(),
    fromSessionId: z.string().nullable().optional(),
    toSessionId: z.string().nullable().optional(),
    context: z.object({
      includedItems: z.number().int().nonnegative(),
      truncated: z.boolean(),
      charCount: z.number().int().nonnegative(),
      budgetChars: z.number().int().nonnegative(),
      omittedReasons: z.array(z.string()).optional(),
      mode: z.enum(["verbatim", "masked", "compacted", "fallback"]).optional(),
    }),
  }),
]);

export const AgentStreamEventPayloadSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("thread_started"),
    sessionId: z.string(),
    provider: AgentProviderSchema,
  }),
  z.object({
    type: z.literal("turn_started"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
  }),
  z.object({
    type: z.literal("turn_completed"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
    usage: AgentUsageSchema.optional(),
    metrics: z.array(AgentMetricSchema).optional(),
    nextTurnPending: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("turn_failed"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
    error: z.string(),
    code: z.string().optional(),
    diagnostic: z.string().optional(),
  }),
  z.object({
    type: z.literal("turn_canceled"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
    reason: z.string(),
    nextTurnPending: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("timeline"),
    provider: AgentProviderSchema,
    item: AgentTimelineItemPayloadSchema,
    turnId: z.string().optional(),
    rejected: z.boolean().optional(),
    turnMetrics: z.array(AgentMetricSchema).optional(),
  }),
  z.object({
    type: z.literal("permission_requested"),
    provider: AgentProviderSchema,
    request: AgentPermissionRequestPayloadSchema,
  }),
  z.object({
    type: z.literal("permission_resolved"),
    provider: AgentProviderSchema,
    requestId: z.string(),
    resolution: AgentPermissionResponseSchema,
  }),
]);

const AgentPersistenceHandleSchema: z.ZodType<AgentPersistenceHandle | null> = z
  .object({
    provider: AgentProviderSchema,
    sessionId: z.string(),
    nativeHandle: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .nullable();

export const AgentRuntimeInfoSchema: z.ZodType<AgentRuntimeInfo> = z.object({
  provider: AgentProviderSchema,
  sessionId: z.string().nullable(),
  model: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const AgentActiveTurnPayloadSchema = z.object({
  turnId: z.string(),
  startedAt: z.string().nullable(),
});

export const AgentBackgroundWorkSummarySchema = z.object({
  attentionReason: z.enum(["permission", "error"]).optional(),
  count: z.number().int().nonnegative(),
  /** Defaults to the total count when omitted. */
  runningCount: z.number().int().nonnegative().optional(),
  /**
   * How many of the items are the agent's active heartbeats. They never count as running.
   * Omitted when there are none, and by daemons that predate it.
   */
  heartbeatCount: z.number().int().nonnegative().optional(),
});

export type AgentBackgroundWorkSummary = z.infer<typeof AgentBackgroundWorkSummarySchema>;

export const AgentSnapshotPayloadSchema = z.object({
  id: z.string(),
  provider: AgentProviderSchema,
  cwd: z.string(),
  workspaceId: z.string().optional(),
  model: z.string().nullable(),
  // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Built from controls + options.
  features: z.array(AgentFeatureSchema).optional(),
  /** Effective provider options: `config.json` defaults deep-merged with the agent's own. */
  options: ProviderOptionsSchema.optional(),
  controls: z.array(AgentOptionControlSchema).optional(),
  thinkingOptionId: z.string().nullable().optional(),
  effectiveThinkingOptionId: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUserMessageAt: z.string().nullable(),
  status: AgentStatusSchema,
  backgroundWork: AgentBackgroundWorkSummarySchema.optional(),
  /**
   * What the agent is waiting on: counted background work plus the agents it awaits a finish
   * notification from. Absent from a daemon that predates it; clients then use `backgroundWork`.
   */
  waitingOn: z.number().int().nonnegative().optional(),
  ...ren.agentPeerFields,
  /**
   * Subset of `waitingOn` backed by work on this host (counted background work plus local awaited
   * agents, excluding remote-host subscriptions). Used by cross-host subscribers so mutual
   * cross-host subscriptions cannot cycle. Absent from older daemons.
   */
  localWaitingOn: z.number().int().nonnegative().optional(),
  activeTurn: AgentActiveTurnPayloadSchema.nullable().optional(),
  nextTurnPending: z.boolean().optional(),
  /**
   * Opaque identifier for the most recent settlement (a completed turn ID, or a synthetic ID
   * generated when a turn has no ID or on an error outside a turn). `null` means no recorded
   * identifier; absent from daemons that predate this field.
   */
  lastSettledTurnId: z.string().nullable().optional(),
  capabilities: AgentCapabilityFlagsSchema,
  currentModeId: z.string().nullable(),
  availableModes: z.array(AgentModeSchema),
  pendingPermissions: z.array(AgentPermissionRequestPayloadSchema),
  persistence: AgentPersistenceHandleSchema.nullable(),
  runtimeInfo: AgentRuntimeInfoSchema.optional(),
  /** Opaque. Changes whenever the accounts this agent reports usage for can change. */
  usageScopeKey: z.string().optional(),
  lastUsage: AgentUsageSchema.optional(),
  sessionMetrics: z.array(AgentMetricSchema).optional(),
  lastError: z.string().optional(),
  title: z.string().nullable(),
  labels: z.record(z.string(), z.string()).default({}),
  metadata: EntityMetadataSchema.optional(),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  providerUnavailable: z.boolean().optional(),
  // Private helper marker, retained for exact-ID snapshots and older wire messages.
  internal: z.boolean().optional(),
  // Background agent: hidden from default discovery, tabs, tracks and notifications.
  // Fixed at creation. Effective background also includes the workspace's flag.
  background: z.boolean().optional(),
});

export type AgentSnapshotPayload = z.infer<typeof AgentSnapshotPayloadSchema>;

export const AgentListItemPayloadSchema = z.object({
  id: z.string(),
  shortId: z.string(),
  title: z.string().nullable(),
  provider: AgentProviderSchema,
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable().optional(),
  effectiveThinkingOptionId: z.string().nullable().optional(),
  status: AgentStatusSchema,
  backgroundWork: AgentBackgroundWorkSummarySchema.optional(),
  /**
   * What the agent is waiting on: counted background work plus the agents it awaits a finish
   * notification from. Absent from a daemon that predates it; clients then use `backgroundWork`.
   */
  waitingOn: z.number().int().nonnegative().optional(),
  ...ren.agentPeerFields,
  cwd: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUserMessageAt: z.string().nullable(),
  archivedAt: z.string().nullable().optional(),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  labels: z.record(z.string(), z.string()).default({}),
  providerUnavailable: z.boolean().optional(),
});

export type AgentListItemPayload = z.infer<typeof AgentListItemPayloadSchema>;

export type AgentStreamEventPayload = z.infer<typeof AgentStreamEventPayloadSchema>;

export const RecentProviderSessionDescriptorPayloadSchema = z.object({
  providerId: z.string(),
  providerLabel: z.string(),
  providerHandleId: z.string(),
  cwd: z.string(),
  title: z.string().nullable(),
  firstPromptPreview: z.string().nullable(),
  lastPromptPreview: z.string().nullable(),
  lastActivityAt: z.string(),
});

export type RecentProviderSessionDescriptorPayload = z.infer<
  typeof RecentProviderSessionDescriptorPayloadSchema
>;

// ============================================================================
// Session Inbound Messages (Session receives these)
// ============================================================================

const AgentDirectoryFilterSchema = z.object({
  query: z.string().optional(),
  workspaceId: z.string().optional(),
  cwd: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  projectKeys: z.array(z.string()).optional(),
  statuses: z.array(AgentStatusSchema).optional(),
  includeArchived: z.boolean().optional(),
  // Only archived agents. Implies includeArchived. Hosts without
  // `server_info.features.archivedAgentsFilter` ignore it and return active agents too.
  archivedOnly: z.boolean().optional(),
  // Leaves out subagents: agents labelled with a parent agent. Detached agents stay. Hosts without
  // `server_info.features.archivedAgentsFilter` ignore it.
  excludeSubagents: z.boolean().optional(),
  requiresAttention: z.boolean().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  // Retained for wire parsing; private helpers are excluded from public discovery.
  includeInternal: z.boolean().optional(),
  includeBackground: z.boolean().optional(),
});

export const DeleteAgentRequestMessageSchema = z.object({
  type: z.literal("delete_agent_request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const ArchiveAgentRequestMessageSchema = z.object({
  type: z.literal("archive_agent_request"),
  agentId: z.string(),
  requestId: z.string(),
});

// COMPAT(unarchiveAgent): added in v0.23.0, remove gate after 2027-06-16.
export const UpdateAgentRequestMessageSchema = z.object({
  type: z.literal("update_agent_request"),
  agentId: z.string(),
  name: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  requestId: z.string(),
});

export const ProjectRenameRequestSchema = z.object({
  type: z.literal("project.rename.request"),
  projectId: z.string(),
  // Null or empty string clears the override and reverts to the derived name.
  customName: z.string().nullable(),
  requestId: z.string(),
});

export const ProjectRemoveRequestSchema = z.object({
  type: z.literal("project.remove.request"),
  projectId: z.string(),
  // COMPAT(workspaceArchiveWarnings): added in v0.22.0.
  force: z.boolean().optional(),
  requestId: z.string(),
});

export const WorkspaceTitleSetRequestSchema = z.object({
  type: z.literal("workspace.title.set.request"),
  workspaceId: z.string(),
  // Null or empty string clears the title and reverts to the derived name.
  title: z.string().nullable(),
  requestId: z.string(),
});

export const AgentMetadataUpdateRequestSchema = z.object({
  type: z.literal("agent.metadata.update.request"),
  agentId: z.string(),
  // Top-level keys replace; null removes the key.
  patch: EntityMetadataSchema,
  requestId: z.string(),
});

export const WorkspaceMetadataUpdateRequestSchema = z.object({
  type: z.literal("workspace.metadata.update.request"),
  workspaceId: z.string(),
  // Top-level keys replace; null removes the key.
  patch: EntityMetadataSchema,
  requestId: z.string(),
});

export const WorkspaceBaseBranchSetRequestSchema = z.object({
  type: z.literal("workspace.base_branch.set.request"),
  workspaceId: z.string(),
  baseRef: z.string(),
  requestId: z.string(),
});

export const WorkspaceRecoveryInspectRequestSchema = z.object({
  type: z.literal("workspace.recovery.inspect.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const WorkspaceRecoveryRestoreRequestSchema = z.object({
  type: z.literal("workspace.recovery.restore.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

// Archived workspaces, latest archive first. `query` searches all of them by workspace name,
// project, branch and agent title; `workspaceId` asks about one, however old its archive is.
export const WorkspaceArchiveListRequestSchema = z.object({
  type: z.literal("workspace.archive.list.request"),
  requestId: z.string(),
  limit: z.number().int().positive().max(200),
  query: z.string().optional(),
  workspaceId: z.string().optional(),
  includeBackground: z.boolean().optional(),
  // Only rows archived before this one, latest archive first. Needs
  // `server_info.features.archiveHeads`; an older host ignores it.
  before: z.object({ archivedAt: z.string(), workspaceId: z.string() }).optional(),
});

// Undoes the latest archive of a workspace: cancels it if it is still running, otherwise
// restores the workspace, then unarchives the agents that archive took down.
export const WorkspaceArchiveInspectRequestSchema = z.object({
  type: z.literal("workspace.archive.inspect.request"),
  workspaceIds: z.array(z.string()),
  requestId: z.string(),
});

export const ForgeChangeRequestAttachmentSchema = z.object({
  type: z.literal("forge_change_request"),
  mimeType: z.literal("application/ren-forge-change-request"),
  forge: z.string().optional().default("github"),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable().optional(),
  projectPath: z.string().optional(),
  baseRefName: z.string().nullable().optional(),
  headRefName: z.string().nullable().optional(),
});

export const ForgeIssueAttachmentSchema = z.object({
  type: z.literal("forge_issue"),
  mimeType: z.literal("application/ren-forge-issue"),
  forge: z.string().optional().default("github"),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable().optional(),
  projectPath: z.string().optional(),
});

export const ExternalResourceAttachmentMetadataSchema = z.object({
  provider: z.string(),
  providerLabel: z.string(),
  resourceType: z.string(),
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
});

export const ForkSourceMetadataSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable().optional(),
  turnNumber: z.number().int().positive().nullable().optional(),
  totalTurns: z.number().int().positive().nullable().optional(),
});

export const TextAttachmentSchema = z
  .object({
    type: z.literal("text"),
    mimeType: z.literal("text/plain"),
    contextKind: z.string().optional(),
    title: z.string().nullable().optional(),
    text: z.string(),
    externalResource: ExternalResourceAttachmentMetadataSchema.optional(),
    forkSource: ForkSourceMetadataSchema.optional(),
  })
  .transform(({ contextKind, ...attachment }) => ({
    ...attachment,
    ...(contextKind === "chat_history" ? { contextKind } : {}),
  }));

export const ReviewAttachmentContextLineSchema = z.object({
  oldLineNumber: z.number().int().positive().nullable(),
  newLineNumber: z.number().int().positive().nullable(),
  type: z.enum(["add", "remove", "context"]),
  content: z.string(),
});

export const ReviewAttachmentCommentSchema = z.object({
  filePath: z.string(),
  side: z.enum(["old", "new"]),
  lineNumber: z.number().int().positive(),
  body: z.string(),
  context: z.object({
    hunkHeader: z.string(),
    targetLine: ReviewAttachmentContextLineSchema,
    lines: z.array(ReviewAttachmentContextLineSchema),
  }),
});

export const ReviewAttachmentSchema = z.object({
  type: z.literal("review"),
  mimeType: z.literal("application/ren-review"),
  cwd: z.string(),
  mode: z.enum(["uncommitted", "base", "all"]),
  baseRef: z.string().nullable().optional(),
  comments: z.array(ReviewAttachmentCommentSchema),
});

export const UploadedFileAttachmentSchema = z.object({
  type: z.literal("uploaded_file"),
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  path: z.string(),
  role: z.literal("image").optional(),
});

export const AgentAttachmentSchema = z.discriminatedUnion("type", [
  ForgeChangeRequestAttachmentSchema,
  ForgeIssueAttachmentSchema,
  TextAttachmentSchema,
  ReviewAttachmentSchema,
  UploadedFileAttachmentSchema,
]);

function normalizeAgentAttachments(input: unknown): AgentAttachment[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const normalized: AgentAttachment[] = [];
  for (const item of input) {
    const parsed = AgentAttachmentSchema.safeParse(item);
    if (parsed.success) {
      normalized.push(parsed.data);
    }
  }
  return normalized;
}

const AgentAttachmentsSchema = z.unknown().transform(normalizeAgentAttachments).optional();

export const ChangeRequestCheckoutSourceSchema = z.object({
  kind: z.literal("change_request"),
  forge: z.string().optional(),
  number: z.number().int().positive(),
  projectPath: z.string().optional(),
});

const ImageAttachmentSchema = z.object({
  data: z.string(), // base64 encoded image
  mimeType: z.string(), // e.g., "image/jpeg", "image/png"
});

export const ActiveTurnBehaviorSchema = z.enum(["interrupt", "steer"]);
export type ActiveTurnBehavior = z.infer<typeof ActiveTurnBehaviorSchema>;
/** Any sender may also queue: wait until the recipient's running turn ends. */
export const AgentActiveTurnBehaviorSchema = z.enum(["interrupt", "steer", "queue"]);
export type AgentActiveTurnBehavior = z.infer<typeof AgentActiveTurnBehaviorSchema>;

/** The provider a queued message moves its agent to, with the settings chosen for it. */
export const QueuedProviderSwitchSchema = z.object({
  provider: AgentProviderSchema,
  model: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(),
});
export type QueuedProviderSwitch = z.infer<typeof QueuedProviderSwitchSchema>;

// ============================================================================
// Agent RPCs (requestId-correlated)
// ============================================================================

export const FetchAgentsRequestMessageSchema = z.object({
  type: z.literal("fetch_agents_request"),
  requestId: z.string(),
  scope: z.enum(["active"]).optional(),
  includeBackground: z.boolean().optional(),
  filter: AgentDirectoryFilterSchema.optional(),
  // COMPAT(discoveryQuery): added in v0.20.x, remove optional after 2027-06-06.
  order: z.enum(["updated_at", "attention"]).optional(),
  sort: z
    .array(
      z.object({
        // `archived_at` needs `server_info.features.archivedAgentsFilter`.
        key: z.enum(["status_priority", "created_at", "updated_at", "title", "archived_at"]),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .optional(),
  page: z
    .object({
      limit: z.number().int().positive().max(200),
      cursor: z.string().min(1).optional(),
    })
    .optional(),
  subscribe: z
    .object({
      subscriptionId: z.string().optional(),
    })
    .optional(),
});

const WorkspaceStateBucketSchema = z.enum([
  "needs_input",
  "failed",
  "running",
  "waiting",
  "attention",
  "done",
]);

export const FetchWorkspacesRequestMessageSchema = z.object({
  includeBackground: z.boolean().optional(),
  type: z.literal("fetch_workspaces_request"),
  requestId: z.string(),
  filter: z
    .object({
      query: z.string().optional(),
      projectId: z.string().optional(),
      cwd: z.string().optional(),
      // Unused: accepted so older clients still parse, but the server does not filter on it.
      idPrefix: z.string().optional(),
      // Retained for wire parsing of older requests.
      includeInternal: z.boolean().optional(),
      includeBackground: z.boolean().optional(),
    })
    .optional(),
  sort: z
    .array(
      z.object({
        key: z.enum(["status_priority", "activity_at", "name", "project_id"]),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .optional(),
  page: z
    .object({
      limit: z.number().int().positive().max(200),
      cursor: z.string().min(1).optional(),
    })
    .optional(),
  subscribe: z
    .object({
      subscriptionId: z.string().optional(),
    })
    .optional(),
});

export const FetchWorkspaceRequestMessageSchema = z.object({
  type: z.literal("fetch_workspace_request"),
  requestId: z.string(),
  workspaceId: z.string(),
});

export const ProjectListRequestMessageSchema = z.object({
  type: z.literal("project.list.request"),
  requestId: z.string(),
});

export const FetchAgentHistoryRequestMessageSchema = z.object({
  type: z.literal("fetch_agent_history_request"),
  requestId: z.string(),
  filter: AgentDirectoryFilterSchema.optional(),
  // A free-text filter over agent title, workspace name, branch, and project name.
  // With `filter.workspaceId` it matches titles only, since the other names are the same on
  // every row (hosts with `server_info.features.archivedAgentsFilter`).
  // Matching rows follow the requested sort and cursor pagination.
  search: z.string().optional(),
  sort: z
    .array(
      z.object({
        // `archived_at` needs `server_info.features.archivedAgentsFilter`.
        key: z.enum(["status_priority", "created_at", "updated_at", "title", "archived_at"]),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .optional(),
  page: z
    .object({
      limit: z.number().int().positive().max(200),
      cursor: z.string().min(1).optional(),
    })
    .optional(),
});

export const FetchRecentProviderSessionsRequestMessageSchema = z.object({
  type: z.literal("fetch_recent_provider_sessions_request"),
  requestId: z.string(),
  cwd: z.string().optional(),
  providers: z.array(z.string()).optional(),
  since: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
  query: z.string().optional(),
});

export const FetchAgentRequestMessageSchema = z.object({
  type: z.literal("fetch_agent_request"),
  requestId: z.string(),
  /** Accepts full ID, unique prefix, or exact full title (server resolves). */
  agentId: z.string(),
});

export const SendAgentMessageRequestSchema = z.object({
  type: z.literal("send_agent_message_request"),
  requestId: z.string(),
  /** Accepts full ID, unique prefix, or exact full title (server resolves). */
  agentId: z.string(),
  text: z.string(),
  /** Opaque sender identity for agent-originated prompts. */
  sourceAgentId: z.string().min(1).optional(),
  sourceAgentServerId: z.string().min(1).optional(),
  sessionMode: z.string().optional(),
  messageId: z.string().optional(), // Client-provided ID for deduplication
  /** Non-agent senders default to interrupt; agent senders default to queue. */
  activeTurnBehavior: AgentActiveTurnBehaviorSchema.optional(),
  /**
   * Move the agent to this provider when the message's turn in the queue comes, then run it there.
   * Requires `activeTurnBehavior: "queue"`, and takes its mode from `modeId` instead of
   * `sessionMode`. Hosts before `features.imperativeProviderSwitch` drop
   * the field and send to the current provider, so check the feature before sending it.
   */
  providerSwitch: QueuedProviderSwitchSchema.optional(),
  images: z.array(ImageAttachmentSchema).optional(),
  attachments: AgentAttachmentsSchema,
});

export const WaitForFinishRequestSchema = z.object({
  type: z.literal("wait_for_finish_request"),
  requestId: z.string(),
  /** Accepts full ID, unique prefix, or exact full title (server resolves). */
  agentId: z.string(),
  timeoutMs: z.number().int().positive().optional(),
});

export const DaemonGetStatusRequestSchema = z.object({
  type: z.literal("daemon.get_status.request"),
  requestId: z.string(),
  includeProviders: z.boolean().optional(),
  forceRefresh: z.boolean().optional(),
});

export const DaemonConfigReloadRequestSchema = z.object({
  type: z.literal("daemon.config.reload.request"),
  requestId: z.string(),
});

export const DaemonAuthPasswordSetRequestSchema = z.object({
  type: z.literal("daemon.auth.password.set.request"),
  requestId: z.string(),
  password: z.string().nullable(),
  currentPassword: z.string().optional(),
});

export const DiagnosticsRequestSchema = z.object({
  type: z.literal("diagnostics.request"),
  requestId: z.string(),
});

export const PluginListRequestSchema = z.object({
  type: z.literal("plugin.list.request"),
  requestId: z.string(),
});

export const PluginLogsGetRequestSchema = z.object({
  type: z.literal("plugin.logs.get.request"),
  requestId: z.string(),
  pluginId: PluginIdSchema,
});

export const PluginDirectoryInstallRequestSchema = z.object({
  type: z.literal("plugin.directory.install.request"),
  requestId: z.string(),
  path: z.string().min(1),
  id: PluginIdSchema.optional(),
});

export const PluginSourceInstallRequestSchema = z.object({
  type: z.literal("plugin.source.install.request"),
  requestId: z.string(),
  source: z.string().min(1),
  id: PluginIdSchema.optional(),
  ref: z.string().min(1).optional(),
  // COMPAT(plugin-source-path): accepted for v0.7 clients; remove after 2027-09-01.
  pluginPath: z.string().min(1).optional(),
});

export const PluginSourceIdentitySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("directory"), path: z.string() }),
  z.object({
    kind: z.literal("git"),
    remote: z.string(),
    pluginPath: z.string(),
    registry: PluginRegistryIdentitySchema.optional(),
  }),
  z.object({
    kind: z.literal("npm"),
    packageName: z.string(),
    pluginPath: z.string(),
    registry: PluginRegistryIdentitySchema.optional(),
  }),
]);
export const PluginInstallationSchema = z.object({
  identity: PluginSourceIdentitySchema,
  currentRevision: z.string().optional(),
});
export type PluginInstallation = z.infer<typeof PluginInstallationSchema>;
export const PluginUpdateTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("git"), commit: z.string().regex(/^[0-9a-f]{40,64}$/) }),
  z.object({
    kind: z.literal("npm"),
    version: z.string().min(1),
    resolved: z.string().url(),
    integrity: z.string().min(1),
  }),
]);
export type PluginUpdateTarget = z.infer<typeof PluginUpdateTargetSchema>;
export const PluginUpdateProposalSchema = z.object({
  id: PluginIdSchema,
  expected: z.object({
    identity: PluginSourceIdentitySchema,
    installationRoot: z.string(),
    revision: z.string(),
  }),
  target: PluginUpdateTargetSchema,
});
export type PluginUpdateProposal = z.infer<typeof PluginUpdateProposalSchema>;
export const PluginUpdateSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("git"), ref: z.string().min(1) }),
  z.object({ kind: z.literal("npm"), version: z.string().min(1) }),
]);
export type PluginUpdateSelection = z.infer<typeof PluginUpdateSelectionSchema>;
export const PluginUpdatePreviewRequestSchema = z.object({
  type: z.literal("plugin.source.update.preview.request"),
  requestId: z.string(),
  pluginId: PluginIdSchema.optional(),
  target: PluginUpdateSelectionSchema.optional(),
});
export const PluginUpdateApplyRequestSchema = z.object({
  type: z.literal("plugin.source.update.apply.request"),
  requestId: z.string(),
  proposals: z.array(PluginUpdateProposalSchema).min(1),
});

function pluginIdRequest<const Type extends string>(type: Type) {
  return z.object({ type: z.literal(type), requestId: z.string(), pluginId: PluginIdSchema });
}

export const PluginReloadRequestSchema = pluginIdRequest("plugin.reload.request");
export const PluginEnableRequestSchema = pluginIdRequest("plugin.enable.request");
export const PluginDisableRequestSchema = pluginIdRequest("plugin.disable.request");
export const PluginSetRequiredRequestSchema = z.object({
  type: z.literal("plugin.set_required.request"),
  requestId: z.string(),
  pluginId: PluginIdSchema,
  required: z.boolean(),
});
export const PluginRemoveRequestSchema = pluginIdRequest("plugin.remove.request");

export const PluginRpcInvokeRequestSchema = z.object({
  type: z.literal("plugin.rpc.invoke.request"),
  requestId: z.string(),
  pluginId: PluginIdSchema,
  method: z.string().min(1),
  input: z.unknown().optional(),
});

export const PluginRpcSubscribeRequestSchema = z.object({
  type: z.literal("plugin.rpc.subscribe.request"),
  requestId: z.string(),
  pluginId: PluginIdSchema,
  method: z.string().min(1),
  input: z.unknown(),
});

export const GetDaemonConfigRequestMessageSchema = z.object({
  type: z.literal("get_daemon_config_request"),
  includeProfileUsage: z.boolean().optional(),
  requestId: z.string(),
});

export const SetDaemonConfigRequestMessageSchema = z.object({
  type: z.literal("set_daemon_config_request"),
  requestId: z.string(),
  config: MutableDaemonConfigPatchSchema,
});

export const ReadProjectConfigRequestMessageSchema = z.object({
  type: z.literal("read_project_config_request"),
  requestId: z.string(),
  repoRoot: z.string(),
});

export const WriteProjectConfigRequestMessageSchema = z.object({
  type: z.literal("write_project_config_request"),
  requestId: z.string(),
  repoRoot: z.string(),
  config: RenConfigRawSchema,
  expectedRevision: RenConfigRevisionSchema.nullable(),
});

// ============================================================================
// Dictation Streaming (lossless, resumable)
// ============================================================================

export const DictationStreamStartMessageSchema = z.object({
  type: z.literal("dictation_stream_start"),
  dictationId: z.string(),
  format: z.string(), // e.g. "audio/pcm;rate=16000;bits=16"
});

export const DictationStreamChunkMessageSchema = z.object({
  type: z.literal("dictation_stream_chunk"),
  dictationId: z.string(),
  seq: z.number().int().nonnegative(),
  audio: z.string(), // base64 encoded chunk
  format: z.string(), // e.g. "audio/pcm;rate=16000;bits=16"
});

export const DictationStreamFinishMessageSchema = z.object({
  type: z.literal("dictation_stream_finish"),
  dictationId: z.string(),
  finalSeq: z.number().int().nonnegative(),
});

export const DictationStreamCancelMessageSchema = z.object({
  type: z.literal("dictation_stream_cancel"),
  dictationId: z.string(),
});

export const CreateAgentWorktreeTargetSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("branch-off"),
    newBranch: z.string().min(1),
    base: z.string().min(1).optional(),
  }),
  z.object({
    mode: z.literal("checkout-branch"),
    branch: z.string().min(1),
  }),
  z.object({
    mode: z.literal("checkout-pr"),
    prNumber: z.number().int().positive(),
  }),
]);

export type CreateAgentWorktreeTarget = z.infer<typeof CreateAgentWorktreeTargetSchema>;

export const CreateAgentRequestMessageSchema = z.object({
  type: z.literal("create_agent_request"),
  // Legacy create_agent_request uses a separate initial-message receipt when keyed.
  idempotencyKey: z.string().min(1).max(512).optional(),
  config: AgentSessionConfigSchema,
  env: z.record(z.string(), z.string()).optional(),
  workspaceId: z.string().optional(),
  // Optional caller context lets managed CLI invocations use the same daemon-owned
  // workspace and parentage policy as agent-scoped MCP creation.
  callerAgentId: z.string().optional(),
  initialPrompt: z.string().optional(),
  clientMessageId: z.string().optional(),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  images: z.array(ImageAttachmentSchema).optional(),
  attachments: AgentAttachmentsSchema,
  worktree: CreateAgentWorktreeTargetSchema.optional(),
  autoArchive: z.boolean().optional(),
  // An ephemeral helper: the daemon never persists, lists, flags or announces
  // it, and plugin lifecycle hooks skip it. Lives on the request rather than
  // in the config schema, which is reused for updates. Retained for wire parsing;
  // public internal creation is no longer supported.
  internal: z.boolean().optional(),
  // The created agent is a background agent. A workspace this request creates inherits it.
  // Omitted on agent-scoped creation, the caller agent's own value applies.
  background: z.boolean().optional(),
  singletonKey: SingletonKeySchema.optional(),
  labels: z.record(z.string(), z.string()).default({}),
  metadata: EntityMetadataSchema.optional(),
  requestId: z.string(),
});

/** Resource IDs are optional on creation; supplied IDs retain their identity on replay. */
export const AgentCreateRequestSchema = CreateAgentRequestMessageSchema.extend({
  type: z.literal("agent.create.request"),
  agentId: z.uuid().optional(),
  attachments: z.array(AgentAttachmentSchema).optional(),
  subscribe: z.boolean().optional(),
});

export const WorkspaceInitialAgentSchema = AgentCreateRequestSchema.omit({
  type: true,
  requestId: true,
  idempotencyKey: true,
  subscribe: true,
  workspaceId: true,
  worktree: true,
  singletonKey: true,
}).extend({
  singletonKey: z.never().optional(),
});

export const CreationSubscribeRequestSchema = z.object({
  type: z.literal("creation.subscribe.request"),
  requestId: z.string(),
  kind: z.enum(["workspace", "agent"]),
  idempotencyKey: z.string().min(1).max(512),
  subscribe: z.boolean().optional(),
});

export const ListProviderModelsRequestMessageSchema = z.object({
  type: z.literal("list_provider_models_request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const ListProviderModesRequestMessageSchema = z.object({
  type: z.literal("list_provider_modes_request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const GetProvidersSnapshotRequestMessageSchema = z.object({
  type: z.literal("get_providers_snapshot_request"),
  waitFor: z.union([z.literal("all"), z.object({ provider: AgentProviderSchema })]).optional(),
  cwd: z.string().optional(),
  // COMPAT(compactProviderSnapshots): old daemons ignore this field and return a full snapshot.
  ifNoneMatch: z.string().optional(),
  // COMPAT(providerSnapshotKnownHashes): added in v0.21.3. Hashes of the snapshot bodies the
  // client holds, whichever directory they came from. Daemons before it compare only
  // `ifNoneMatch`; clients stop sending that after 2027-06-13.
  knownHashes: z.array(z.string()).optional(),
  requestId: z.string(),
});

export const RefreshProvidersSnapshotRequestMessageSchema = z.object({
  type: z.literal("refresh_providers_snapshot_request"),
  cwd: z.string().optional(),
  providers: z.array(AgentProviderSchema).optional(),
  requestId: z.string(),
});

export const ProviderDiagnosticRequestMessageSchema = z.object({
  type: z.literal("provider_diagnostic_request"),
  provider: AgentProviderSchema,
  requestId: z.string(),
});

export const ProviderInstallationInspectRequestMessageSchema = z.object({
  type: z.literal("provider.installation.inspect.request"),
  provider: AgentProviderSchema,
  /** Skip the daemon's short result cache and ask the provider again. */
  refresh: z.boolean().optional(),
  requestId: z.string(),
});

export const ProviderInstallationCheckUpdatesRequestMessageSchema = z.object({
  type: z.literal("provider.installation.check_updates.request"),
  provider: AgentProviderSchema,
  /** Skip the daemon's update-check cache and ask the provider again. */
  refresh: z.boolean().optional(),
  requestId: z.string(),
});

export const ProviderInstallationUpdateRequestMessageSchema = z.object({
  type: z.literal("provider.installation.update.request"),
  provider: AgentProviderSchema,
  requestId: z.string(),
});

export const ProviderInstallationUpdateSubscribeRequestMessageSchema = z.object({
  type: z.literal("provider.installation.update.subscribe.request"),
  provider: AgentProviderSchema,
  requestId: z.string(),
});

export const ProviderInstanceSecretsSetRequestMessageSchema = z.object({
  type: z.literal("provider.instance.secrets.set.request"),
  /** The provider instance ID. */
  provider: AgentProviderSchema,
  /** A string stores the secret for that field; null clears it. Keys left out are unchanged. */
  secrets: z.record(z.string(), z.string().nullable()),
  requestId: z.string(),
});

export const UsageListReportsRequestMessageSchema = z.object({
  type: z.literal("usage.list_reports.request"),
  agentId: z.string().optional(),
  requestId: z.string(),
  reportIds: z.array(z.string()).optional(),
  forceRefresh: z.boolean().optional(),
});

export const ResumeAgentRequestMessageSchema = z.object({
  type: z.literal("resume_agent_request"),
  handle: AgentPersistenceHandleSchema,
  agentId: z.string().optional(),
  overrides: AgentSessionConfigSchema.partial().optional(),
  requestId: z.string(),
});

export const ImportAgentRequestMessageSchema = z.object({
  type: z.literal("import_agent_request"),
  providerId: z.string().min(1),
  providerHandleId: z.string().min(1),
  cwd: z.string().optional(),
  workspaceId: z.string().optional(),
  // Import into a fresh workspace for `cwd` instead of the workspace already open there.
  // Daemons that predate this field ignore it and reuse that workspace.
  newWorkspace: z.boolean().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  requestId: z.string(),
});

export const RefreshAgentRequestMessageSchema = z.object({
  type: z.literal("refresh_agent_request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const CancelAgentRequestMessageSchema = z.object({
  type: z.literal("cancel_agent_request"),
  agentId: z.string(),
  requestId: z.string().optional(),
});

export const RestartServerRequestMessageSchema = z.object({
  type: z.literal("restart_server_request"),
  reason: z.string().optional(),
  requestId: z.string(),
  // Restart keeps terminals unless this is true. Daemons that predate
  // `features.terminalsSurviveRestart` ignore it and close terminals anyway.
  killTerminals: z.boolean().optional(),
});

export const ShutdownServerRequestMessageSchema = z.object({
  type: z.literal("shutdown_server_request"),
  requestId: z.string(),
  // Shutdown closes terminals unless this is true. Gate on
  // `features.terminalsSurviveRestart`: older daemons drop the field.
  keepTerminals: z.boolean().optional(),
});

export const AgentTimelineCursorSchema = z.object({
  epoch: z.string(),
  seq: z.number().int().nonnegative(),
});

export const FetchAgentTimelineRequestMessageSchema = z.object({
  // Best-effort turn extension on tail/before pages within the host's page budget; after catch-up stays incremental.
  wholeTurns: z.boolean().optional(),
  type: z.literal("fetch_agent_timeline_request"),
  agentId: z.string(),
  requestId: z.string(),
  direction: z.enum(["tail", "before", "after"]).optional(),
  cursor: AgentTimelineCursorSchema.optional(),
  // Maximum projected entries to return, capped by the host's page budget. 0 or omitted returns one default bounded page.
  limit: z.number().int().nonnegative().optional(),
  // Default should be projected for app timeline loading.
  projection: z.enum(["projected", "canonical"]).optional(),
  // Allow the client to merge this bounded page outside its contiguous loaded range.
  mergeWindow: z.boolean().optional(),
});

export const AgentTimelineSearchRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.search.request"),
  agentId: z.string(),
  requestId: z.string(),
  query: z.string(),
  cursor: z.number().int().nonnegative().optional(),
});

export const ProviderSubagentListRequestMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.list.request"),
  parentAgentId: z.string(),
  requestId: z.string(),
});

export const AgentBackgroundWorkListRequestMessageSchema = z.object({
  type: z.literal("agent.background_work.list.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const AgentBackgroundWorkStopRequestMessageSchema = z.object({
  type: z.literal("agent.background_work.stop.request"),
  agentId: z.string(),
  itemId: z.string(),
  stopToken: z.string(),
  requestId: z.string(),
});

export const QueuedMessageSenderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({
    kind: z.literal("agent_message"),
    agentId: z.string(),
    serverId: z.string().optional(),
    title: z.string().optional(),
  }),
  z.object({
    kind: z.literal("agent_notification"),
    agentId: z.string(),
    serverId: z.string().optional(),
    title: z.string().optional(),
    event: z.enum(["finished", "errored", "permission-required", "closed"]),
    ...ren.queuedNotificationFields,
  }),
]);

export type QueuedMessageSender = z.infer<typeof QueuedMessageSenderSchema>;

export const QueuedAgentMessagePayloadSchema = z.object({
  id: z.string(),
  seq: z.number().int().positive(),
  enqueuedAt: z.string(),
  text: z.string(),
  attachments: z.array(AgentAttachmentSchema).optional(),
  sender: QueuedMessageSenderSchema,
  held: z.boolean(),
  state: z.enum(["queued", "dispatching"]),
  // The message moves the agent to this provider before it runs.
  providerSwitch: QueuedProviderSwitchSchema.optional(),
});

export type QueuedAgentMessagePayload = z.infer<typeof QueuedAgentMessagePayloadSchema>;

export { AgentQueueCollection };

export const AgentQueueMetaSchema = z.object({ held: z.boolean() });

const AgentQueueSyncSchemas = defineSyncCollectionSchemas({
  resource: AgentQueueCollection,
  args: z.object({ agentId: z.string() }),
  item: QueuedAgentMessagePayloadSchema,
  meta: AgentQueueMetaSchema,
});

export const AgentQueueSyncRequestMessageSchema = AgentQueueSyncSchemas.request;
export const AgentQueueSyncResponseMessageSchema = AgentQueueSyncSchemas.response;
export const AgentQueueUpdateMessageSchema = AgentQueueSyncSchemas.update;

export const AgentQueueWithdrawRequestMessageSchema = z.object({
  type: z.literal("agent.queue.withdraw.request"),
  agentId: z.string(),
  messageId: z.string(),
  requestId: z.string(),
});

export const AgentQueuePromoteRequestMessageSchema = z.object({
  type: z.literal("agent.queue.promote.request"),
  agentId: z.string(),
  messageId: z.string(),
  activeTurnBehavior: ActiveTurnBehaviorSchema,
  requestId: z.string(),
});

export const ProviderSubagentTimelineRequestMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.timeline.get.request"),
  parentAgentId: z.string(),
  subagentId: z.string(),
  requestId: z.string(),
  direction: z.enum(["tail", "before", "after"]).optional(),
  cursor: AgentTimelineCursorSchema.optional(),
  limit: z.number().int().nonnegative().optional(),
});

// "current" means the daemon has this agent loaded, the epoch matches, and the cursor is at the head.
// Anything else is "behind", including an agent the daemon has not loaded.
export const TimelineFreshnessSchema = z.enum(["current", "behind"]);

export const SetAgentTimelineSubscriptionRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.set_subscription.request"),
  agentIds: z.array(z.string()),
  requestId: z.string(),
  // COMPAT(timelineFreshnessCheck): added after v0.15.3, remove after 2027-05-09.
  cursors: z.record(z.string(), AgentTimelineCursorSchema).optional(),
});

export const AgentForkContextRequestMessageSchema = z.object({
  type: z.literal("agent.fork_context.request"),
  agentId: z.string(),
  boundaryCursor: AgentTimelineCursorSchema.optional(),
  boundaryMessageId: z.string().optional(),
  portable: z.boolean().optional(),
  requestId: z.string(),
});

export const SetAgentModeRequestMessageSchema = z.object({
  type: z.literal("set_agent_mode_request"),
  agentId: z.string(),
  modeId: z.string(),
  expectedProvider: AgentProviderSchema.optional(),
  requestId: z.string(),
});

const AgentActionResponsePayloadSchema = z.object({
  requestId: z.string(),
  agentId: z.string(),
  accepted: z.boolean(),
  error: z.string().nullable(),
  notice: AgentProviderNoticeSchema.nullable().optional(),
});

export const SetAgentModeResponseMessageSchema = z.object({
  type: z.literal("set_agent_mode_response"),
  payload: AgentActionResponsePayloadSchema,
});

export const SetAgentModelRequestMessageSchema = z.object({
  type: z.literal("set_agent_model_request"),
  agentId: z.string(),
  modelId: z.string().nullable(),
  expectedProvider: AgentProviderSchema.optional(),
  requestId: z.string(),
});

export const SetAgentModelResponseMessageSchema = z.object({
  type: z.literal("set_agent_model_response"),
  payload: AgentActionResponsePayloadSchema,
});

export const SetAgentThinkingRequestMessageSchema = z.object({
  type: z.literal("set_agent_thinking_request"),
  agentId: z.string(),
  thinkingOptionId: z.string().nullable(),
  expectedProvider: AgentProviderSchema.optional(),
  requestId: z.string(),
});

export const SetAgentThinkingResponseMessageSchema = z.object({
  type: z.literal("set_agent_thinking_response"),
  payload: AgentActionResponsePayloadSchema,
});

/**
 * Every agent-config value a client can change in one shot. Each field is
 * optional and an omitted field is left alone; `null` on model and thinking
 * clears them, matching the single-field RPCs above.
 */
export const AgentConfigApplySchema = z.object({
  modelId: z.string().nullable().optional(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Maps to an options patch.
  featureValues: z.record(z.string(), z.unknown()).optional(),
  /** Patch of the agent's own options: replaces top-level keys; `null` removes the key. */
  options: ProviderOptionsSchema.optional(),
});

export type AgentConfigApply = z.infer<typeof AgentConfigApplySchema>;

/**
 * Applies a whole config bundle to one agent. The four single-field RPCs above
 * stay for individual control edits. One request prevents client interruption
 * and other mutations from interleaving between bundle steps; provider-level
 * rejection can still leave earlier steps applied.
 */
export const AgentConfigApplyRequestMessageSchema = z.object({
  type: z.literal("agent.config.apply.request"),
  agentId: z.string(),
  config: AgentConfigApplySchema,
  expectedProvider: AgentProviderSchema.optional(),
  requestId: z.string(),
});

export const AgentConfigApplyResponseMessageSchema = z.object({
  type: z.literal("agent.config.apply.response"),
  payload: AgentActionResponsePayloadSchema,
});

export const AgentDetachRequestMessageSchema = z.object({
  type: z.literal("agent.detach.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const AgentDetachResponseMessageSchema = z.object({
  type: z.literal("agent.detach.response"),
  payload: AgentActionResponsePayloadSchema,
});

export const AgentRewindModeSchema = z.enum(["conversation", "files", "both"]);

export const AgentRewindRequestMessageSchema = z.object({
  type: z.literal("agent.rewind.request"),
  agentId: z.string(),
  messageId: z.string(),
  mode: AgentRewindModeSchema,
  requestId: z.string(),
});

export const AgentRewindResponseMessageSchema = z.object({
  type: z.literal("agent.rewind.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    ok: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const AgentProviderSwitchRequestSchema = z.object({
  type: z.literal("agent.provider.switch.request"),
  requestId: z.string(),
  agentId: z.string(),
  provider: AgentProviderSchema,
  model: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(),
  /** What happens to a running turn. Defaults to "reject". "queue" is only read with `text`. */
  activeTurnBehavior: z.enum(["reject", "interrupt", "queue"]).optional(),
  // COMPAT(legacyCompoundProviderSwitch): added in v0.23.0, remove `text`, `messageId`, `images`,
  // `attachments` and "queue" after 2027-06-27. Clients before `features.imperativeProviderSwitch`
  // switch and send one prompt together; a request without `text` only switches.
  text: z.string().optional(),
  messageId: z.string().min(1).optional(),
  images: z.array(ImageAttachmentSchema).optional(),
  attachments: AgentAttachmentsSchema,
});

export const UpdateAgentResponseMessageSchema = z.object({
  type: z.literal("update_agent_response"),
  payload: AgentActionResponsePayloadSchema,
});

export const ProjectRenameResponsePayloadSchema = z.object({
  requestId: z.string(),
  projectId: z.string(),
  accepted: z.boolean(),
  customName: z.string().nullable(),
  error: z.string().nullable(),
});

export const ProjectRenameResponseSchema = z.object({
  type: z.literal("project.rename.response"),
  payload: ProjectRenameResponsePayloadSchema,
});

export const WorkspaceArchiveWarningSchema = z.object({
  message: z.string(),
  code: z.string().optional(),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  plugin: z.object({ id: z.string(), name: z.string() }).optional(),
});

export const ProjectRemoveBlockedWorkspaceSchema = z.object({
  workspaceId: z.string(),
  warnings: z.array(WorkspaceArchiveWarningSchema),
});

export const ProjectRemoveResponsePayloadSchema = z.object({
  requestId: z.string(),
  projectId: z.string(),
  accepted: z.boolean(),
  removedWorkspaceIds: z.array(z.string()).default([]),
  error: z.string().nullable(),
  // COMPAT(workspaceArchiveWarnings): added in v0.22.0.
  blocked: z.array(ProjectRemoveBlockedWorkspaceSchema).optional(),
});

export const ProjectRemoveResponseSchema = z.object({
  type: z.literal("project.remove.response"),
  payload: ProjectRemoveResponsePayloadSchema,
});

export const WorkspaceTitleSetResponsePayloadSchema = z.object({
  requestId: z.string(),
  workspaceId: z.string(),
  accepted: z.boolean(),
  title: z.string().nullable(),
  error: z.string().nullable(),
});

export const WorkspaceTitleSetResponseSchema = z.object({
  type: z.literal("workspace.title.set.response"),
  payload: WorkspaceTitleSetResponsePayloadSchema,
});

export const AgentMetadataUpdateResponseSchema = z.object({
  type: z.literal("agent.metadata.update.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    accepted: z.boolean(),
    metadata: EntityMetadataSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const WorkspaceMetadataUpdateResponseSchema = z.object({
  type: z.literal("workspace.metadata.update.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    accepted: z.boolean(),
    metadata: EntityMetadataSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const WorkspaceBaseBranchSetResponseSchema = z.object({
  type: z.literal("workspace.base_branch.set.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    accepted: z.boolean(),
    baseRef: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const WorkspaceRecoveryStateSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("recoverable"),
    workspaceId: z.string(),
    workspaceName: z.string(),
    action: z.string(),
    branch: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("unavailable"),
    workspaceId: z.string(),
    reason: z.string(),
    message: z.string(),
  }),
]);

export const WorkspaceRecoveryInspectResponseSchema = z.object({
  type: z.literal("workspace.recovery.inspect.response"),
  payload: z.object({
    requestId: z.string(),
    state: WorkspaceRecoveryStateSchema,
  }),
});

export const WorkspaceRecoveryRestoreResponseSchema = z.object({
  type: z.literal("workspace.recovery.restore.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    accepted: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const ArchivedWorkspacePayloadSchema = z.object({
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  name: z.string(),
  branch: z.string().nullable(),
  archivedAt: z.string(),
  // The agent used last, then the agents whose title matched the query.
  agents: z.array(z.object({ id: z.string(), title: z.string().nullable(), provider: z.string() })),
});

export { LiveHeartbeatCollection };

const LiveHeartbeatSyncSchemas = defineSyncCollectionSchemas({
  resource: LiveHeartbeatCollection,
  args: z.object({}),
  item: ScheduleSummarySchema,
});

export const LiveHeartbeatSyncRequestMessageSchema = LiveHeartbeatSyncSchemas.request;
export const LiveHeartbeatSyncResponseMessageSchema = LiveHeartbeatSyncSchemas.response;
export const LiveHeartbeatUpdateMessageSchema = LiveHeartbeatSyncSchemas.update;

export const WorkspaceArchiveListResponseSchema = z.object({
  type: z.literal("workspace.archive.list.response"),
  payload: z.object({
    requestId: z.string(),
    workspaces: z.array(ArchivedWorkspacePayloadSchema),
    // The list was cut at `limit`.
    hasMore: z.boolean(),
  }),
});

export const WorkspaceArchiveInspectResponseSchema = z.object({
  type: z.literal("workspace.archive.inspect.response"),
  payload: z.object({
    requestId: z.string(),
    results: z.array(
      z.object({
        workspaceId: z.string(),
        warnings: z.array(WorkspaceArchiveWarningSchema),
        error: z.string().nullable(),
      }),
    ),
    error: z.string().nullable(),
  }),
});

export const AgentPermissionResponseMessageSchema = z.object({
  type: z.literal("agent_permission_response"),
  agentId: z.string(),
  requestId: z.string(),
  response: AgentPermissionResponseSchema,
});

const CheckoutErrorCodeSchema = z.enum([
  "NOT_GIT_REPO",
  "NOT_ALLOWED",
  "UNKNOWN",
]);

const CheckoutErrorSchema = z.object({
  code: CheckoutErrorCodeSchema,
  message: z.string(),
});

export const DiffEndpointSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rev"), rev: z.string() }),
  z.object({ kind: z.literal("index") }),
  z.object({ kind: z.literal("worktree") }),
  z.object({ kind: z.literal("empty") }),
]);
export const DiffErrorSchema = z.object({
  code: z.enum([
    "NOT_GIT_REPO",
    "REF_NOT_FOUND",
    "INVALID_COMPARE",
    "TOO_MANY_SUBSCRIPTIONS",
    "UNKNOWN",
  ]),
  message: z.string(),
});
export const DiffSubscribeRequestSchema = z.object({
  type: z.literal("diff.subscribe.request"),
  requestId: z.string(),
  cwd: z.string(),
  base: DiffEndpointSchema,
  head: DiffEndpointSchema,
  mergeBase: z.boolean().optional(),
  ignoreWhitespace: z.boolean().optional(),
  includeBodies: z.boolean().optional(),
});
export const DiffSubscribeResponseSchema = z.object({
  type: z.literal("diff.subscribe.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string(),
    slot: z.number().int().min(0).max(255),
    error: DiffErrorSchema.nullable(),
  }),
});
export type DiffEndpoint = z.infer<typeof DiffEndpointSchema>;
export type DiffError = z.infer<typeof DiffErrorSchema>;
export type DiffSubscribeRequest = z.infer<typeof DiffSubscribeRequestSchema>;
export type DiffSubscribeResponse = z.infer<typeof DiffSubscribeResponseSchema>;

export const CheckoutStatusRequestSchema = z.object({
  type: z.literal("checkout_status_request"),
  cwd: z.string(),
  requestId: z.string(),
});

const CheckoutCommitFileSchema = z.object({
  path: z.string(),
  additions: z.number(),
  deletions: z.number(),
  status: z.enum(["added", "modified", "deleted", "renamed"]).optional(),
});

const CheckoutCommitSchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  subject: z.string(),
  authorName: z.string(),
  authorDate: z.string(), // ISO 8601
  isOnRemote: z.boolean(), // false = local-only (unpushed)
  // COMPAT(commitBaseClassification): added in v0.2.0, remove optional after 2027-01-23.
  isOnBase: z.boolean().optional(),
  files: z.array(CheckoutCommitFileSchema),
});

export const CheckoutCommitsListRequestSchema = z.object({
  type: z.literal("checkout.commits.list.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const CheckoutCommitFileDiffRequestSchema = z.object({
  type: z.literal("checkout.commits.file_diff.request"),
  cwd: z.string(),
  ignoreWhitespace: z.boolean().optional(),
  sha: z.string(),
  path: z.string(),
  requestId: z.string(),
});

export const BranchSuggestionsRequestSchema = z.object({
  type: z.literal("branch_suggestions_request"),
  cwd: z.string(),
  query: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  refMode: z.literal("exact").optional(),
  requestId: z.string(),
});

export const DirectorySuggestionsRequestSchema = z.object({
  type: z.literal("directory_suggestions_request"),
  query: z.string(),
  limit: z.number().int().min(1).max(100).optional(),
  requestId: z.string(),
});

export const FirstAgentContextSchema = z.object({
  prompt: z.string().optional(),
  attachments: AgentAttachmentsSchema,
});

export const WorkspaceSetupSubscribeRequestSchema = z.object({
  type: z.literal("workspace.setup.subscribe.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const WorkspaceSetupRunRequestSchema = z.object({
  type: z.literal("workspace.setup.run.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const OpenProjectRequestSchema = z.object({
  type: z.literal("open_project_request"),
  // Path used only for workspace lookup/creation. Use the returned workspace.id for all subsequent references.
  cwd: z.string(),
  requestId: z.string(),
});

// Smallest shorthand repo path is "a/b": owner, slash, repository.
const MIN_REPOSITORY_PATH_LENGTH = 3;

export const ProjectAddRequestSchema = z.object({
  type: z.literal("project.add.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const ProjectCreateDirectoryRequestSchema = z.object({
  type: z.literal("project.create_directory.request"),
  parentPath: z.string(),
  name: z.string(),
  requestId: z.string(),
});

export const GithubRepositorySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  nameWithOwner: z.string().min(MIN_REPOSITORY_PATH_LENGTH),
  description: z.string().nullable(),
  visibility: z.enum(["public", "private", "internal"]),
  updatedAt: z.string(),
  cloneUrl: z.string().min(MIN_REPOSITORY_PATH_LENGTH),
});

export const WorkspaceGithubSearchRepositoriesRequestSchema = z.object({
  type: z.literal("workspace.github.search_repositories.request"),
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
  requestId: z.string(),
});

export const ProjectGithubCloneProtocolSchema = z.enum(["https", "ssh"]);

export const ProjectGithubCloneRequestSchema = z.object({
  type: z.literal("project.github.clone.request"),
  repo: z.string().trim().min(MIN_REPOSITORY_PATH_LENGTH),
  cloneProtocol: ProjectGithubCloneProtocolSchema.optional(),
  targetDirectory: z.string().trim().min(1),
  requestId: z.string(),
});

export const ArchiveWorkspaceRequestSchema = z.object({
  type: z.literal("archive_workspace_request"),
  workspaceId: z.string(),
  force: z.boolean().optional(),
  requestId: z.string(),
});

// Create a new workspace record. Unlike open_project, this never deduplicates by
// directory: it always produces a fresh workspace. The source discriminates
// between an existing local directory and a newly created ren-daemon worktree.
export const WorkspaceCreateRequestSchema = z.object({
  type: z.literal("workspace.create.request"),
  workspaceId: z
    .string()
    .regex(/^wks_[a-f0-9]{16}$/)
    .optional(),
  agent: WorkspaceInitialAgentSchema.optional(),
  subscribe: z.boolean().optional(),
  requestId: z.string(),
  idempotencyKey: z.string().min(1).max(512).optional(),
  // Optional user-set title applied to the created workspace.
  title: z.string().optional(),
  metadata: EntityMetadataSchema.optional(),
  // Optional prompt context for workspace-level name/branch generation.
  firstAgentContext: FirstAgentContextSchema.optional(),
  // Retained for wire parsing; public internal creation is no longer supported.
  internal: z.boolean().optional(),
  background: z.boolean().optional(),
  callerAgentId: z.string().optional(),
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("directory"),
      // Path of the existing checkout/directory to back the workspace.
      path: z.string(),
      projectId: z.string().optional(),
      reuseExisting: z.boolean().optional(),
    }),
    z.object({
      // Daemon allocates an isolated directory under $REN_DAEMON_HOME/workspaces/<workspaceId>.
      kind: z.literal("managed_directory"),
    }),
    z.object({
      kind: z.literal("worktree"),
      // The project whose repo the worktree is cut from.
      cwd: z.string().optional(),
      projectId: z.string().optional(),
      action: z.enum(["branch-off", "checkout"]).optional(),
      // Target branch for checkout, or base ref for branch-off.
      refName: z.string().min(1).optional(),
      baseBranch: z.string().optional(),
      // New branch name for branch-off. The worktree path may use a different slug.
      branchName: z.string().min(1).optional(),
      checkoutSource: ChangeRequestCheckoutSourceSchema.optional(),
      // COMPAT(githubPrNumber): legacy GitHub checkout input retained when
      // checkoutSource shipped in v0.2.0-beta.1. Remove after 2027-01-17 once
      // the supported client floor is >= v0.2.0.
      githubPrNumber: z.number().int().positive().optional(),
      worktreeSlug: z.string().optional(),
    }),
  ]),
});

const DiffLineSchema = z.object({
  type: z.enum(["add", "remove", "context", "header"]),
  content: z.string(),
});

const DiffHunkSchema = z.object({
  oldStart: z.number(),
  oldCount: z.number(),
  newStart: z.number(),
  newCount: z.number(),
  lines: z.array(DiffLineSchema),
});

const ParsedDiffFileSchema = z.object({
  path: z.string(),
  // COMPAT(diffOldPath): added in v0.3.0, remove gate after 2027-02-09.
  oldPath: z.string().optional(),
  isNew: z.boolean(),
  isDeleted: z.boolean(),
  additions: z.number(),
  deletions: z.number(),
  hunks: z.array(DiffHunkSchema),
  status: z.enum(["ok", "too_large", "binary"]).optional(),
});

const FileExplorerEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["file", "directory"]),
  size: z.number(),
  modifiedAt: z.string(),
});

const FileExplorerDirectorySchema = z.object({
  path: z.string(),
  entries: z.array(FileExplorerEntrySchema),
});

export const FileExplorerRequestSchema = z.object({
  type: z.literal("file_explorer_request"),
  cwd: z.string(),
  path: z.string().optional(),
  mode: z.enum(["list", "file"]),
  requestId: z.string(),
  maxBytes: z.number().int().positive().optional(),
});

export const MAX_UPLOADED_IMAGE_BYTES = 50 * 1024 * 1024;
const utf8Encoder = new TextEncoder();

export const FileUploadRequestSchema = z.object({
  type: z.literal("file.upload.request"),
  fileName: z.string().min(1).max(1024),
  mimeType: z.string().min(1).max(255),
  size: z.number().int().nonnegative().max(MAX_UPLOADED_IMAGE_BYTES),
  modifiedAt: z.string().max(128),
  requestId: z.string().min(1).max(255).refine((id) => utf8Encoder.encode(id).length <= 255),
});

export const ClearAgentAttentionMessageSchema = z.object({
  type: z.literal("clear_agent_attention"),
  agentId: z.union([z.string(), z.array(z.string())]),
  requestId: z.string().optional(),
});

export const PingMessageSchema = z.object({
  type: z.literal("ping"),
  requestId: z.string(),
  clientSentAt: z.number().int().optional(),
});

const ListCommandsDraftConfigSchema = z.object({
  provider: AgentProviderSchema,
  cwd: z.string(),
  modeId: z.string().optional(),
  model: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Folded into providerOptions.
  featureValues: z.record(z.string(), z.unknown()).optional(),
  providerOptions: ProviderOptionsSchema.optional(),
});

export const ProviderControlsListRequestMessageSchema = z.object({
  type: z.literal("provider.controls.list.request"),
  draftConfig: ListCommandsDraftConfigSchema,
  requestId: z.string(),
});

export const ListCommandsRequestSchema = z.object({
  type: z.literal("list_commands_request"),
  agentId: z.string().optional(),
  draftConfig: ListCommandsDraftConfigSchema.optional(),
  requestId: z.string(),
});

// ============================================================================
// Terminal Messages
// ============================================================================

export const ListTerminalsRequestSchema = z.object({
  type: z.literal("list_terminals_request"),
  cwd: z.string().optional(),
  workspaceId: z.string().optional(),
  requestId: z.string(),
});

export const SubscribeTerminalsRequestSchema = z.object({
  type: z.literal("subscribe_terminals_request"),
  requestId: z.string().optional(),
  cwd: z.string().optional(),
  workspaceId: z.string().optional(),
});

export const TerminalDefaultColorsSchema = z.object({
  foreground: HexColorSchema,
  background: HexColorSchema,
  cursor: HexColorSchema.optional(),
});

export type TerminalDefaultColors = z.infer<typeof TerminalDefaultColorsSchema>;

export const CreateTerminalRequestSchema = z.object({
  type: z.literal("create_terminal_request"),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  name: z.string().optional(),
  // The new terminal's id, chosen by the client so it can refer to the terminal before the host
  // answers. Opaque; the charset keeps it safe in env vars, URLs and logs. Omitted by CLI/MCP/older
  // clients, and the host picks one. A taken id is answered with error "terminal_id_in_use".
  // Gate: server_info.features.terminalCreateWithId.
  terminalId: z
    .string()
    .regex(TERMINAL_ID_PATTERN)
    .optional(),
  agentId: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  // Initial active palette sent by the client when this terminal is created so
  // OSC 10/11/12 queries, DSR 996/997, and COLORFGBG match the active theme from
  // the first byte. Omitted by CLI/MCP/older clients, which retain dark defaults.
  defaultColors: TerminalDefaultColorsSchema.optional(),
  // Initial PTY size. Added in v0.1.107; the app no longer sends it (the estimate cache that fed
  // it was removed — the pane-focus resize claim sizes the PTY instead). Kept and honored
  // permanently: released v0.1.107 clients still send it, and programmatic callers may pass an
  // exact size. Daemons without it start at 80x24 and the first resize corrects that.
  size: z
    .object({
      rows: z.number().int().positive(),
      cols: z.number().int().positive(),
    })
    .optional(),
  requestId: z.string(),
});

export const RenameTerminalRequestSchema = z.object({
  type: z.literal("terminal.rename.request"),
  terminalId: z.string(),
  title: z.string(),
  requestId: z.string(),
});

export const SubscribeTerminalRequestSchema = z.object({
  type: z.literal("subscribe_terminal_request"),
  terminalId: z.string(),
  requestId: z.string(),
  restore: z
    .object({
      mode: z.enum(["live", "visible-snapshot", "full-snapshot"]),
      scrollbackLines: z.number().int().nonnegative().optional(),
      size: z
        .object({
          rows: z.number().int().positive(),
          cols: z.number().int().positive(),
        })
        .optional(),
    })
    .optional(),
  answersQueries: z.boolean().optional(),
});

const TerminalClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string() }),
  z.object({ type: z.literal("query_reply"), data: z.string() }),
  z.object({
    type: z.literal("resize"),
    rows: z.number(),
    cols: z.number(),
    intent: z.enum(["claim", "update"]).optional(),
  }),
  z.object({
    type: z.literal("mouse"),
    row: z.number(),
    col: z.number(),
    button: z.number(),
    action: z.enum(["down", "up", "move"]),
  }),
  z.object({
    type: z.literal("palette"),
    defaultColors: TerminalDefaultColorsSchema,
    intent: z.enum(["claim", "update"]).optional(),
  }),
]);

export const TerminalInputSchema = z.object({
  type: z.literal("terminal_input"),
  terminalId: z.string(),
  message: TerminalClientMessageSchema,
});

export const KillTerminalRequestSchema = z.object({
  type: z.literal("kill_terminal_request"),
  terminalId: z.string(),
  requestId: z.string(),
});

export const CaptureTerminalRequestSchema = z.object({
  type: z.literal("capture_terminal_request"),
  terminalId: z.string(),
  start: z.number().int().optional(),
  end: z.number().int().optional(),
  stripAnsi: z.boolean().default(true),
  requestId: z.string(),
});

// These connection event streams have no directory bootstrap or timeline membership.
export const SessionEventSubscriptionSchema = z.enum([
  "project.update",
  "providers_snapshot_update",
  "agent_permission_request",
  "agent_permission_resolved",
  "workspace_setup_progress",
  "agent.provider_subagents.update",
  "agent.background_work.update",
  "plugin.notification",
  "status.server_info",
  "status.daemon_config_changed",
  "status.plugin_catalog_changed",
  "status.plugin_settings_changed",
  // COMPAT(usageReportUpdates): subscribe only when server_info.features.usageReportUpdates.
  "status.usage_report_changed",
]);
export type SessionEventSubscription = z.infer<typeof SessionEventSubscriptionSchema>;
export const SessionEventsSetSubscriptionRequestSchema = z.object({
  type: z.literal("session.events.set_subscription.request"),
  requestId: z.string(),
  events: z.array(SessionEventSubscriptionSchema),
});
export const SessionEventsSetSubscriptionResponseSchema = z.object({
  type: z.literal("session.events.set_subscription.response"),
  payload: z.object({ requestId: z.string(), subscriptionId: z.string().optional() }),
});

export const SubscriptionReleaseRequestSchema = z.object({
  type: z.literal("subscription.release.request"),
  requestId: z.string(),
  subscriptionId: z.string(),
});
export const SubscriptionReleaseResponseSchema = z.object({
  type: z.literal("subscription.release.response"),
  payload: z.object({ requestId: z.string(), subscriptionId: z.string() }),
});

export const AuthenticationListSourcesRequestSchema = z.object({
  type: z.literal("authentication.list_sources.request"),
  requestId: z.string(),
  subscribe: z.boolean().optional(),
});
export const AuthenticationListSourcesResponseSchema = z.object({
  type: z.literal("authentication.list_sources.response"),
  payload: z.object({
    requestId: z.string(),
    sources: z.array(AuthSourceSchema),
    subscriptionId: z.string().optional(),
  }),
});
export const AuthenticationStartRequestSchema = z.object({
  type: z.literal("authentication.start.request"),
  requestId: z.string(),
  sourceId: z.string(),
  methodId: z.string(),
  isLocalClient: z.boolean().optional(),
});
export const AuthenticationStartResponseSchema = z.object({
  type: z.literal("authentication.start.response"),
  payload: z.object({ requestId: z.string(), attempt: AuthAttemptSchema }),
});
export const AuthenticationObserveAttemptRequestSchema = z.object({
  type: z.literal("authentication.observe_attempt.request"),
  requestId: z.string(),
  attemptId: z.string(),
});
export const AuthenticationObserveAttemptResponseSchema = z.object({
  type: z.literal("authentication.observe_attempt.response"),
  payload: z.object({
    requestId: z.string(),
    attempt: AuthAttemptSchema,
    subscriptionId: z.string(),
  }),
});
export const AuthenticationInputRequestSchema = z.object({
  type: z.literal("authentication.input.request"),
  requestId: z.string(),
  attemptId: z.string(),
  promptId: z.string(),
  value: z.string().max(16384),
});
export const AuthenticationInputResponseSchema = z.object({
  type: z.literal("authentication.input.response"),
  payload: z.object({ requestId: z.string(), attempt: AuthAttemptSchema }),
});
export const AuthenticationCancelRequestSchema = z.object({
  type: z.literal("authentication.cancel.request"),
  requestId: z.string(),
  attemptId: z.string(),
});
export const AuthenticationCancelResponseSchema = z.object({
  type: z.literal("authentication.cancel.response"),
  payload: z.object({
    requestId: z.string(),
    attempt: AuthAttemptSchema,
    outcome: z.enum(["cancelled", "too_late", "terminal"]),
  }),
});
export const AuthenticationDisconnectRequestSchema = z.object({
  type: z.literal("authentication.disconnect.request"),
  requestId: z.string(),
  sourceId: z.string(),
});
export const AuthenticationDisconnectResponseSchema = z.object({
  type: z.literal("authentication.disconnect.response"),
  payload: z.object({ requestId: z.string() }),
});
export const AuthenticationRevokeRequestSchema = z.object({
  type: z.literal("authentication.revoke.request"),
  requestId: z.string(),
  sourceId: z.string(),
});
export const AuthenticationRevokeResponseSchema = z.object({
  type: z.literal("authentication.revoke.response"),
  payload: z.object({ requestId: z.string() }),
});
export const AuthenticationSourcesUpdateSchema = z.object({
  type: z.literal("authentication.sources.update"),
  payload: z.object({ subscriptionId: z.string(), sources: z.array(AuthSourceSchema) }),
});
export const AuthenticationAttemptUpdateSchema = z.object({
  type: z.literal("authentication.attempt.update"),
  payload: z.object({ subscriptionId: z.string(), attempt: AuthAttemptSchema }),
});

export const SessionInboundMessageSchema = z.discriminatedUnion("type", [
  DaemonClientsListRequestSchema,
  HostsListRequestSchema,
  HostsAddRequestSchema,
  HostsUpdateRequestSchema,
  HostsSetLabelRequestSchema,
  HostsRemoveRequestSchema,
  HostsLinkOpenRequestSchema,
  HostsLinkAckSchema,
  HostsRouteOpenRequestSchema,
  HostsRouteFrameRequestSchema,
  HostsRouteCloseRequestSchema,
  AccessStatusGetRequestSchema,
  AccessPolicySetRequestSchema,
  AccessAccountsListRequestSchema,
  AccessAccountUpdateRequestSchema,
  AccessAccountAvatarSetRequestSchema,
  AccessAccountAvatarGetRequestSchema,
  AccessAccountRevokeRequestSchema,
  AccessAccountUpsertExternalRequestSchema,
  AccessCredentialRevokeRequestSchema,
  AccessInvitationCreateRequestSchema,
  AccessInvitationListRequestSchema,
  AccessInvitationRevokeRequestSchema,
  AccessSessionEvictRequestSchema,
  AccessSessionSetScopeRequestSchema,
  AuthenticationListSourcesRequestSchema,
  AuthenticationStartRequestSchema,
  AuthenticationObserveAttemptRequestSchema,
  AuthenticationInputRequestSchema,
  AuthenticationCancelRequestSchema,
  AuthenticationDisconnectRequestSchema,
  AuthenticationRevokeRequestSchema,
  SubscriptionReleaseRequestSchema,
  SessionEventsSetSubscriptionRequestSchema,
  FetchAgentsRequestMessageSchema,
  FetchAgentHistoryRequestMessageSchema,
  FetchRecentProviderSessionsRequestMessageSchema,
  FetchWorkspacesRequestMessageSchema,
  FetchWorkspaceRequestMessageSchema,
  ProjectListRequestMessageSchema,
  FetchAgentRequestMessageSchema,
  DeleteAgentRequestMessageSchema,
  ArchiveAgentRequestMessageSchema,
  UpdateAgentRequestMessageSchema,
  ProjectRenameRequestSchema,
  ...ren.renRequests,
  ProjectRemoveRequestSchema,
  WorkspaceTitleSetRequestSchema,
  AgentMetadataUpdateRequestSchema,
  WorkspaceMetadataUpdateRequestSchema,
  WorkspaceBaseBranchSetRequestSchema,
  WorkspaceRecoveryInspectRequestSchema,
  WorkspaceRecoveryRestoreRequestSchema,
  WorkspaceArchiveListRequestSchema,
  WorkspaceArchiveInspectRequestSchema,
  SendAgentMessageRequestSchema,
  AgentProviderSwitchRequestSchema,
  WaitForFinishRequestSchema,
  DaemonGetStatusRequestSchema,
  DaemonConfigReloadRequestSchema,
  DaemonAuthPasswordSetRequestSchema,
  DiagnosticsRequestSchema,
  PluginListRequestSchema,
  PluginLogsGetRequestSchema,
  PluginDirectoryInstallRequestSchema,
  PluginSourceInstallRequestSchema,
  PluginUpdatePreviewRequestSchema,
  PluginUpdateApplyRequestSchema,
  PluginReloadRequestSchema,
  PluginEnableRequestSchema,
  PluginDisableRequestSchema,
  PluginSetRequiredRequestSchema,
  PluginRemoveRequestSchema,
  PluginRpcInvokeRequestSchema,
  PluginRpcSubscribeRequestSchema,
  GetDaemonConfigRequestMessageSchema,
  SetDaemonConfigRequestMessageSchema,
  ReadProjectConfigRequestMessageSchema,
  WriteProjectConfigRequestMessageSchema,
  DictationStreamStartMessageSchema,
  DictationStreamChunkMessageSchema,
  DictationStreamFinishMessageSchema,
  DictationStreamCancelMessageSchema,
  ListProviderModelsRequestMessageSchema,
  ListProviderModesRequestMessageSchema,
  ProviderControlsListRequestMessageSchema,
  GetProvidersSnapshotRequestMessageSchema,
  RefreshProvidersSnapshotRequestMessageSchema,
  ProviderDiagnosticRequestMessageSchema,
  ProviderInstallationInspectRequestMessageSchema,
  ProviderInstallationCheckUpdatesRequestMessageSchema,
  ProviderInstallationUpdateRequestMessageSchema,
  ProviderInstallationUpdateSubscribeRequestMessageSchema,
  ProviderInstanceSecretsSetRequestMessageSchema,
  UsageListReportsRequestMessageSchema,
  ResumeAgentRequestMessageSchema,
  ImportAgentRequestMessageSchema,
  RefreshAgentRequestMessageSchema,
  CancelAgentRequestMessageSchema,
  ShutdownServerRequestMessageSchema,
  RestartServerRequestMessageSchema,
  FetchAgentTimelineRequestMessageSchema,
  AgentTimelineSearchRequestMessageSchema,
  ProviderSubagentListRequestMessageSchema,
  AgentBackgroundWorkListRequestMessageSchema,
  AgentBackgroundWorkStopRequestMessageSchema,
  AgentQueueSyncRequestMessageSchema,
  LiveHeartbeatSyncRequestMessageSchema,
  AgentQueueWithdrawRequestMessageSchema,
  AgentQueuePromoteRequestMessageSchema,
  ProviderSubagentTimelineRequestMessageSchema,
  SetAgentTimelineSubscriptionRequestMessageSchema,
  AgentForkContextRequestMessageSchema,
  SetAgentModeRequestMessageSchema,
  SetAgentModelRequestMessageSchema,
  SetAgentThinkingRequestMessageSchema,
  AgentConfigApplyRequestMessageSchema,
  AgentDetachRequestMessageSchema,
  AgentRewindRequestMessageSchema,
  AgentPermissionResponseMessageSchema,
  DiffSubscribeRequestSchema,
  CheckoutStatusRequestSchema,
  CheckoutCommitsListRequestSchema,
  CheckoutCommitFileDiffRequestSchema,
  BranchSuggestionsRequestSchema,
  DirectorySuggestionsRequestSchema,
  WorkspaceSetupSubscribeRequestSchema,
  WorkspaceSetupRunRequestSchema,
  OpenProjectRequestSchema,
  ProjectAddRequestSchema,
  ProjectCreateDirectoryRequestSchema,
  WorkspaceGithubSearchRepositoriesRequestSchema,
  ProjectGithubCloneRequestSchema,
  ArchiveWorkspaceRequestSchema,
  WorkspaceCreateRequestSchema,
  AgentCreateRequestSchema,
  CreationSubscribeRequestSchema,
  FileExplorerRequestSchema,
  FileUploadRequestSchema,
  ClearAgentAttentionMessageSchema,
  PingMessageSchema,
  ListCommandsRequestSchema,
  ListTerminalsRequestSchema,
  SubscribeTerminalsRequestSchema,
  CreateTerminalRequestSchema,
  RenameTerminalRequestSchema,
  SubscribeTerminalRequestSchema,
  TerminalInputSchema,
  KillTerminalRequestSchema,
  CaptureTerminalRequestSchema,
  ScheduleCreateRequestSchema,
  ScheduleListRequestSchema,
  SpeechLocalModelsListRequestSchema,
  SpeechLocalModelsDownloadRequestSchema,
  SpeechLocalModelsDeleteRequestSchema,
  ScheduleInspectRequestSchema,
  SchedulePauseRequestSchema,
  ScheduleResumeRequestSchema,
  ScheduleDeleteRequestSchema,
  ScheduleRunOnceRequestSchema,
  ScheduleUpdateRequestSchema,
]);

export type SessionInboundMessage = z.infer<typeof SessionInboundMessageSchema>;

// ============================================================================
// Session Outbound Messages (Session emits these)
// ============================================================================

export const DictationStreamAckMessageSchema = z.object({
  type: z.literal("dictation_stream_ack"),
  payload: z.object({
    dictationId: z.string(),
    ackSeq: z.number().int(),
  }),
});

export const DictationStreamFinishAcceptedMessageSchema = z.object({
  type: z.literal("dictation_stream_finish_accepted"),
  payload: z.object({
    dictationId: z.string(),
    timeoutMs: z.number().int().positive(),
  }),
});

export const DictationStreamPartialMessageSchema = z.object({
  type: z.literal("dictation_stream_partial"),
  payload: z.object({
    dictationId: z.string(),
    text: z.string(),
  }),
});

export const DictationStreamFinalMessageSchema = z.object({
  type: z.literal("dictation_stream_final"),
  payload: z.object({
    dictationId: z.string(),
    text: z.string(),
  }),
});

export const DictationStreamErrorMessageSchema = z.object({
  type: z.literal("dictation_stream_error"),
  payload: z.object({
    dictationId: z.string(),
    error: z.string(),
    retryable: z.boolean(),
    reasonCode: z.string().optional(),
    missingModelIds: z.array(z.string()).optional(),
  }),
});

export const ServerCapabilityStateSchema = z.object({
  enabled: z.boolean(),
  reason: z.string(),
});

export const ServerVoiceCapabilitiesSchema = z.object({
  dictation: ServerCapabilityStateSchema,
});

export const ServerCapabilitiesSchema = z
  .object({
    voice: ServerVoiceCapabilitiesSchema.optional(),
  })
  .passthrough();

const ServerInfoHostnameSchema = z.unknown().transform((value): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
});

const ServerInfoVersionSchema = z.unknown().transform((value): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
});

const ServerCapabilitiesFromUnknownSchema = z
  .unknown()
  .optional()
  .transform((value): z.infer<typeof ServerCapabilitiesSchema> | undefined => {
    if (value === undefined) {
      return undefined;
    }
    const parsed = ServerCapabilitiesSchema.safeParse(value);
    if (!parsed.success) {
      return undefined;
    }
    return parsed.data;
  });

export const ServerInfoStatusPayloadSchema = z
  .object({
    status: z.literal("server_info"),
    protocolVersion: z.number().int().optional(),
    serverId: z.string().trim().min(1),
    hostname: ServerInfoHostnameSchema.optional(),
    version: ServerInfoVersionSchema.optional(),
    ...ren.buildFields,
    homeDir: z.string().optional(),
    // Authenticated producer for host registration ownership, separate from admission authority.
    sourceId: z.string().optional(),
    // COMPAT(sessionPermissions): optional while clients support older daemons.
    permissions: z.array(DaemonPermissionSchema).optional(),
    passwordConfigured: z.boolean().optional(),
    passwordManagedByEnv: z.boolean().optional(),
    localCredentialAuth: z.boolean().optional(),
    currentAccount: z
      .object({
        id: z.string(),
        label: z.string(),
        avatarRevision: z.string().nullable(),
      })
      .optional(),
    // The device credential this connection was admitted with; null when it was admitted without one.
    // COMPAT(currentCredentialId): added in v0.22.4, remove optional parsing after 2027-06-22.
    currentCredentialId: z.string().nullable().optional(),
    capabilities: ServerCapabilitiesFromUnknownSchema.optional(),
    // COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
    features: z
      .object({
        // COMPAT(workspaceRequestReceipts): added in v0.8.0; remove gate after 2027-03-07.
        workspaceRequestReceipts: z.boolean().optional(),
        // COMPAT(terminalCreateWithId): added in v0.23.0, remove gate after 2027-06-26.
        terminalCreateWithId: z.boolean().optional(),
        // COMPAT(toolPolicyEvaluation): added in v0.21.0; remove gate after 2027-06-08.
        // The daemon answers permission requests from `toolPolicy` for every provider.
        toolPolicyEvaluation: z.boolean().optional(),
        // COMPAT(internalAgents): added in v0.9.0; remove gate after 2027-03-17.
        internalAgents: z.boolean().optional(),
        // COMPAT(internalWorkspaces): added in v0.9.0; remove gate after 2027-03-17.
        internalWorkspaces: z.boolean().optional(),
        backgroundWorkspaces: z.boolean().optional(),
        // COMPAT(backgroundAgents): added in v0.15.0; remove gate after 2027-05-03.
        backgroundAgents: z.boolean().optional(),
        providersSnapshot: z.boolean().optional(),
        connectedHosts: z.boolean().optional(),
        hostMultiplexing: z.boolean().optional(),
        // COMPAT(usageSetting): added in v0.14, remove after 2027-05-01.
        usageSetting: z.boolean().optional(),
        usageSources: z.boolean().optional(),
        // COMPAT(daemonToolsConfig): added in v0.18.2, remove gate after 2027-06-01.
        daemonToolsConfig: z.boolean().optional(),
        // COMPAT(providerInstallation): added in v0.17.0, remove gate after 2027-05-13.
        providerInstallation: z.boolean().optional(),
        // COMPAT(pluginAuthentication): added in v0.21.4, remove gate after 2027-06-15.
        pluginAuthentication: z.boolean().optional(),
        // COMPAT(providerInstances): added in v0.23.0, remove gate after 2027-06-22.
        providerInstances: z.boolean().optional(),
        // COMPAT(providerOrder): added in v0.23.0, remove gate after 2027-06-25.
        // The host lists providers by their `order`. Older hosts ignore it.
        providerOrder: z.boolean().optional(),
        // COMPAT(providersSnapshotCwd): added in v0.3.2, remove gate after 2027-02-10.
        providersSnapshotCwd: z.boolean().optional(),
        // COMPAT(archivedAgentsFilter): added in v0.21.0, remove gate after 2027-06-08.
        archivedAgentsFilter: z.boolean().optional(),
        terminalCollection: z.boolean().optional(),
        // COMPAT(workspaceBaseBranch): added after v0.11.2, remove gate after 2027-10-14.
        workspaceBaseBranch: z.boolean().optional(),
        // COMPAT(workspaceSetupRun): added in v0.8.0, remove gate after 2027-09-02.
        workspaceSetupRun: z.boolean().optional(),
        // COMPAT(workspaceTerminals): added in v0.8.0, remove gate after 2027-09-05.
        workspaceTerminals: z.boolean().optional(),
        // COMPAT(daemonStatusRpc): added in v0.1.76, remove gate after 2026-11-18.
        daemonStatusRpc: z.boolean().optional(),
        // COMPAT(connectedClients): added in v0.19.0, remove gate after 2027-06-01.
        connectedClients: z.boolean().optional(),
        // COMPAT(daemonConfigReload): added in v0.4.0, remove gate after 2027-02-14.
        daemonConfigReload: z.boolean().optional(),
        // COMPAT(daemonPasswordManagement): added in v0.19.x, remove gate after 2027-06-15.
        daemonPasswordManagement: z.boolean().optional(),
        // COMPAT(speechSettings): added in v0.12.0, remove gate after 2027-04-18.
        speechSettings: z.boolean().optional(),
        // COMPAT(plugins): added in v0.3.0, remove gate after 2027-08-07.
        plugins: z.boolean().optional(),
        // COMPAT(pluginManagement): added in v0.4.0, remove gate after 2027-08-14.
        pluginManagement: z.boolean().optional(),
        // COMPAT(pluginRequired): added in v0.20.4, remove gate after 2027-06-09 once daemon floor supports required plugins.
        pluginRequired: z.boolean().optional(),
        // COMPAT(pluginLogs): added in v0.4.0, remove gate after 2027-08-16.
        pluginLogs: z.boolean().optional(),
        // COMPAT(pluginGitManagement): added in v0.7.0, remove gate after 2027-08-26.
        pluginGitManagement: z.boolean().optional(),
        // COMPAT(pluginSourceInstallation): added in v0.8.0; remove gate after 2027-03-16 once daemon floor supports source identifiers.
        pluginSourceInstallation: z.boolean().optional(),
        // COMPAT(pluginSourceUpdates): added in v0.8.0; remove gate after 2027-03-16 once daemon floor supports reviewed updates.
        pluginSourceUpdates: z.boolean().optional(),
        pluginSettings: z.boolean().optional(),
        pluginTimelineItems: z.boolean().optional(),
        // COMPAT(pluginSubscriptions): added in v0.15.0, remove gate after 2027-05-02.
        pluginSubscriptions: z.boolean().optional(),
        // COMPAT(pluginNotifications): added in v0.18.0, remove gate after 2027-06-01.
        pluginNotifications: z.boolean().optional(),
        // COMPAT(usageReportUpdates): added in v0.18.2, remove gate after 2027-05-27.
        // Older hosts reject the `status.usage_report_changed` subscription, so subscribe only here.
        usageReportUpdates: z.boolean().optional(),
        // COMPAT(skillManagement): added in v0.4.0, remove gate after 2027-08-16.
        skillManagement: z.boolean().optional(),
        // COMPAT(idleRuntimeCleanupSetting): added in v0.13.0, remove gate after 2027-04-26.
        idleRuntimeCleanupSetting: z.boolean().optional(),
        // COMPAT(metadataGenerationInstructions): added in v0.18.0, remove gate after 2027-06-01.
        metadataGenerationInstructions: z.boolean().optional(),
        // COMPAT(terminalRestoreModes): added in v0.1.81, remove gate after 2026-11-23.
        "terminal-restore-modes": z.boolean().optional(),
        // COMPAT(terminalInputModeReplay): added in v0.2.6, remove gate after 2027-02-02.
        "terminal-input-mode-replay": z.boolean().optional(),
        // COMPAT(terminalSizeOwnership): added in v0.2.6, remove gate after 2027-02-02.
        "terminal-size-ownership": z.boolean().optional(),
        // COMPAT(terminalPaletteOwnership): added in v0.18.0, remove gate after 2027-06-01.
        "terminal-palette-ownership": z.boolean().optional(),
        // COMPAT(discoveryQuery): added in v0.20.x, remove gate after 2027-06-06.
        discoveryQuery: z.boolean().optional(),
        // COMPAT(terminalGraphemeWidths): added in v0.15.0, remove gate after 2027-05-01.
        "terminal-grapheme-widths": z.boolean().optional(),
        // COMPAT(rewind): added in v0.1.X, drop the gate when floor >= v0.1.X.
        rewind: z.boolean().optional(),
        // COMPAT(timelineRewindOperations): added in v0.18.0, remove gate after 2027-05-25.
        // A conversation rewind arrives as `agent.timeline.rewind`, not a replacement.
        timelineRewindOperations: z.boolean().optional(),
        // COMPAT(providerSwitching): added in v0.18.0, remove gate after 2027-05-25.
        providerSwitching: z.boolean().optional(),
        // COMPAT(imperativeProviderSwitch): added in v0.23.0, remove gate after 2027-06-27.
        // The host switches without a prompt and reads `providerSwitch` on a queued message.
        imperativeProviderSwitch: z.boolean().optional(),
        // COMPAT(agentHistorySearch): added in v0.3.0, remove gate after 2027-02-07.
        agentHistorySearch: z.boolean().optional(),
        // COMPAT(workspaceMultiplicity): added in v0.1.97, drop the gate when floor >= v0.1.97
        workspaceMultiplicity: z.boolean().optional(),
        // COMPAT(projectRemove): added in v0.1.97, drop the gate when floor >= v0.1.97.
        projectRemove: z.boolean().optional(),
        // COMPAT(projectAdd): added in v0.1.97, drop the gate when floor >= v0.1.97.
        projectAdd: z.boolean().optional(),
        // COMPAT(worktreeRestore): added in v0.1.97, drop the gate when floor >= v0.1.97
        worktreeRestore: z.boolean().optional(),
        // COMPAT(workspaceRecovery): added in v0.1.105, remove after 2027-01-11 once daemon floor >= v0.1.105.
        workspaceRecovery: z.boolean().optional(),
        // COMPAT(workspaceArchiveList): added in v0.21.0, remove gate after 2027-06-07.
        workspaceArchiveList: z.boolean().optional(),
        // COMPAT(agentDetach): added in v0.1.98, remove gate after 2026-12-19 once daemon floor >= v0.1.98.
        agentDetach: z.boolean().optional(),
        // COMPAT(agentThinkingUpdate): added in v0.2.4, remove gate after 2027-01-28.
        agentThinkingUpdate: z.boolean().optional(),
        // COMPAT(daemonDiagnostics): added in v0.1.100, remove gate after 2026-12-25 once daemon floor >= v0.1.100.
        daemonDiagnostics: z.boolean().optional(),
        // COMPAT(terminalsSurviveRestart): added in v0.12.0, remove gate after 2027-04-21.
        terminalsSurviveRestart: z.boolean().optional(),
        // COMPAT(agentForkContext): added in v0.1.102, remove gate after 2026-12-28.
        agentForkContext: z.boolean().optional(),
        // COMPAT(agentForkContextCursor): added in v0.1.108, remove gate after 2027-01-14.
        agentForkContextCursor: z.boolean().optional(),
        agentForkContextPortable: z.boolean().optional(),
        renSingletonAgents: z.boolean().optional(),
        renDirectoryWorkspaceReuse: z.boolean().optional(),
        renDiffSummary: z.boolean().optional(),
        renProviderSubagentsRunning: z.boolean().optional(),
        // COMPAT(providerSubagents): added in v0.1.107, remove gate after 2027-01-12.
        providerSubagents: z.boolean().optional(),
        // COMPAT(agentBackgroundWork): added after v0.11.0-beta.5, remove gate after 2027-04-06.
        agentBackgroundWork: z.boolean().optional(),
        // COMPAT(agentBackgroundWorkStop): added after v0.15.0, remove after 2027-05-03.
        agentBackgroundWorkStop: z.boolean().optional(),
        // COMPAT(projectedSubagentTimeline): added after v0.8.0, remove gates after 2027-03-14; retain wire field.
        projectedSubagentTimeline: z.boolean().optional(),
        wholeTurnTimeline: z.boolean().optional(),
        // COMPAT(providerSubagentNesting): added in v0.7, remove gate after 2027-03-04.
        providerSubagentNesting: z.boolean().optional(),
        // COMPAT(projectGithubClone): added in v0.1.108, remove gate after 2027-01-15.
        projectGithubClone: z.boolean().optional(),
        // COMPAT(workspaceGithubRepositorySearch): added in v0.1.108, remove gate after 2027-01-15.
        workspaceGithubRepositorySearch: z.boolean().optional(),
        // COMPAT(projectCreateDirectory): added in v0.1.108, remove gate after 2027-01-15.
        projectCreateDirectory: z.boolean().optional(),
        // COMPAT(projectList): added in v0.2.4, drop the gate when floor >= v0.2.4.
        projectList: z.boolean().optional(),
        // COMPAT(commitsList): added in v0.1.110, remove gate after 2027-01-16.
        commitsList: z.boolean().optional(),
        // COMPAT(commitBaseClassification): added in v0.2.0, remove gate after 2027-01-23.
        commitBaseClassification: z.boolean().optional(),
        // COMPAT(providerRemoval): added in v0.1.105, drop the gate when floor >= v0.1.105.
        providerRemoval: z.boolean().optional(),
        // COMPAT(hopliteProvider): added after v0.11.2, remove after 2027-04-15 once host floor includes the bundled adapter.
        hopliteProvider: z.boolean().optional(),
        // COMPAT(fxProvider): added after v0.15.3, remove after 2027-05-09 once host floor includes the bundled adapter.
        fxProvider: z.boolean().optional(),
        // COMPAT(gooseProvider): added in v0.17.0, remove after 2027-05-20 once host floor includes the bundled adapter.
        gooseProvider: z.boolean().optional(),
        // COMPAT(hermesProvider): added in v0.17.4, remove after 2027-05-23 once host floor includes the bundled adapter.
        hermesProvider: z.boolean().optional(),
        // COMPAT(importSessionWorkspaceTarget): added in v0.1.110, remove gate after 2027-01-16.
        importSessionWorkspaceTarget: z.boolean().optional(),
        // COMPAT(importSessionSearch): added in v0.8.0, remove gate after 2027-03-02.
        importSessionSearch: z.boolean().optional(),
        // COMPAT(selectiveAgentTimeline): added in v0.1.106, remove after 2027-01-12.
        selectiveAgentTimeline: z.boolean().optional(),
        // COMPAT(timelineFreshnessCheck): added after v0.15.3, remove after 2027-05-09.
        timelineFreshnessCheck: z.boolean().optional(),
        explicitEventSubscriptions: z.boolean().optional(),
        ownedSubscriptions: z.boolean().optional(),
        entityMetadata: z.boolean().optional(),
        binaryChunkingV1: z.boolean().optional(),
        // COMPAT(frameCodecs): added in v0.20.0, keep optional while older daemons omit frame codecs.
        frameCodecs: z.array(z.string().min(1)).optional(),
        workspaceSetupObservation: z.boolean().optional(),
        workspaceSortTimes: z.boolean().optional(),
        // COMPAT(canonicalSubmittedPrompts): added in v0.2.6, remove gate after 2027-01-30.
        canonicalSubmittedPrompts: z.boolean().optional(),
        agentMessageProvenance: z.boolean().optional(),
        agentMessageBatching: z.boolean().optional(),
        // COMPAT(agentActiveTurnBehaviors): added in v0.17.2, remove gate after 2027-05-22.
        agentActiveTurnBehaviors: z.boolean().optional(),
        // COMPAT(nonAgentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
        nonAgentMessageQueue: z.boolean().optional(),
        // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
        agentMessageQueue: z.boolean().optional(),
        // COMPAT(agentTurnIdentity): accept peers that observed pre-release v0.2.6 through 2027-01-31.
        agentTurnIdentity: z.boolean().optional(),
        // COMPAT(projectlessWorkspaces): added in v0.22.0, remove gate after 2027-06-10.
        projectlessWorkspaces: z.boolean().optional(),
        // COMPAT(workspaceArchiveWarnings): added in v0.22.0, remove gate after 2027-06-15.
        workspaceArchiveWarnings: z.boolean().optional(),
        // COMPAT(stableProjectIdentity): added in v0.1.109, remove gate after 2027-01-15.
        stableProjectIdentity: z.boolean().optional(),
        // COMPAT(syncErrorCodes): added in v0.23.0, remove gate after 2027-06-26.
        syncErrorCodes: z.boolean().optional(),
        // COMPAT(liveHeartbeats): added in v0.23.0, remove gate after 2027-06-26.
        liveHeartbeats: z.boolean().optional(),
        checkoutDiffAll: z.boolean().optional(),
        // COMPAT(agentProfiles): added in v0.3.2, remove gate after 2027-02-11.
        // An older daemon parses its persisted config strictly, so writing
        // agentProfiles to one is silently dropped. The client hides the feature
        // rather than letting a save appear to succeed.
        agentProfiles: z.boolean().optional(),
        // COMPAT(agentConfigApply): added in v0.3.2, remove gate after 2027-02-11.
        agentConfigApply: z.boolean().optional(),
        // COMPAT(providerShownModels): added in v0.18.1, remove gate after 2027-05-28.
        providerShownModels: z.boolean().optional(),
        // COMPAT(uploadedImageAttachments): added in v0.18.2, remove gate after 2027-06-01.
        // Older hosts strip `role: "image"` from `uploaded_file` attachments and render them
        // as plain file-path text instead of vision blocks.
        uploadedImageAttachments: z.boolean().optional(),
        daemonAccounts: z.boolean().optional(),
        // COMPAT(independentHostPassword): added in v0.23.0, remove gate after 2027-06-25.
        // The host keeps its password and access control apart, so an owner can turn access
        // control on or off while a password is set. Older hosts hold it on.
        independentHostPassword: z.boolean().optional(),
      })
      .optional(),
  })
  .passthrough()
  .transform((payload) => ({
    ...payload,
    hostname: payload.hostname ?? null,
    version: payload.version ?? null,
  }));

export const StatusMessageSchema = z.object({
  type: z.literal("status"),
  payload: z
    .object({
      status: z.string(),
    })
    .passthrough(), // Allow additional fields
});

export const PongMessageSchema = z.object({
  type: z.literal("pong"),
  payload: z.object({
    requestId: z.string(),
    clientSentAt: z.number().int().optional(),
    serverReceivedAt: z.number().int(),
    serverSentAt: z.number().int(),
  }),
});

export const RpcErrorMessageSchema = z.object({
  type: z.literal("rpc_error"),
  payload: z.object({
    requestId: z.string(),
    requestType: z.string().optional(),
    error: z.string(),
    code: z.string().optional(),
  }),
});

const AgentStatusWithRequestSchema = z.object({
  agentId: z.string(),
  requestId: z.string(),
});

const AgentStatusWithTimelineSchema = AgentStatusWithRequestSchema.extend({
  timelineSize: z.number().optional(),
});

export const AgentCreateFailedStatusPayloadSchema = z.object({
  status: z.literal("agent_create_failed"),
  requestId: z.string(),
  error: z.string(),
  errorCode: z.string().optional(),
});

export const AgentResumedStatusPayloadSchema = z
  .object({
    status: z.literal("agent_resumed"),
    agent: AgentSnapshotPayloadSchema,
  })
  .extend(AgentStatusWithTimelineSchema.shape);

export const AgentRefreshedStatusPayloadSchema = z
  .object({
    status: z.literal("agent_refreshed"),
    /** The provider's history differs from the kept history, which Reload agent did not change. */
    historyDiverged: z.boolean().optional(),
  })
  .extend(AgentStatusWithTimelineSchema.shape);

export const RestartRequestedStatusPayloadSchema = z.object({
  status: z.literal("restart_requested"),
  clientId: z.string(),
  reason: z.string().optional(),
  requestId: z.string(),
});

export const ShutdownRequestedStatusPayloadSchema = z.object({
  status: z.literal("shutdown_requested"),
  clientId: z.string(),
  requestId: z.string(),
});

export const DaemonConfigChangedStatusPayloadSchema = z
  .object({
    status: z.literal("daemon_config_changed"),
    config: MutableDaemonConfigSchema,
  })
  .passthrough();

export const PluginCatalogChangedStatusPayloadSchema = z.object({
  status: z.literal("plugin_catalog_changed"),
  pluginId: PluginIdSchema,
});

export const PluginSettingsChangedStatusPayloadSchema = z.object({
  status: z.literal("plugin_settings_changed"),
  pluginId: PluginIdSchema,
  settingsId: z.string(),
});

export const KnownStatusPayloadSchema = z.discriminatedUnion("status", [
  AgentCreateFailedStatusPayloadSchema,
  AgentResumedStatusPayloadSchema,
  AgentRefreshedStatusPayloadSchema,
  ShutdownRequestedStatusPayloadSchema,
  RestartRequestedStatusPayloadSchema,
  DaemonConfigChangedStatusPayloadSchema,
  PluginCatalogChangedStatusPayloadSchema,
  PluginSettingsChangedStatusPayloadSchema,
]);

export type KnownStatusPayload = z.infer<typeof KnownStatusPayloadSchema>;

export const ProjectCheckoutLiteNotGitPayloadSchema = z
  .object({
    cwd: z.string(),
    isGit: z.literal(false),
    currentBranch: z.null(),
    remoteUrl: z.null(),
    worktreeRoot: z.null().optional(),
    isRenOwnedWorktree: z.literal(false),
    mainRepoRoot: z.null(),
  })
  .transform((value) => ({
    ...value,
    worktreeRoot: null,
  }));

export const ProjectCheckoutLiteGitNonRenPayloadSchema = z
  .object({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string().optional(),
    isRenOwnedWorktree: z.literal(false),
    mainRepoRoot: z.string().nullable().optional().default(null),
  })
  .transform((value) => ({
    ...value,
    worktreeRoot: value.worktreeRoot ?? value.cwd,
  }));

export const ProjectCheckoutLiteGitRenPayloadSchema = z
  .object({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string().optional(),
    isRenOwnedWorktree: z.literal(true),
    mainRepoRoot: z.string(),
  })
  .transform((value) => ({
    ...value,
    worktreeRoot: value.worktreeRoot ?? value.cwd,
  }));

export const ProjectCheckoutLitePayloadSchema = z.union([
  ProjectCheckoutLiteNotGitPayloadSchema,
  ProjectCheckoutLiteGitNonRenPayloadSchema,
  ProjectCheckoutLiteGitRenPayloadSchema,
]);

export const ProjectPlacementPayloadSchema = z.object({
  projectKey: z.string(),
  projectName: z.string(),
  workspaceName: z.string().nullable().optional(),
  checkout: ProjectCheckoutLitePayloadSchema,
});

const WorkspaceGitRuntimePayloadSchema = z
  .object({
    currentBranch: z.string().nullable().optional(),
    remoteUrl: z.string().nullable().optional(),
    isRenOwnedWorktree: z.boolean().optional(),
    isDirty: z.boolean().nullable().optional(),
    aheadBehind: z
      .object({
        ahead: z.number(),
        behind: z.number(),
      })
      .nullable()
      .optional(),
    aheadOfOrigin: z.number().nullable().optional(),
    behindOfOrigin: z.number().nullable().optional(),
  })
  .optional()
  .nullable();

export const WorkspaceDescriptorPayloadSchema = z
  .object({
    // Informational creation ancestry; independent of placement and lifecycle.
    parentWorkspaceId: z.string().optional(),
    id: z.string(),
    projectId: z.string().nullable(),
    projectDisplayName: z.string().nullable(),
    // COMPAT(projectCustomName): added in v0.1.76, drop the optional gate when floor >= v0.1.76.
    // When the user has renamed a project, projectDisplayName carries the resolved
    // value (customName) and projectCustomName mirrors the raw override so the
    // settings UI can prefill its input and offer a "reset" action.
    projectCustomName: z.string().nullable().optional(),
    projectRootPath: z.string().nullable(),
    workspaceDirectory: z.string().optional(),
    // COMPAT(workspaceSetupObservation): added in v0.12.0, remove optional after 2027-04-19.
    setupStatus: z.enum(["running", "completed", "failed", "blocked"]).nullable().optional(),
    // COMPAT(worktreeSlug): added in v0.2.6, remove optional after 2027-01-31.
    // Present only for ren-owned worktrees; this is the basename of their root directory.
    worktreeSlug: z.string().optional(),
    projectKind: z.enum(["git", "non_git", "directory"]).nullable(),
    // COMPAT(workspaces): keep legacy directory workspace kind parseable.
    workspaceKind: z.enum(["directory", "local_checkout", "checkout", "worktree"]),
    name: z.string(),
    // COMPAT(workspaceTitles): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
    // When the user has titled a workspace, `name` carries the resolved value
    // (title) and `title` mirrors the raw override so the rename UI can prefill
    // its input and offer a "reset to branch name" action. Null means the name
    // is derived from the branch/directory.
    title: z.string().nullable().optional(),
    branch: z.string().nullable().optional(),
    baseBranch: z.string().nullable().optional(),
    // COMPAT(workspacePinning): added in v0.1.107, remove optional after 2027-01-12.
    pinnedAt: z.string().nullable().optional(),
    metadata: EntityMetadataSchema.optional(),
    // Retained for wire parsing of older daemon descriptors.
    internal: z.boolean().optional(),
    background: z.boolean().optional(),
    archivingAt: z.string().nullable().optional().default(null),
    status: WorkspaceStateBucketSchema,
    /** The sum of `waitingOn` over the workspace's non-background agents. Absent from older daemons. */
    waitingOn: z.number().int().nonnegative().optional(),
    /**
     * The active heartbeats on the workspace's non-background agents. It never moves `status` or
     * `waitingOn`. Absent from older daemons.
     */
    heartbeatCount: z.number().int().nonnegative().optional(),
    // Best-effort workspace status entry timestamp. Old daemons omit the
    // field; old clients treat missing and null equivalently. The transform
    // coerces a missing field to `null` so downstream code never has to
    // handle `undefined`.
    statusEnteredAt: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    activityAt: z.string().nullable(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    lastUserMessageAt: z.string().nullable().optional(),
    diffStat: z
      .object({
        additions: z.number(),
        deletions: z.number(),
      })
      .nullable()
      .optional(),
    gitRuntime: WorkspaceGitRuntimePayloadSchema,
    project: ProjectPlacementPayloadSchema.optional(),
  })
  .transform((workspace) => ({
    ...workspace,
    workspaceDirectory: workspace.workspaceDirectory ?? workspace.projectRootPath ?? "",
  }));

export const AgentUpdateMessageSchema = z.object({
  type: z.literal("agent_update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      agent: AgentSnapshotPayloadSchema,
      project: ProjectPlacementPayloadSchema.nullable().optional(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      agentId: z.string(),
    }),
  ]),
});

export const AgentStreamMessageSchema = z.object({
  type: z.literal("agent_stream"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    event: AgentStreamEventPayloadSchema,
    timestamp: z.string(),
    // Present for timeline events. Maps 1:1 to canonical source sequence numbers.
    seq: z.number().int().nonnegative().optional(),
    // Canonical stored row anchor (`timeline_rows.seq_start`) this event updates. Absent on older hosts.
    seqStart: z.number().int().nonnegative().optional(),
    epoch: z.string().optional(),
  }),
});

export const AgentSearchMatchFieldSchema = z.enum(["workspace", "title", "branch", "project"]);

export const AgentSearchMatchSchema = z.object({
  field: AgentSearchMatchFieldSchema,
  ranges: z.array(
    z.object({
      start: z.number().int().nonnegative(),
      length: z.number().int().positive(),
    }),
  ),
});

export type AgentSearchMatch = z.infer<typeof AgentSearchMatchSchema>;

const AgentDirectoryResponseEntrySchema = z.object({
  agent: AgentSnapshotPayloadSchema,
  project: ProjectPlacementPayloadSchema.nullable(),
  // Legacy relevance metadata remains accepted from older daemons.
  // Current history responses use the requested chronological sort.
  searchScore: z.number().optional(),
  // Legacy server-generated highlights. Current clients highlight displayed text locally.
  searchMatches: z.array(AgentSearchMatchSchema).optional(),
});

const AgentDirectoryPageInfoSchema = z.object({
  nextCursor: z.string().nullable(),
  prevCursor: z.string().nullable(),
  hasMore: z.boolean(),
  totalCount: z.number().int().nonnegative().optional(),
});

export const FetchAgentsResponseMessageSchema = z.object({
  type: z.literal("fetch_agents_response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().nullable().optional(),
    entries: z.array(AgentDirectoryResponseEntrySchema),
    pageInfo: AgentDirectoryPageInfoSchema,
  }),
});

export const FetchAgentHistoryResponseMessageSchema = z.object({
  type: z.literal("fetch_agent_history_response"),
  payload: z.object({
    requestId: z.string(),
    entries: z.array(AgentDirectoryResponseEntrySchema),
    pageInfo: AgentDirectoryPageInfoSchema,
    // Older daemons truncate relevance-ranked searches instead of returning a cursor.
    searchTruncated: z.boolean().optional(),
  }),
});

export const FetchRecentProviderSessionsResponseMessageSchema = z.object({
  type: z.literal("fetch_recent_provider_sessions_response"),
  payload: z.object({
    requestId: z.string(),
    entries: z.array(RecentProviderSessionDescriptorPayloadSchema),
    filteredAlreadyImportedCount: z.number().int().nonnegative().optional(),
    providerErrors: z
      .array(
        z.object({
          provider: z.string(),
          message: z.string(),
        }),
      )
      .optional(),
  }),
});

// COMPAT(workspaceProjects): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
// A project parent that has zero active workspaces. The sidebar renders the
// project row with a new-workspace child so projects persist after their last
// workspace is archived.
export const WorkspaceProjectDescriptorPayloadSchema = z.object({
  projectId: z.string(),
  // COMPAT(projectKey): added in v0.2.4 on 2026-07-28; remove optional after 2027-01-28.
  projectKey: z.string().optional(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable().optional(),
  projectRootPath: z.string(),
  projectDefaultBaseBranch: z.string().nullable().optional(),
  projectKind: z.enum(["git", "non_git", "directory"]),
});

export const FetchWorkspacesResponseMessageSchema = z.object({
  type: z.literal("fetch_workspaces_response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().nullable().optional(),
    entries: z.array(WorkspaceDescriptorPayloadSchema),
    // COMPAT(workspaceProjects): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
    // Project parents with no active workspaces. Old daemons omit it; old clients
    // ignore it. Only populated on the first page (no cursor).
    emptyProjects: z.array(WorkspaceProjectDescriptorPayloadSchema).optional().default([]),
    pageInfo: z.object({
      nextCursor: z.string().nullable(),
      prevCursor: z.string().nullable(),
      hasMore: z.boolean(),
      totalCount: z.number().int().nonnegative().optional(),
    }),
  }),
});

export const FetchWorkspaceResponseMessageSchema = z.object({
  type: z.literal("fetch_workspace_response"),
  payload: z.object({
    requestId: z.string(),
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const WorkspaceUpdateMessageSchema = z.object({
  type: z.literal("workspace_update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      workspace: WorkspaceDescriptorPayloadSchema,
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      id: z.string(),
      // COMPAT(workspaceProjects): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
      // When archiving this workspace leaves its project with no active
      // workspaces, the daemon includes the project parent so the sidebar keeps
      // rendering it without waiting for a full re-hydration. Old daemons omit
      // it; old clients ignore it and surface the project on their next
      // workspace fetch instead.
      emptyProject: WorkspaceProjectDescriptorPayloadSchema.optional(),
      // Project removal is represented on the existing workspace update channel
      // so old clients can still parse the message and ignore the extra field.
      removedProjectId: z.string().optional(),
    }),
  ]),
});
export const ProjectUpdateMessageSchema = z.object({
  type: z.literal("project.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      project: WorkspaceProjectDescriptorPayloadSchema,
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      projectId: z.string(),
    }),
  ]),
});

export const ProjectListResponseMessageSchema = z.object({
  type: z.literal("project.list.response"),
  payload: z.object({
    requestId: z.string(),
    projects: z.array(WorkspaceProjectDescriptorPayloadSchema),
  }),
});

export const WorkspaceSetupProgressMessageSchema = z.object({
  type: z.literal("workspace_setup_progress"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    workspaceId: z.string(),
    status: z.enum(["running", "completed", "failed", "blocked"]),
    detail: WorktreeSetupDetailPayloadSchema,
    error: z.string().nullable(),
    blockedSource: z
      .object({
        kind: z.literal("change_request"),
        forge: z.string(),
        number: z.number().int().positive(),
        headRepository: z.string(),
      })
      .optional(),
  }),
});

export const WorkspaceSetupSnapshotSchema = z.object({
  status: z.enum(["running", "completed", "failed", "blocked"]),
  detail: WorktreeSetupDetailPayloadSchema,
  error: z.string().nullable(),
  blockedSource: z
    .object({
      kind: z.literal("change_request"),
      forge: z.string(),
      number: z.number().int().positive(),
      headRepository: z.string(),
    })
    .optional(),
});

export const WorkspaceSetupSubscribeResponseSchema = z.object({
  type: z.literal("workspace.setup.subscribe.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().optional(),
    workspaceId: z.string(),
    snapshot: WorkspaceSetupSnapshotSchema.nullable(),
  }),
});

export const WorkspaceSetupRunResponseMessageSchema = z.object({
  type: z.literal("workspace.setup.run.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    started: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const OpenProjectResponseMessageSchema = z.object({
  type: z.literal("open_project_response"),
  payload: z.object({
    requestId: z.string(),
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    // Unknown codes from newer daemons degrade to null; clients fall back to `error`.
    errorCode: z.enum(["directory_not_found"]).nullish().catch(null),
  }),
});

export const ProjectAddResponseSchema = z.object({
  type: z.literal("project.add.response"),
  payload: z.object({
    requestId: z.string(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    errorCode: z.enum(["directory_not_found"]).nullish().catch(null),
  }),
});

export const ProjectCreateDirectoryErrorCodeSchema = z.enum([
  "invalid_name",
  "parent_directory_not_found",
  "directory_exists",
  "permission_denied",
  "registration_failed",
  "filesystem_error",
]);

export const ProjectCreateDirectoryResponseSchema = z.object({
  type: z.literal("project.create_directory.response"),
  payload: z.object({
    requestId: z.string(),
    directoryPath: z.string().nullable(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    // Error codes are open-ended on the wire so older clients can still parse
    // responses after a newer daemon learns another failure reason.
    errorCode: z.string().nullable(),
  }),
});

export const WorkspaceGithubSearchRepositoriesResponseSchema = z.object({
  type: z.literal("workspace.github.search_repositories.response"),
  payload: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("success"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      available: z.literal(true),
      error: z.null(),
    }),
    z.object({
      status: z.literal("unavailable"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      reason: z.literal("gh_missing"),
      available: z.literal(false),
      error: z.string(),
    }),
    z.object({
      status: z.literal("unauthenticated"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      available: z.literal(false),
      error: z.string(),
    }),
    z.object({
      status: z.literal("error"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      available: z.literal(true),
      error: z.string(),
    }),
  ]),
});

export const ProjectGithubCloneResponseSchema = z.object({
  type: z.literal("project.github.clone.response"),
  payload: z.object({
    requestId: z.string(),
    repo: z.string().trim().min(MIN_REPOSITORY_PATH_LENGTH),
    checkoutPath: z.string().nullable(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ArchiveWorkspaceResponseMessageSchema = z.object({
  type: z.literal("archive_workspace_response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    archivedAt: z.string().nullable(),
    error: z.string().nullable(),
    removedDirectory: z.boolean().optional(),
    directoryLeftBehind: z.object({ path: z.string(), reason: z.string() }).optional(),
    // COMPAT(workspaceArchiveWarnings): added in v0.22.0.
    warnings: z.array(WorkspaceArchiveWarningSchema).optional(),
  }),
});

export const FetchAgentResponseMessageSchema = z.object({
  type: z.literal("fetch_agent_response"),
  payload: z.object({
    requestId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    project: ProjectPlacementPayloadSchema.nullable().optional(),
    error: z.string().nullable(),
  }),
});

const AgentTimelineSeqRangeSchema = z.object({
  startSeq: z.number().int().nonnegative(),
  endSeq: z.number().int().nonnegative(),
});

export const AgentTimelineEntryPayloadSchema = z.object({
  provider: AgentProviderSchema,
  item: AgentTimelineItemPayloadSchema,
  turnId: z.string().optional(),
  timestamp: z.string(),
  seqStart: z.number().int().nonnegative(),
  seqEnd: z.number().int().nonnegative(),
  sourceSeqRanges: z.array(AgentTimelineSeqRangeSchema),
  collapsed: z.array(z.enum(["assistant_merge", "reasoning_merge", "tool_lifecycle", "identity"])),
  /** Set on the row that carries the turn footer: the turn's last assistant message, else its last tool call. */
  turnMetrics: z.array(AgentMetricSchema).optional(),
  rejected: z.boolean().optional(),
});

/** Active rows anchored in `[retireFromSeq, seq)` left the conversation. `seq` is the retirement's own. */
export const AgentTimelineRetirementSchema = z.object({
  seq: z.number().int().nonnegative(),
  retireFromSeq: z.number().int().nonnegative(),
});

export const FetchAgentTimelineResponseMessageSchema = z.object({
  type: z.literal("fetch_agent_timeline_response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    direction: z.enum(["tail", "before", "after"]),
    projection: z.enum(["projected", "canonical"]),
    epoch: z.string(),
    reset: z.boolean(),
    staleCursor: z.boolean(),
    gap: z.boolean(),
    window: z.object({
      minSeq: z.number().int().nonnegative(),
      maxSeq: z.number().int().nonnegative(),
      nextSeq: z.number().int().nonnegative(),
    }),
    startCursor: AgentTimelineCursorSchema.nullable(),
    endCursor: AgentTimelineCursorSchema.nullable(),
    hasOlder: z.boolean(),
    hasNewer: z.boolean(),
    mergeWindow: z.boolean().optional(),
    entries: z.array(AgentTimelineEntryPayloadSchema),
    // COMPAT(timelineRewindOperations): added in v0.18.0. Retirements whose seq lies in the page's
    // span; apply them before the entries. Sent only to clients with the capability.
    retirements: z.array(AgentTimelineRetirementSchema).optional(),
    /** Seq of the latest active provider_switch marker, or 0 if never switched. */
    activeSegmentStartSeq: z.number().int().nonnegative().optional(),
    /** Total active projected entries in the timeline, read in O(1) from stored metadata. */
    totalCount: z.number().int().nonnegative().optional(),
    error: z.string().nullable(),
  }),
});

export const AgentTimelineReplacementMessageSchema = z.object({
  type: z.literal("agent.timeline.replacement"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    epoch: z.string(),
  }),
});

/** A conversation rewind retired active rows. Apply it when `seq` follows the loaded end. */
export const AgentTimelineRewindMessageSchema = z.object({
  type: z.literal("agent.timeline.rewind"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    epoch: z.string(),
    seq: z.number().int().nonnegative(),
    retireFromSeq: z.number().int().nonnegative(),
  }),
});

export const AgentTimelineSearchResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.search.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    epoch: z.string(),
    locations: z.array(
      z.object({
        seq: z.number().int().nonnegative(),
        seqStart: z.number().int().nonnegative().optional(),
        role: z.enum(["user", "assistant"]),
        // Estimated occurrences in the message; the client verifies against rendered text.
        // COMPAT(timelineSearchCount): added in v0.9.0, remove optional after 2027-09-22.
        count: z.number().int().positive().optional(),
      }),
    ),
    nextCursor: z.number().int().nonnegative().nullable(),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentDescriptorPayloadSchema = z.object({
  id: z.string(),
  parentAgentId: z.string(),
  // COMPAT(providerSubagentNesting): added in v0.7, remove optional after 2027-03-04.
  parentSubagentId: z.string().nullable().optional(),
  provider: AgentProviderSchema,
  title: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(["running", "completed", "failed", "canceled"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  toolCallId: z.string().nullable(),
  cwd: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  // Compact provider-owned context for the shared track. Providers choose what belongs here and
  // format it for display; clients must not parse provider-specific facts out of this string.
  subtitle: z.string().nullable().optional(),
});

export type ProviderSubagentDescriptorPayload = z.infer<
  typeof ProviderSubagentDescriptorPayloadSchema
>;

export const ProviderSubagentListResponseMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.list.response"),
  payload: z.object({
    requestId: z.string(),
    parentAgentId: z.string(),
    subagents: z.array(ProviderSubagentDescriptorPayloadSchema),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentsListBatchEntrySchema = z.object({
  parentAgentId: z.string(),
  subagents: z.array(ProviderSubagentDescriptorPayloadSchema),
});
export type ProviderSubagentsListBatchEntry = z.infer<typeof ProviderSubagentsListBatchEntrySchema>;

export const ProviderSubagentsListBatchResponseSchema = z.object({
  type: z.literal("agent.provider_subagents.list_batch.response"),
  payload: z.object({
    requestId: z.string(),
    byParent: z.array(ProviderSubagentsListBatchEntrySchema),
    error: z.string().nullable(),
  }),
});
export type ProviderSubagentsListBatchResponse = z.infer<
  typeof ProviderSubagentsListBatchResponseSchema
>;

export const AgentBackgroundWorkItemSchema = z.object({
  id: z.string(),
  // Open string: known kinds include "shell" and "monitor".
  // Clients treat unknown values as "other".
  kind: z.string(),
  description: z.string().nullable(),
  command: z.string().optional(),
  startedAt: z.string(),
  canStop: z.boolean().optional(),
  stopToken: z.string().optional(),
  schedule: z.object({
    cadence: ScheduleCadenceSchema,
    nextRunAt: z.string().nullable(),
  }).optional(),
});

export type AgentBackgroundWorkItemPayload = z.infer<typeof AgentBackgroundWorkItemSchema>;

export const AgentBackgroundWorkListResponseMessageSchema = z.object({
  type: z.literal("agent.background_work.list.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    items: z.array(AgentBackgroundWorkItemSchema),
    error: z.string().nullable(),
  }),
});

export const AgentBackgroundWorkStopResponseMessageSchema = z.object({
  type: z.literal("agent.background_work.stop.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    itemId: z.string(),
    error: z.string().nullable(),
  }),
});

// Event push delivered through session.events.set_subscription; it has no .request/.response pair.
// Each update replaces the agent's whole list.
export const AgentBackgroundWorkUpdateMessageSchema = z.object({
  type: z.literal("agent.background_work.update"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    items: z.array(AgentBackgroundWorkItemSchema),
  }),
});

export const AgentQueueMissReasonSchema = z.enum(["not_found", "already_dispatching"]);
export type AgentQueueMissReason = z.infer<typeof AgentQueueMissReasonSchema>;

export const AgentQueueWithdrawResponseMessageSchema = z.object({
  type: z.literal("agent.queue.withdraw.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    messageId: z.string(),
    withdrawn: z.boolean(),
    item: QueuedAgentMessagePayloadSchema.nullable().optional(),
    reason: AgentQueueMissReasonSchema.nullable().optional(),
    error: z.string().nullable(),
  }),
});

export const AgentQueuePromoteResponseMessageSchema = z.object({
  type: z.literal("agent.queue.promote.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    messageId: z.string(),
    promoted: z.boolean(),
    dispatchedIds: z.array(z.string()).optional(),
    reason: AgentQueueMissReasonSchema.nullable().optional(),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentTimelineResponseMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.timeline.get.response"),
  payload: z.object({
    requestId: z.string(),
    parentAgentId: z.string(),
    subagentId: z.string(),
    provider: AgentProviderSchema.nullable(),
    direction: z.enum(["tail", "before", "after"]),
    epoch: z.string(),
    projection: z.literal("projected").optional(),
    startCursor: AgentTimelineCursorSchema.nullable().optional(),
    endCursor: AgentTimelineCursorSchema.nullable().optional(),
    reset: z.boolean(),
    staleCursor: z.boolean(),
    gap: z.boolean(),
    window: z.object({
      minSeq: z.number().int().nonnegative(),
      maxSeq: z.number().int().nonnegative(),
      nextSeq: z.number().int().nonnegative(),
    }),
    hasOlder: z.boolean(),
    hasNewer: z.boolean(),
    descriptor: ProviderSubagentDescriptorPayloadSchema.nullable().optional(),
    rows: z.array(
      z.object({
        item: AgentTimelineItemPayloadSchema,
        timestamp: z.string(),
        seq: z.number().int().nonnegative(),
        seqStart: z.number().int().nonnegative().optional(),
        seqEnd: z.number().int().nonnegative().optional(),
        sourceSeqRanges: z
          .array(
            z.object({
              startSeq: z.number().int().nonnegative(),
              endSeq: z.number().int().nonnegative(),
            }),
          )
          .optional(),
      }),
    ),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentUpdateMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      subagent: ProviderSubagentDescriptorPayloadSchema,
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("timeline"),
      parentAgentId: z.string(),
      subagentId: z.string(),
      provider: AgentProviderSchema,
      item: AgentTimelineItemPayloadSchema,
      timestamp: z.string(),
      seq: z.number().int().nonnegative(),
      seqStart: z.number().int().nonnegative().optional(),
      epoch: z.string(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      parentAgentId: z.string(),
      subagentId: z.string(),
    }),
  ]),
});

export const SetAgentTimelineSubscriptionResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.set_subscription.response"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentIds: z.array(z.string()),
    requestId: z.string(),
    // COMPAT(timelineFreshnessCheck): added after v0.15.3, remove after 2027-05-09.
    timelines: z.record(z.string(), TimelineFreshnessSchema).optional(),
    // The agent row for each chat answered "current", which gets no timeline fetch to carry it.
    // COMPAT(timelineFreshnessCheck): added after v0.15.3, remove after 2027-05-09.
    agents: z.record(z.string(), AgentSnapshotPayloadSchema).optional(),
  }),
});

export const AgentForkContextResponseMessageSchema = z.object({
  type: z.literal("agent.fork_context.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    attachment: TextAttachmentSchema.nullable(),
    itemCount: z.number().int().nonnegative(),
    boundaryMessageId: z.string().nullable(),
    boundaryCursor: AgentTimelineCursorSchema.nullable().optional(),
    error: z.string().nullable(),
  }),
});

export const CancelAgentResponseMessageSchema = z.object({
  type: z.literal("cancel_agent_response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    error: z.string().nullable().optional(),
  }),
});

export const ClearAgentAttentionResponseMessageSchema = z.object({
  type: z.literal("clear_agent_attention_response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string().or(z.array(z.string())),
    agents: z.array(AgentSnapshotPayloadSchema),
  }),
});

export const CreationSnapshotSchema = z.object({
  kind: z.enum(["workspace", "agent"]),
  idempotencyKey: z.string(),
  revision: z.number().int().nonnegative(),
  phase: z.enum([
    "accepted",
    "workspace_ready",
    "agent_ready",
    "prompt_started",
    "completed",
    "failed",
  ]),
  workspaceId: z.string().nullable(),
  agentId: z.string().nullable(),
  workspace: WorkspaceDescriptorPayloadSchema.optional(),
  agent: AgentSnapshotPayloadSchema.optional(),
  error: z.string().nullable(),
  setupSkippedReason: z.string().optional(),
  errorCode: z.string().optional(),
  failedStage: z.enum(["workspace", "agent", "prompt"]).optional(),
  outcomeUnknown: z.boolean().optional(),
  reused: z.boolean().optional(),
});
export type CreationSnapshot = z.infer<typeof CreationSnapshotSchema>;
export type AgentCreateRequest = z.infer<typeof AgentCreateRequestSchema>;
export type WorkspaceInitialAgent = z.infer<typeof WorkspaceInitialAgentSchema>;

export const WorkspaceCreationUpdateSchema = z.object({
  type: z.literal("workspace.create.update"),
  payload: CreationSnapshotSchema.extend({ subscriptionId: z.string().optional() }),
});
export const AgentCreationUpdateSchema = WorkspaceCreationUpdateSchema.extend({
  type: z.literal("agent.create.update"),
});
export const CreationSubscribeResponseSchema = z.object({
  type: z.literal("creation.subscribe.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().optional(),
    snapshot: CreationSnapshotSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export const AgentCreateResponseSchema = z.object({
  type: z.literal("agent.create.response"),
  payload: z.object({
    requestId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    error: z.string().nullable(),
    creation: CreationSnapshotSchema.optional(),
    reused: z.boolean().optional(),
  }),
});

export const WorkspaceCreateResponseSchema = z.object({
  type: z.literal("workspace.create.response"),
  payload: z.object({
    agent: AgentSnapshotPayloadSchema.optional(),
    creation: CreationSnapshotSchema.optional(),
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    setupTerminalId: z.string().nullable(),
    setupSkippedReason: z.string().optional(),
    error: z.string().nullable(),
    errorCode: z.string().optional(),
    reused: z.boolean().optional(),
    requestId: z.string(),
  }),
});

export const AgentMessageDispositionSchema = z.enum(["turn_started", "out_of_band", "steered"]);
export type AgentMessageDisposition = z.infer<typeof AgentMessageDispositionSchema>;

export const SendAgentMessageResponseMessageSchema = z.object({
  type: z.literal("send_agent_message_response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    accepted: z.boolean(),
    /** How a dispatched message was delivered when it did not stay queued. */
    disposition: AgentMessageDispositionSchema.optional(),
    deliveryStatus: z.literal("queued").optional(),
    /** The queued message ID when admitted to the daemon queue. */
    messageId: z.string().optional(),
    /** The behavior applied to an agent message. */
    activeTurnBehavior: AgentActiveTurnBehaviorSchema.optional(),
    /** What happened to the message, and how the sender can change it. */
    guidance: z.string().optional(),
    error: z.string().nullable(),
  }),
});

export const AgentProviderSwitchResponseMessageSchema = z.object({
  type: z.literal("agent.provider.switch.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    accepted: z.boolean(),
    agent: AgentSnapshotPayloadSchema.optional(),
    error: z.string().nullable(),
    // Present when the switch was queued: it has not happened yet.
    deliveryStatus: z.literal("queued").optional(),
    messageId: z.string().optional(),
  }),
});

export const WaitForFinishResponseMessageSchema = z.object({
  type: z.literal("wait_for_finish_response"),
  payload: z.object({
    requestId: z.string(),
    status: z.enum(["idle", "error", "permission", "timeout"]),
    final: AgentSnapshotPayloadSchema.nullable(),
    error: z.string().nullable(),
    lastMessage: z.string().nullable(),
  }),
});

const ExtraListenerStatusSchema = z.object({
  address: z.string(),
  state: z.enum(["waiting", "listening"]),
});

export const DaemonGetStatusResponseSchema = z.object({
  type: z.literal("daemon.get_status.response"),
  payload: z
    .object({
      requestId: z.string(),
      serverId: z.string(),
      version: z.string().nullable().optional(),
      ...ren.buildFields,
      pid: z.number(),
      nodePath: z.string(),
      startedAt: z.string().nullable().optional(),
      listen: z.string().nullable(),
      extraListeners: z.array(ExtraListenerStatusSchema).optional(),
      providers: z.array(
        z.object({
          provider: z.string(),
          available: z.boolean(),
          error: z.string().nullable().optional(),
        }),
      ),
      // Processes a terminal cleanup on this host (a kill restart or stop) could not confirm
      // gone; empty when every cleanup finished. Daemons without terminalsSurviveRestart have
      // no such cleanup and omit it.
      terminalCleanupUnconfirmed: z
        .array(
          z.object({
            pid: z.number(),
            role: z.string(),
            reason: z.string(),
            detail: z.string(),
          }),
        )
        .optional(),
      // Set when this host's terminals are held by a terminal worker from a newer ren, which
      // this daemon leaves running but cannot drive: why, and what the user can do.
      terminalsUnavailable: z.string().optional(),
      passwordConfigured: z.boolean().optional(),
      passwordManagedByEnv: z.boolean().optional(),
    })
    .passthrough(),
});

export const DaemonAuthPasswordSetResponseSchema = z.object({
  type: z.literal("daemon.auth.password.set.response"),
  payload: z.object({
    requestId: z.string(),
    passwordConfigured: z.boolean(),
    // The saved sign-in the host stored for the calling device during this change.
    enrolledCredentialId: z.string().nullable().optional(),
    disconnectedSessionCount: z.number().int().nonnegative(),
  }),
});

export const DaemonConfigReloadResponseSchema = z.object({
  type: z.literal("daemon.config.reload.response"),
  payload: z
    .object({
      requestId: z.string(),
      appliedPaths: z.array(z.string()),
      restartRequiredPaths: z.array(z.string()),
      overrideControlledPaths: z.array(z.string()),
    })
    .passthrough(),
});

export const DiagnosticsResponseSchema = z.object({
  type: z.literal("diagnostics.response"),
  payload: z
    .object({
      requestId: z.string(),
      diagnostic: z.string(),
    })
    .passthrough(),
});

export const SetDaemonConfigResponseMessageSchema = z.object({
  type: z.literal("set_daemon_config_response"),
  payload: z
    .object({
      requestId: z.string(),
      config: MutableDaemonConfigSchema,
    })
    .passthrough(),
});

export const ReadProjectConfigResponseMessageSchema = z.object({
  type: z.literal("read_project_config_response"),
  // zod-aot 0.2.0 miscompiles boolean discriminators as string options
  // (`"true"`/`"false"`), so keep this sequential until upstream fixes it.
  payload: z.union([
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(true),
      config: RenConfigRawSchema.nullable(),
      revision: RenConfigRevisionSchema.nullable(),
      hasUncommittedWorktreeSetupChanges: z.boolean().optional(),
    }),
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(false),
      error: ProjectConfigRpcErrorSchema,
    }),
  ]),
});

export const WriteProjectConfigResponseMessageSchema = z.object({
  type: z.literal("write_project_config_response"),
  // zod-aot 0.2.0 miscompiles boolean discriminators as string options
  // (`"true"`/`"false"`), so keep this sequential until upstream fixes it.
  payload: z.union([
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(true),
      config: RenConfigRawSchema,
      revision: RenConfigRevisionSchema,
      hasUncommittedWorktreeSetupChanges: z.boolean().optional(),
    }),
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(false),
      error: ProjectConfigRpcErrorSchema,
    }),
  ]),
});

export const AgentPermissionRequestMessageSchema = z.object({
  type: z.literal("agent_permission_request"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    request: AgentPermissionRequestPayloadSchema,
  }),
});

export const AgentPermissionResolvedMessageSchema = z.object({
  type: z.literal("agent_permission_resolved"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    requestId: z.string(),
    resolution: AgentPermissionResponseSchema,
  }),
});

export const AgentDeletedMessageSchema = z.object({
  type: z.literal("agent_deleted"),
  payload: z.object({
    agentId: z.string(),
    requestId: z.string(),
  }),
});

export const AgentArchivedMessageSchema = z.object({
  type: z.literal("agent_archived"),
  payload: z.object({
    agentId: z.string(),
    archivedAt: z.string(),
    requestId: z.string(),
  }),
});

const AheadBehindSchema = z.object({
  ahead: z.number(),
  behind: z.number(),
});

const CheckoutStatusCommonSchema = z.object({
  cwd: z.string(),
  error: CheckoutErrorSchema.nullable(),
  requestId: z.string(),
  baseRefExact: z.string().nullable().optional(),
  comparisonBaseRef: z.string().nullable().optional(),
  // The exact ref a worktree created from this repository starts from when no base is named:
  // "refs/remotes/origin/main", "refs/remotes/upstream/main" on a fork whose main tracks upstream,
  // or "refs/heads/main" without a remote. It does not follow currentBranch. Null when the
  // repository has no default. Absent from daemons that predate it.
  defaultBaseRef: z.string().nullable().optional(),
  // The branch baseRefExact stands for, as the daemon resolves it. `remote` is the remote whose
  // tracking ref the base is, or null for a local branch. `isCurrent` is true when currentBranch is
  // the base: the local branch the base names, or a branch whose upstream is the remote base. Null
  // for a tag or commit base. Absent from daemons that predate it.
  baseRefBranch: z
    .object({
      branch: z.string(),
      remote: z.string().nullable(),
      isCurrent: z.boolean(),
    })
    .nullable()
    .optional(),
  // The full ref currentBranch tracks, as git resolves `<branch>@{upstream}`:
  // "refs/remotes/origin/main", "refs/remotes/upstream/main" on a fork, or a
  // "refs/heads/..." ref for a branch tracking a local branch. Null when there is no
  // upstream. Clients use it verbatim — the remote is not necessarily origin and the
  // upstream branch name is not necessarily currentBranch, so composing one is wrong.
  // aheadOfOrigin/behindOfOrigin are measured against exactly this ref.
  upstreamRef: z.string().nullable().optional(),
  // How currentBranch relates to its upstream: "tracked" (upstreamRef and the counts are set),
  // "none" (never pushed; Push does a first push), "gone" (the upstream's remote-tracking ref no
  // longer exists, as after the remote branch is deleted), or "unknown" (the daemon cannot tell,
  // as when the clone keeps no remote-tracking ref for the upstream). Absent from daemons that
  // predate it, which report all but "tracked" as a null upstreamRef.
  upstreamState: z.enum(["tracked", "none", "gone", "unknown"]).optional(),
  // The remote Pull fetches currentBranch from, as git names it: the remote of the branch's
  // configured upstream, which is not necessarily origin, or "." when the upstream is a local
  // branch. Null when the branch has no upstream. Absent from daemons that predate it, which
  // pull only in checkouts that have origin (hasRemote).
  pullRemote: z.string().nullable().optional(),
  // The remote Push sends currentBranch to, resolved as the daemon's push resolves it. It is not
  // necessarily origin. Null when Push has nowhere to send the branch, as when it has no upstream
  // and origin is missing, or git is set to push it to another remote (branch.<name>.pushRemote,
  // remote.pushDefault). Absent from daemons that predate it, which push only in checkouts that
  // have origin (hasRemote).
  pushRemote: z.string().nullable().optional(),
  // "origin" when Push sends currentBranch to origin, and null otherwise. Clients that predate
  // pushRemote read it to offer a first push; newer clients read pushRemote instead. Absent from
  // daemons that predate it.
  firstPushRemote: z.string().nullable().optional(),
  // Relative POSIX path from the repository worktree root (`repoRoot`) to `cwd`, resolved by the
  // daemon with realpath awareness. "" at the worktree root (including through a directory symlink
  // or Windows case variation), "packages/foo" in a subdirectory, and null when outside or not
  // a git checkout. Absent from daemons that predate it.
  worktreeRelativeCwd: z.string().nullable().optional(),
});

const CheckoutStatusNotGitSchema = CheckoutStatusCommonSchema.extend({
  isGit: z.literal(false),
  isRenOwnedWorktree: z.literal(false),
  repoRoot: z.null(),
  currentBranch: z.null(),
  isDirty: z.null(),
  baseRef: z.null(),
  aheadBehind: z.null(),
  aheadOfOrigin: z.null(),
  behindOfOrigin: z.null(),
  hasRemote: z.boolean(),
  remoteUrl: z.null(),
});

const CheckoutStatusGitNonRenSchema = CheckoutStatusCommonSchema.extend({
  isGit: z.literal(true),
  isRenOwnedWorktree: z.literal(false),
  repoRoot: z.string(),
  mainRepoRoot: z.string().nullable().optional().default(null),
  currentBranch: z.string().nullable(),
  isDirty: z.boolean(),
  baseRef: z.string().nullable(),
  aheadBehind: AheadBehindSchema.nullable(),
  aheadOfOrigin: z.number().nullable(),
  behindOfOrigin: z.number().nullable(),
  hasRemote: z.boolean(),
  remoteUrl: z.string().nullable(),
});

const CheckoutStatusGitRenSchema = CheckoutStatusCommonSchema.extend({
  isGit: z.literal(true),
  isRenOwnedWorktree: z.literal(true),
  repoRoot: z.string(),
  mainRepoRoot: z.string(),
  currentBranch: z.string().nullable(),
  isDirty: z.boolean(),
  baseRef: z.string(),
  aheadBehind: AheadBehindSchema.nullable(),
  aheadOfOrigin: z.number().nullable(),
  behindOfOrigin: z.number().nullable(),
  hasRemote: z.boolean(),
  remoteUrl: z.string().nullable(),
});

export const CheckoutStatusResponseSchema = z.object({
  type: z.literal("checkout_status_response"),
  payload: z.union([
    CheckoutStatusNotGitSchema,
    CheckoutStatusGitNonRenSchema,
    CheckoutStatusGitRenSchema,
  ]),
});

export const CheckoutCommitsListResponseSchema = z.object({
  type: z.literal("checkout.commits.list.response"),
  payload: z.object({
    cwd: z.string(),
    baseRef: z.string().nullable(),
    commits: z.array(CheckoutCommitSchema),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutCommitFileDiffResponseSchema = z.object({
  type: z.literal("checkout.commits.file_diff.response"),
  payload: z.object({
    cwd: z.string(),
    sha: z.string(),
    path: z.string(),
    // null when the file is absent from the commit or carries no textual diff
    // (e.g. binary-only changes).
    file: ParsedDiffFileSchema.nullable(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const BranchSuggestionsResponseSchema = z.object({
  type: z.literal("branch_suggestions_response"),
  payload: z.object({
    branches: z.array(z.string()),
    branchDetails: z
      .array(
        z.object({
          name: z.string(),
          committerDate: z.number(),
          hasLocal: z.boolean().optional(),
          hasRemote: z.boolean().optional(),
          localAhead: z.number().int().nonnegative().optional(),
          localBehind: z.number().int().nonnegative().optional(),
        }),
      )
      .optional(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const DirectorySuggestionsResponseSchema = z.object({
  type: z.literal("directory_suggestions_response"),
  payload: z.object({
    directories: z.array(z.string()),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileExplorerResponseSchema = z.object({
  type: z.literal("file_explorer_response"),
  payload: z.object({
    cwd: z.string(),
    path: z.string(),
    mode: z.enum(["list", "file"]),
    directory: FileExplorerDirectorySchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileUploadResponseSchema = z.object({
  type: z.literal("file.upload.response"),
  payload: z.object({
    requestId: z.string(),
    file: UploadedFileAttachmentSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ListProviderModelsResponseMessageSchema = z.object({
  type: z.literal("list_provider_models_response"),
  payload: z.object({
    provider: AgentProviderSchema,
    models: z.array(AgentModelDefinitionSchema).optional(),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

export const ListProviderModesResponseMessageSchema = z.object({
  type: z.literal("list_provider_modes_response"),
  payload: z.object({
    provider: AgentProviderSchema,
    modes: z.array(AgentModeSchema).optional(),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

export const ProviderControlsListResponseMessageSchema = z.object({
  type: z.literal("provider.controls.list.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    controls: z.array(AgentOptionControlSchema).optional(),
    /** Effective options for the draft: `config.json` defaults merged with the draft's own. */
    options: ProviderOptionsSchema.optional(),
    defaults: ProviderOptionsSchema.optional(),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const GetProvidersSnapshotResponseMessageSchema = z.object({
  type: z.literal("get_providers_snapshot_response"),
  payload: z.object({
    cwd: z.string().optional(),
    entries: z.array(ProviderSnapshotEntrySchema),
    compactSnapshot: CompactProviderSnapshotSchema.optional(),
    snapshotHash: z.string().optional(),
    fetchedAt: z.record(z.string(), z.string()).optional(),
    notModified: z.boolean().optional(),
    generatedAt: z.string(),
    requestId: z.string(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const ProvidersSnapshotUpdateMessageSchema = z.object({
  type: z.literal("providers_snapshot_update"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    cwd: z.string().optional(),
    entries: z.array(ProviderSnapshotEntrySchema),
    compactSnapshot: CompactProviderSnapshotSchema.optional(),
    snapshotHash: z.string().optional(),
    fetchedAt: z.record(z.string(), z.string()).optional(),
    generatedAt: z.string(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const RefreshProvidersSnapshotResponseMessageSchema = z.object({
  type: z.literal("refresh_providers_snapshot_response"),
  payload: z.object({
    requestId: z.string(),
    acknowledged: z.boolean(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const ProviderDiagnosticResponseMessageSchema = z.object({
  type: z.literal("provider_diagnostic_response"),
  payload: z.object({
    provider: AgentProviderSchema,
    diagnostic: z.string(),
    requestId: z.string(),
  }),
});

/** Provider-owned facts; `version` is an opaque string the app shows as written. */
export const ProviderInstallationInspectionSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("installed"), version: z.string().optional() }),
  z.object({ status: z.literal("not_installed") }),
  z.object({ status: z.literal("error"), message: z.string() }),
]);

export const ProviderInstallationSchema = z.object({
  installUrl: z.string().optional(),
  updateUrl: z.string().optional(),
  /** Absent when the provider does not report its installation. */
  inspection: ProviderInstallationInspectionSchema.optional(),
  /** True when the provider can run its own update through `provider.installation.update`. */
  canUpdate: z.boolean().optional(),
});

export const ProviderInstallationInspectResponseMessageSchema = z.object({
  type: z.literal("provider.installation.inspect.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    /** Null when the provider declares no installation contract. */
    installation: ProviderInstallationSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

/**
 * The provider's answer to "is a newer version available". `versions` and `message` are opaque
 * strings the app shows as written. `error` means the check threw or missed its deadline.
 */
export const ProviderInstallationUpdateCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("current") }),
  z.object({
    status: z.literal("available"),
    versions: z.array(z.string()).optional(),
    message: z.string().optional(),
  }),
  z.object({ status: z.literal("unknown"), message: z.string().optional() }),
  z.object({ status: z.literal("error"), message: z.string() }),
]);

export const ProviderInstallationCheckUpdatesResponseMessageSchema = z.object({
  type: z.literal("provider.installation.check_updates.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    /** Null when the provider cannot check for updates. */
    updateCheck: ProviderInstallationUpdateCheckSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

/** One piece of updater output, shown unchanged and in order. */
export const ProviderInstallationUpdateOutputSchema = z.object({
  type: z.enum(["stdout", "stderr", "message"]),
  text: z.string(),
});

/** The state of one provider update. Messages are the provider's, shown as written. */
export const ProviderInstallationUpdateOperationSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("running"), id: z.string(), startedAt: z.string() }),
  z.object({
    status: z.literal("succeeded"),
    id: z.string(),
    startedAt: z.string(),
    finishedAt: z.string(),
    message: z.string().optional(),
  }),
  z.object({
    status: z.literal("failed"),
    id: z.string(),
    startedAt: z.string(),
    finishedAt: z.string(),
    message: z.string(),
  }),
]);

/** The latest update of a provider since the daemon started, with its retained output. */
export const ProviderInstallationUpdateSchema = z.object({
  operation: ProviderInstallationUpdateOperationSchema,
  output: z.array(ProviderInstallationUpdateOutputSchema),
  /** True when the oldest output was dropped to stay within the daemon's output limit. */
  truncated: z.boolean().optional(),
});

export const ProviderInstallationUpdateResponseMessageSchema = z.object({
  type: z.literal("provider.installation.update.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    /** The update this request started, or the one already running. */
    update: ProviderInstallationUpdateSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const ProviderInstallationUpdateSubscribeResponseMessageSchema = z.object({
  type: z.literal("provider.installation.update.subscribe.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    subscriptionId: z.string().optional(),
    /** Null when the provider has not been updated since the daemon started. */
    update: ProviderInstallationUpdateSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const ProviderInstanceSecretsSetResponseMessageSchema = z.object({
  type: z.literal("provider.instance.secrets.set.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    /** Whether each secret field has a stored value. Never a value. Null when `error` is set. */
    secretStatus: z.record(z.string(), z.boolean()).nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

/**
 * Sent to `provider.installation.update.subscribe` owners when an update starts, reports output
 * or finishes. `output` holds only the entries new since the previous progress for `operation.id`.
 */
export const ProviderInstallationUpdateProgressMessageSchema = z.object({
  type: z.literal("provider.installation.update.progress"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    provider: AgentProviderSchema,
    operation: ProviderInstallationUpdateOperationSchema,
    output: z.array(ProviderInstallationUpdateOutputSchema),
  }),
});

/**
 * Sent to `provider.installation.update.subscribe` owners when a refresh of the provider drops
 * the failed update `operationId`, so the provider has no current update.
 */
export const ProviderInstallationUpdateClearedMessageSchema = z.object({
  type: z.literal("provider.installation.update.cleared"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    provider: AgentProviderSchema,
    operationId: z.string(),
  }),
});

export const ProviderUsageToneSchema = z.enum(["default", "ok", "warning", "danger"]);
export const ProviderUsageStatusSchema = z.enum(["available", "unavailable", "error"]);

export const ProviderUsageWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  /**
   * A few characters naming the window where space is tight, e.g. "5h" or "wk". An empty string
   * shows the percent alone; leaving it out shows `label`.
   */
  shortLabel: z.string().optional(),
  /** Shown in the usage summary until the user pins windows of their own. */
  summary: z.boolean().optional(),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
  durationSeconds: z.number().optional(),
  runsOutAt: z.string().nullable().optional(),
  shortfallPct: z.number().nullable().optional(),
  tone: ProviderUsageToneSchema.optional(),
});

export const ProviderUsageBalanceSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** Like a window's `shortLabel`: names the balance where space is tight, e.g. "cr". */
  shortLabel: z.string().optional(),
  used: z.number().nullable().optional(),
  remaining: z.number().nullable().optional(),
  limit: z.number().nullable().optional(),
  unit: z.enum(["usd", "credits", "requests", "tokens"]),
  resetsAt: z.string().nullable().optional(),
  tone: ProviderUsageToneSchema.optional(),
});

export const ProviderUsageDetailSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.string(),
  tone: ProviderUsageToneSchema.optional(),
});

export const ProviderUsageSchema = z.object({
  providerId: z.string(),
  displayName: z.string(),
  status: ProviderUsageStatusSchema,
  planLabel: z.string().nullable(),
  sourceLabel: z.string().nullable().optional(),
  fetchedAt: z.string().nullable().optional(),
  nextRefreshAt: z.string().nullable().optional(),
  windows: z.array(ProviderUsageWindowSchema),
  balances: z.array(ProviderUsageBalanceSchema).optional(),
  details: z.array(ProviderUsageDetailSchema).optional(),
  error: z.string().nullable().optional(),
});

export const UsageProblemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("expired"),
    expiresAt: z.iso.datetime(),
    refreshedBy: z.string().optional(),
  }),
  z.object({
    kind: z.literal("rejected"),
    status: z.number().int(),
    refreshedBy: z.string().optional(),
  }),
  z.object({ kind: z.literal("no_quota"), detail: z.string() }),
]);
const WindowSchema = ProviderUsageWindowSchema.omit({
  shortLabel: true,
  summary: true,
  durationSeconds: true,
  tone: true,
});
const BalanceSchema = ProviderUsageBalanceSchema.omit({ shortLabel: true, tone: true });
const DetailSchema = ProviderUsageDetailSchema.omit({ tone: true });
export const CompactUsageReportSchema = z.object({
  sourceId: z.string(),
  sourceLabel: z.string(),
  account: z.string().optional(),
  refresh: z.enum(["automatic", "manual"]).optional(),
  status: z.enum(["pending", "available", "not_fetched", "unavailable", "error"]),
  fetchedAt: z.string().optional(),
  successfulAt: z.string().optional(),
  lastSuccessfulAt: z.string().optional(),
  stale: z.boolean().optional(),
  planLabel: z.string().optional(),
  observedAt: z.string().optional(),
  error: z.string().optional(),
  retryAt: z.string().optional(),
  problem: UsageProblemSchema.optional(),
  windows: z.array(WindowSchema).optional(),
  balances: z.array(BalanceSchema).optional(),
  details: z.array(DetailSchema).optional(),
});

const ProfileUsageSchema = z.object({
  usage: z.record(z.string(), CompactUsageReportSchema),
  usageReportIds: z.array(z.array(z.string())),
});
export type ProfileUsage = z.infer<typeof ProfileUsageSchema>;

export const GetDaemonConfigResponseMessageSchema = z.object({
  type: z.literal("get_daemon_config_response"),
  payload: z
    .object({
      requestId: z.string(),
      config: MutableDaemonConfigSchema,
      profileUsage: ProfileUsageSchema.optional(),
    })
    .passthrough(),
});

const AvailableUsageReportSchema = z.object({
  status: z.literal("available"),
  planLabel: z.string().optional(),
  observedAt: z.string().optional(),
  windows: z.array(ProviderUsageWindowSchema),
  balances: z.array(ProviderUsageBalanceSchema).optional(),
  details: z.array(ProviderUsageDetailSchema).optional(),
});
/**
 * A failed fetch. `retryAt` is when the source says asking again can succeed, such as a vendor's
 * rate limit ending; nothing polls the source before then except the user's Refresh.
 */
const UsageErrorReportSchema = z.object({
  status: z.literal("error"),
  error: z.string(),
  retryAt: z.iso.datetime().optional(),
});
export const UsageReportSchema = z.discriminatedUnion("status", [
  AvailableUsageReportSchema,
  z.object({ status: z.literal("unavailable"), problem: UsageProblemSchema }),
  UsageErrorReportSchema,
]);
/**
 * When a usage source fetches. "manual" fetches only on the user's Refresh, never on a list,
 * poll or observation. Absent means "automatic".
 */
export const UsageRefreshSchema = z.enum(["automatic", "manual"]);
export type UsageRefresh = z.infer<typeof UsageRefreshSchema>;
/** A configured provider, as usage reports name the logins it runs on. */
const ProviderInstanceRefSchema = z.object({ id: z.string(), label: z.string() });
export type ProviderInstanceRef = z.infer<typeof ProviderInstanceRefSchema>;
/**
 * A report's latest outcome. `not_fetched` is a manual source the user has not refreshed since the
 * daemon started; sources never return it.
 */
const UsageEntryReportSchema = z.discriminatedUnion("status", [
  ...UsageReportSchema.options,
  z.object({ status: z.literal("not_fetched") }),
]);
export const UsageUnresolvedTierSchema = z.enum(["attention", "not_reporting"]);
export const UsageUnresolvedSchema = z.object({
  tier: UsageUnresolvedTierSchema,
  reason: z.string().min(1),
  harnessId: z.string().min(1).optional(),
  title: z.string().min(1),
  detail: z.string().min(1),
  shortReason: z.string().min(1).optional(),
});
export const UsageReportEntrySchema = z.object({
  id: z.string(),
  account: z.object({ label: z.string().optional() }),
  fetchedAt: z.string(),
  sourceId: z.string(),
  providerId: z.string().optional(),
  sourceLabel: z.string(),
  icon: z.string().optional(),
  /** Host hint for whether this report starts shown until the user overrides it. Absent means true. */
  defaultEnabled: z.boolean().optional(),
  /** Providers running on this account. Absent from older hosts and for logins no provider owns. */
  providerInstances: z.array(ProviderInstanceRefSchema).optional(),
  /** Absent means "automatic". */
  refresh: UsageRefreshSchema.optional(),
  report: UsageEntryReportSchema,
  unresolved: UsageUnresolvedSchema.optional(),
  // Successful completion time; fetchedAt remains the attempt timestamp for ordering.
  successfulAt: z.string().optional(),
  /**
   * Present while an automatic refresh is transiently deferred (e.g. a vendor rate limit within
   * the grace window) and `report` continues to serve the last successful snapshot.
   */
  refreshDeferred: z
    .object({
      reason: z.string(),
      retryAt: z.iso.datetime(),
    })
    .optional(),
  lastSuccessful: z
    .object({ fetchedAt: z.string(), report: AvailableUsageReportSchema })
    .optional(),
  loginErrors: z
    .array(
      z.object({
        harness: z.string(),
        report: z.discriminatedUnion("status", [
          z.object({ status: z.literal("unavailable"), problem: UsageProblemSchema }),
          UsageErrorReportSchema,
        ]),
      }),
    )
    .optional(),
});
/**
 * Sent in the `status` envelope when the daemon updates a cached report on its own, e.g. from a
 * Claude or Codex turn's rate-limit event. Only to sources subscribed to
 * `status.usage_report_changed`.
 */
export const UsageReportChangedStatusPayloadSchema = z.object({
  status: z.literal("usage_report_changed"),
  report: UsageReportEntrySchema,
});
export type UsageReportChangedStatusPayload = z.infer<typeof UsageReportChangedStatusPayloadSchema>;
export const UsageListReportsUpdateMessageSchema = z.object({
  type: z.literal("usage.list_reports.update"),
  payload: z.object({ requestId: z.string(), report: UsageReportEntrySchema }),
});
export const UsageListReportsResponseMessageSchema = z.object({
  type: z.literal("usage.list_reports.response"),
  payload: z.object({ requestId: z.string(), error: z.string().nullable() }),
});

const AgentSlashCommandSchema = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string(),
  kind: z.enum(["command", "skill"]).optional().catch("command"),
});

export const ListCommandsResponseSchema = z.object({
  type: z.literal("list_commands_response"),
  payload: z.object({
    agentId: z.string().optional(),
    commands: z.array(AgentSlashCommandSchema),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

// ============================================================================
// Terminal Outbound Messages
// ============================================================================

const TerminalInfoSchema = z.object({
  createdAt: z.string().nullable().optional(),
  id: z.string(),
  name: z.string(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  title: z.string().optional(),
});

export const TerminalCellSchema = z.object({
  char: z.string(),
  fg: z.number().optional(),
  bg: z.number().optional(),
  fgMode: z.number().optional(),
  bgMode: z.number().optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  dim: z.boolean().optional(),
  inverse: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
});

export const TerminalCursorStyleSchema = z.enum(["block", "underline", "bar"]);

export const TerminalCursorSchema = z.object({
  row: z.number(),
  col: z.number(),
  hidden: z.boolean().optional(),
  style: TerminalCursorStyleSchema.optional(),
  blink: z.boolean().optional(),
});

export const TerminalStateSchema = z.object({
  rows: z.number(),
  cols: z.number(),
  grid: z.array(z.array(TerminalCellSchema)),
  scrollback: z.array(z.array(TerminalCellSchema)),
  cursor: TerminalCursorSchema,
  title: z.string().optional(),
  // Per-row soft-wrap flags aligned 1:1 with `grid` / `scrollback`. `true` means
  // the row continued onto the next row (xterm's GRID_LINE_WRAPPED equivalent),
  // so the client can re-wrap the logical line on resize instead of freezing it
  // at the snapshot width. Optional: only sent to clients that advertise the
  // `terminalReflowableSnapshot` capability, so old daemons/clients are unaffected.
  gridWrapped: z.array(z.boolean()).optional(),
  scrollbackWrapped: z.array(z.boolean()).optional(),
});

export const ListTerminalsResponseSchema = z.object({
  type: z.literal("list_terminals_response"),
  payload: z.object({
    cwd: z.string().optional(),
    terminals: z.array(TerminalInfoSchema.partial({ cwd: true })),
    requestId: z.string(),
  }),
});

export const TerminalsChangedSchema = z.object({
  type: z.literal("terminals_changed"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    requestId: z.string().optional(),
    workspaceId: z.string().optional(),
    cwd: z.string().optional(),
    terminals: z.array(TerminalInfoSchema.partial({ cwd: true })),
  }),
});

export const CreateTerminalResponseSchema = z.object({
  type: z.literal("create_terminal_response"),
  payload: z.object({
    terminal: TerminalInfoSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const RenameTerminalResponseSchema = z.object({
  type: z.literal("terminal.rename.response"),
  payload: z.object({
    requestId: z.string(),
    success: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const SubscribeTerminalResponseSchema = z.object({
  type: z.literal("subscribe_terminal_response"),
  payload: z.union([
    z.object({
      terminalId: z.string(),
      slot: z.number().int().min(0).max(255),
      subscriptionId: z.string().optional(),
      error: z.null(),
      requestId: z.string(),
    }),
    z.object({
      terminalId: z.string(),
      error: z.string(),
      requestId: z.string(),
    }),
  ]),
});

export const KillTerminalResponseSchema = z.object({
  type: z.literal("kill_terminal_response"),
  payload: z.object({
    terminalId: z.string(),
    success: z.boolean(),
    requestId: z.string(),
  }),
});

export const CaptureTerminalResponseSchema = z.object({
  type: z.literal("capture_terminal_response"),
  payload: z.object({
    terminalId: z.string(),
    lines: z.array(z.string()),
    totalLines: z.number().int().nonnegative(),
    requestId: z.string(),
  }),
});

export const TerminalStreamExitSchema = z.object({
  type: z.literal("terminal_stream_exit"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    terminalId: z.string(),
    // Observation failure; the underlying terminal process may still be running.
    error: z.string().optional(),
  }),
});

const KNOWN_PLUGIN_NOTIFICATION_OPEN_TYPES = new Set(["agent", "workspace", "screen"]);

const KnownPluginNotificationOpenTargetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("agent"),
    agentId: z.string(),
  }),
  z.object({
    type: z.literal("workspace"),
    workspaceId: z.string(),
  }),
  z.object({
    type: z.literal("screen"),
    screenId: z.string(),
    params: z.record(z.string(), z.string()).optional(),
  }),
]);

export const PluginNotificationOpenTargetSchema = z.union([
  KnownPluginNotificationOpenTargetSchema,
  z.object({
    type: z.string().refine((value) => !KNOWN_PLUGIN_NOTIFICATION_OPEN_TYPES.has(value)),
  }),
]);

export type PluginNotificationOpenTarget = z.infer<typeof PluginNotificationOpenTargetSchema>;

export const PluginNotificationMessageSchema = z.object({
  type: z.literal("plugin.notification"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    serverId: z.string().optional(),
    pluginId: z.string(),
    notificationId: z.string(),
    title: z.string(),
    body: z.string(),
    open: PluginNotificationOpenTargetSchema.optional(),
    data: z.record(z.string(), JsonWireValueSchema).optional(),
  }),
});

export type PluginNotificationMessage = z.infer<typeof PluginNotificationMessageSchema>;

export const PluginStatusSchema = z.enum(["running", "disabled", "failed"]);
export type PluginStatus = z.infer<typeof PluginStatusSchema>;

export const PluginNpmInstallationSchema = z.object({
  packageName: z.string(),
  requestedSpec: z.string(),
  version: z.string(),
  integrity: z.string(),
});

export const PluginListItemSchema = z.object({
  id: PluginIdSchema,
  name: z.string().optional(),
  icon: z.string().optional(),
  media: z.array(z.string()).optional(),
  description: z.string().optional(),
  path: z.string(),
  enabled: z.boolean(),
  // COMPAT(pluginRequired): added in v0.20.4, older daemons omit this field; remove compat note after 2027-06-09.
  required: z.boolean().optional(),
  status: PluginStatusSchema,
  source: z.enum(["directory", "git"]).optional(),
  npm: PluginNpmInstallationSchema.optional(),
  installation: PluginInstallationSchema.optional(),
  remote: z.string().optional(),
  ref: z.string().optional(),
  commit: z.string().optional(),
  error: z.string().optional(),
});
export type PluginListItem = z.infer<typeof PluginListItemSchema>;

export const PluginLogEntrySchema = z.object({
  sequence: z.number().int().nonnegative(),
  timestamp: z.string().datetime(),
  stream: z.enum(["stdout", "stderr"]),
  message: z.string(),
});
export type PluginLogEntry = z.infer<typeof PluginLogEntrySchema>;

export const PluginListResponseSchema = z.object({
  type: z.literal("plugin.list.response"),
  payload: z.object({ requestId: z.string(), plugins: z.array(PluginListItemSchema) }),
});

export const PluginLogsGetResponseSchema = z.object({
  type: z.literal("plugin.logs.get.response"),
  payload: z.object({
    requestId: z.string(),
    pluginId: PluginIdSchema,
    entries: z.array(PluginLogEntrySchema),
  }),
});

export const PluginDirectoryInstallResponseSchema = z.object({
  type: z.literal("plugin.directory.install.response"),
  payload: z.object({ requestId: z.string(), plugin: PluginListItemSchema }),
});

export const PluginSourceInstallResponseSchema = z.object({
  type: z.literal("plugin.source.install.response"),
  payload: z.object({ requestId: z.string(), plugin: PluginListItemSchema }),
});

export const PluginSourceStatusItemSchema = z.object({
  id: PluginIdSchema,
  source: z.enum(["directory", "git"]),
  npm: PluginNpmInstallationSchema.optional(),
  installation: PluginInstallationSchema.optional(),
  path: z.string(),
  remote: z.string().optional(),
  ref: z.string().optional(),
  currentCommit: z.string().optional(),
  latestCommit: z.string().optional(),
  commitsBehind: z.number().int().nonnegative().optional(),
  updateAvailable: z.boolean().optional(),
});
export type PluginSourceStatusItem = z.infer<typeof PluginSourceStatusItemSchema>;

/** The host's plugin directory index, fetched by the daemon from its configured registry. */
export const PluginUpdatePreviewSchema = z.object({
  id: PluginIdSchema,
  outcome: z.enum(["update", "current", "installed-newer", "local", "error"]),
  current: PluginInstallationSchema.optional(),
  target: PluginUpdateTargetSchema.optional(),
  links: z.array(z.string()),
  proposal: PluginUpdateProposalSchema.optional(),
  error: z.string().optional(),
});
export type PluginUpdatePreview = z.infer<typeof PluginUpdatePreviewSchema>;
export const PluginUpdateResultSchema = z.object({
  id: PluginIdSchema,
  outcome: z.enum(["updated", "error"]),
  plugin: PluginListItemSchema.optional(),
  error: z.string().optional(),
  warning: z.string().optional(),
});
export type PluginUpdateResult = z.infer<typeof PluginUpdateResultSchema>;
export const PluginUpdatePreviewResponseSchema = z.object({
  type: z.literal("plugin.source.update.preview.response"),
  payload: z.object({ requestId: z.string(), plugins: z.array(PluginUpdatePreviewSchema) }),
});
export const PluginUpdateApplyResponseSchema = z.object({
  type: z.literal("plugin.source.update.apply.response"),
  payload: z.object({ requestId: z.string(), plugins: z.array(PluginUpdateResultSchema) }),
});

function pluginActionResponse<const Type extends string>(type: Type) {
  return z.object({
    type: z.literal(type),
    payload: z.object({ requestId: z.string(), plugin: PluginListItemSchema }),
  });
}

export const PluginReloadResponseSchema = pluginActionResponse("plugin.reload.response");
export const PluginEnableResponseSchema = pluginActionResponse("plugin.enable.response");
export const PluginDisableResponseSchema = pluginActionResponse("plugin.disable.response");
export const PluginSetRequiredResponseSchema = pluginActionResponse("plugin.set_required.response");
export const PluginRemoveResponseSchema = z.object({
  type: z.literal("plugin.remove.response"),
  payload: z.object({ requestId: z.string() }),
});

export const PluginRpcInvokeResponseSchema = z.object({
  type: z.literal("plugin.rpc.invoke.response"),
  payload: z.object({
    requestId: z.string(),
    output: z.unknown().optional(),
  }),
});

export const PluginRpcSubscribeResponseSchema = z.object({
  type: z.literal("plugin.rpc.subscribe.response"),
  payload: z.object({ requestId: z.string(), subscriptionId: z.string() }),
});

/** A JSON subscription event. A `Uint8Array` event rides as binary opcode 0x20 instead. */
export const PluginRpcEventSchema = z.object({
  type: z.literal("plugin.rpc.event"),
  payload: z.object({ subscriptionId: z.string(), event: z.unknown() }),
});

export const PluginRpcClosedSchema = z.object({
  type: z.literal("plugin.rpc.closed"),
  payload: z.object({ subscriptionId: z.string(), error: z.string().optional() }),
});

export const SessionOutboundMessageSchema = z.discriminatedUnion("type", [
  DaemonClientsListResponseSchema,
  HostsListResponseSchema,
  HostsChangedSchema,
  HostsAddResponseSchema,
  HostsUpdateResponseSchema,
  HostsSetLabelResponseSchema,
  HostsRemoveResponseSchema,
  HostsLinkOpenResponseSchema,
  HostsRouteOpenResponseSchema,
  HostsRouteFrameSchema,
  HostsRouteClosedSchema,
  AccessStatusGetResponseSchema,
  AccessPolicySetResponseSchema,
  AccessAccountsListResponseSchema,
  AccessAccountsChangedSchema,
  AccessAccountUpdateResponseSchema,
  AccessAccountAvatarSetResponseSchema,
  AccessAccountAvatarGetResponseSchema,
  AccessAccountRevokeResponseSchema,
  AccessAccountUpsertExternalResponseSchema,
  AccessCredentialRevokeResponseSchema,
  AccessInvitationCreateResponseSchema,
  AccessInvitationListResponseSchema,
  AccessInvitationRevokeResponseSchema,
  AccessSessionEvictResponseSchema,
  AccessSessionSetScopeResponseSchema,
  AuthenticationListSourcesResponseSchema,
  AuthenticationStartResponseSchema,
  AuthenticationObserveAttemptResponseSchema,
  AuthenticationInputResponseSchema,
  AuthenticationCancelResponseSchema,
  AuthenticationDisconnectResponseSchema,
  AuthenticationRevokeResponseSchema,
  AuthenticationSourcesUpdateSchema,
  AuthenticationAttemptUpdateSchema,
  SubscriptionReleaseResponseSchema,
  SessionEventsSetSubscriptionResponseSchema,
  PluginListResponseSchema,
  PluginLogsGetResponseSchema,
  PluginDirectoryInstallResponseSchema,
  PluginSourceInstallResponseSchema,
  PluginUpdatePreviewResponseSchema,
  PluginUpdateApplyResponseSchema,
  PluginReloadResponseSchema,
  PluginEnableResponseSchema,
  PluginDisableResponseSchema,
  PluginSetRequiredResponseSchema,
  PluginRemoveResponseSchema,
  PluginRpcInvokeResponseSchema,
  PluginRpcSubscribeResponseSchema,
  PluginRpcEventSchema,
  PluginRpcClosedSchema,
  DictationStreamAckMessageSchema,
  DictationStreamFinishAcceptedMessageSchema,
  DictationStreamPartialMessageSchema,
  DictationStreamFinalMessageSchema,
  DictationStreamErrorMessageSchema,
  StatusMessageSchema,
  PongMessageSchema,
  RpcErrorMessageSchema,
  AgentUpdateMessageSchema,
  WorkspaceUpdateMessageSchema,
  ProjectUpdateMessageSchema,
  ProjectListResponseMessageSchema,
  WorkspaceSetupProgressMessageSchema,
  WorkspaceSetupSubscribeResponseSchema,
  WorkspaceSetupRunResponseMessageSchema,
  AgentStreamMessageSchema,
  FetchAgentsResponseMessageSchema,
  FetchAgentHistoryResponseMessageSchema,
  FetchRecentProviderSessionsResponseMessageSchema,
  FetchWorkspacesResponseMessageSchema,
  FetchWorkspaceResponseMessageSchema,
  ProjectAddResponseSchema,
  ProjectCreateDirectoryResponseSchema,
  OpenProjectResponseMessageSchema,
  WorkspaceGithubSearchRepositoriesResponseSchema,
  ProjectGithubCloneResponseSchema,
  ArchiveWorkspaceResponseMessageSchema,
  FetchAgentResponseMessageSchema,
  FetchAgentTimelineResponseMessageSchema,
  AgentTimelineReplacementMessageSchema,
  AgentTimelineRewindMessageSchema,
  AgentTimelineSearchResponseMessageSchema,
  ProviderSubagentListResponseMessageSchema,
  ProviderSubagentsListBatchResponseSchema,
  ProviderSubagentTimelineResponseMessageSchema,
  ProviderSubagentUpdateMessageSchema,
  AgentBackgroundWorkListResponseMessageSchema,
  AgentBackgroundWorkStopResponseMessageSchema,
  AgentBackgroundWorkUpdateMessageSchema,
  AgentQueueSyncResponseMessageSchema,
  AgentQueueWithdrawResponseMessageSchema,
  AgentQueuePromoteResponseMessageSchema,
  AgentQueueUpdateMessageSchema,
  LiveHeartbeatSyncResponseMessageSchema,
  LiveHeartbeatUpdateMessageSchema,
  SetAgentTimelineSubscriptionResponseMessageSchema,
  AgentForkContextResponseMessageSchema,
  CancelAgentResponseMessageSchema,
  ClearAgentAttentionResponseMessageSchema,
  WorkspaceCreateResponseSchema,
  AgentCreateResponseSchema,
  WorkspaceCreationUpdateSchema,
  AgentCreationUpdateSchema,
  CreationSubscribeResponseSchema,
  SendAgentMessageResponseMessageSchema,
  AgentProviderSwitchResponseMessageSchema,
  DaemonGetStatusResponseSchema,
  DaemonConfigReloadResponseSchema,
  DaemonAuthPasswordSetResponseSchema,
  DiagnosticsResponseSchema,
  GetDaemonConfigResponseMessageSchema,
  SetDaemonConfigResponseMessageSchema,
  ReadProjectConfigResponseMessageSchema,
  WriteProjectConfigResponseMessageSchema,
  SetAgentModeResponseMessageSchema,
  SetAgentModelResponseMessageSchema,
  SetAgentThinkingResponseMessageSchema,
  AgentConfigApplyResponseMessageSchema,
  AgentDetachResponseMessageSchema,
  AgentRewindResponseMessageSchema,
  UpdateAgentResponseMessageSchema,
  ProjectRenameResponseSchema,
  ...ren.renResponses,
  ProjectRemoveResponseSchema,
  WorkspaceTitleSetResponseSchema,
  AgentMetadataUpdateResponseSchema,
  WorkspaceMetadataUpdateResponseSchema,
  WorkspaceBaseBranchSetResponseSchema,
  WorkspaceRecoveryInspectResponseSchema,
  WorkspaceRecoveryRestoreResponseSchema,
  WorkspaceArchiveListResponseSchema,
  WorkspaceArchiveInspectResponseSchema,
  WaitForFinishResponseMessageSchema,
  AgentPermissionRequestMessageSchema,
  AgentPermissionResolvedMessageSchema,
  AgentDeletedMessageSchema,
  AgentArchivedMessageSchema,
  DiffSubscribeResponseSchema,
  CheckoutStatusResponseSchema,
  CheckoutCommitsListResponseSchema,
  CheckoutCommitFileDiffResponseSchema,
  BranchSuggestionsResponseSchema,
  DirectorySuggestionsResponseSchema,
  FileExplorerResponseSchema,
  FileUploadResponseSchema,
  ListProviderModelsResponseMessageSchema,
  ListProviderModesResponseMessageSchema,
  ProviderControlsListResponseMessageSchema,
  GetProvidersSnapshotResponseMessageSchema,
  ProvidersSnapshotUpdateMessageSchema,
  RefreshProvidersSnapshotResponseMessageSchema,
  ProviderDiagnosticResponseMessageSchema,
  ProviderInstallationInspectResponseMessageSchema,
  ProviderInstallationCheckUpdatesResponseMessageSchema,
  ProviderInstallationUpdateResponseMessageSchema,
  ProviderInstallationUpdateSubscribeResponseMessageSchema,
  ProviderInstanceSecretsSetResponseMessageSchema,
  ProviderInstallationUpdateProgressMessageSchema,
  ProviderInstallationUpdateClearedMessageSchema,
  UsageListReportsUpdateMessageSchema,
  UsageListReportsResponseMessageSchema,
  ListCommandsResponseSchema,
  ListTerminalsResponseSchema,
  TerminalsChangedSchema,
  CreateTerminalResponseSchema,
  RenameTerminalResponseSchema,
  SubscribeTerminalResponseSchema,
  KillTerminalResponseSchema,
  CaptureTerminalResponseSchema,
  TerminalStreamExitSchema,
  PluginNotificationMessageSchema,
  ScheduleCreateResponseSchema,
  ScheduleListResponseSchema,
  SpeechLocalModelsListResponseSchema,
  SpeechLocalModelsDownloadResponseSchema,
  SpeechLocalModelsDeleteResponseSchema,
  ScheduleInspectResponseSchema,
  SchedulePauseResponseSchema,
  ScheduleResumeResponseSchema,
  ScheduleDeleteResponseSchema,
  ScheduleRunOnceResponseSchema,
  ScheduleUpdateResponseSchema,
]);

export type SessionOutboundMessage = z.infer<typeof SessionOutboundMessageSchema>;

// Type exports for individual message types
export type StatusMessage = z.infer<typeof StatusMessageSchema>;
export type ServerCapabilityState = z.infer<typeof ServerCapabilityStateSchema>;
export type ServerVoiceCapabilities = z.infer<typeof ServerVoiceCapabilitiesSchema>;
export type ServerCapabilities = z.infer<typeof ServerCapabilitiesSchema>;
export type ServerInfoStatusPayload = z.infer<typeof ServerInfoStatusPayloadSchema>;
export type RpcErrorMessage = z.infer<typeof RpcErrorMessageSchema>;
export type AgentUpdateMessage = z.infer<typeof AgentUpdateMessageSchema>;
export type WorkspaceSetupProgressMessage = z.infer<typeof WorkspaceSetupProgressMessageSchema>;
export type WorkspaceSetupSnapshot = z.infer<typeof WorkspaceSetupSnapshotSchema>;
export type WorkspaceSetupRunResponseMessage = z.infer<
  typeof WorkspaceSetupRunResponseMessageSchema
>;
export type AgentStreamMessage = z.infer<typeof AgentStreamMessageSchema>;
export type ProjectCheckoutLitePayload = z.infer<typeof ProjectCheckoutLitePayloadSchema>;
export type ProjectPlacementPayload = z.infer<typeof ProjectPlacementPayloadSchema>;
export type WorkspaceStateBucket = z.infer<typeof WorkspaceStateBucketSchema>;
export type WorkspaceDescriptorPayload = z.infer<typeof WorkspaceDescriptorPayloadSchema>;
export type WorkspaceProjectDescriptorPayload = z.infer<
  typeof WorkspaceProjectDescriptorPayloadSchema
>;
export type ProjectListResponseMessage = z.infer<typeof ProjectListResponseMessageSchema>;
export type FetchAgentsResponseMessage = z.infer<typeof FetchAgentsResponseMessageSchema>;
export type FetchAgentHistoryResponseMessage = z.infer<
  typeof FetchAgentHistoryResponseMessageSchema
>;
export type FetchRecentProviderSessionsResponseMessage = z.infer<
  typeof FetchRecentProviderSessionsResponseMessageSchema
>;
export type FetchWorkspacesResponseMessage = z.infer<typeof FetchWorkspacesResponseMessageSchema>;
export type FetchWorkspaceResponseMessage = z.infer<typeof FetchWorkspaceResponseMessageSchema>;
export type ProjectAddResponse = z.infer<typeof ProjectAddResponseSchema>;
export type ProjectCreateDirectoryResponse = z.infer<typeof ProjectCreateDirectoryResponseSchema>;
export type OpenProjectResponseMessage = z.infer<typeof OpenProjectResponseMessageSchema>;
export type WorkspaceGithubSearchRepositoriesResponse = z.infer<
  typeof WorkspaceGithubSearchRepositoriesResponseSchema
>;
export type GithubRepository = z.infer<typeof GithubRepositorySchema>;
export type ProjectGithubCloneResponse = z.infer<typeof ProjectGithubCloneResponseSchema>;
export type ArchiveWorkspaceResponseMessage = z.infer<typeof ArchiveWorkspaceResponseMessageSchema>;
export type FetchAgentResponseMessage = z.infer<typeof FetchAgentResponseMessageSchema>;
export type FetchAgentTimelineResponseMessage = z.infer<
  typeof FetchAgentTimelineResponseMessageSchema
>;
export type AgentForkContextResponseMessage = z.infer<typeof AgentForkContextResponseMessageSchema>;
export type CancelAgentResponseMessage = z.infer<typeof CancelAgentResponseMessageSchema>;
export type SendAgentMessageResponseMessage = z.infer<typeof SendAgentMessageResponseMessageSchema>;
export type AgentProviderSwitchResponseMessage = z.infer<
  typeof AgentProviderSwitchResponseMessageSchema
>;
export type SetAgentModeResponseMessage = z.infer<typeof SetAgentModeResponseMessageSchema>;
export type SetAgentModelResponseMessage = z.infer<typeof SetAgentModelResponseMessageSchema>;
export type SetAgentThinkingResponseMessage = z.infer<typeof SetAgentThinkingResponseMessageSchema>;
export type AgentConfigApplyResponseMessage = z.infer<typeof AgentConfigApplyResponseMessageSchema>;
export type AgentDetachResponseMessage = z.infer<typeof AgentDetachResponseMessageSchema>;
export type AgentRewindResponseMessage = z.infer<typeof AgentRewindResponseMessageSchema>;
export type UpdateAgentResponseMessage = z.infer<typeof UpdateAgentResponseMessageSchema>;
export type ProjectRenameResponse = z.infer<typeof ProjectRenameResponseSchema>;
export type ProjectRemoveResponse = z.infer<typeof ProjectRemoveResponseSchema>;
export type WorkspaceTitleSetResponse = z.infer<typeof WorkspaceTitleSetResponseSchema>;
export type WorkspaceTitleSetResponsePayload = z.infer<
  typeof WorkspaceTitleSetResponsePayloadSchema
>;
export type WorkspaceRecoveryState = z.infer<typeof WorkspaceRecoveryStateSchema>;
export type WorkspaceRecoveryInspectResponse = z.infer<
  typeof WorkspaceRecoveryInspectResponseSchema
>;
export type WorkspaceRecoveryRestoreResponse = z.infer<
  typeof WorkspaceRecoveryRestoreResponseSchema
>;
export type ArchivedWorkspacePayload = z.infer<typeof ArchivedWorkspacePayloadSchema>;
export type WorkspaceArchiveWarning = z.infer<typeof WorkspaceArchiveWarningSchema>;
export type ProjectRemoveBlockedWorkspace = z.infer<typeof ProjectRemoveBlockedWorkspaceSchema>;
export type WorkspaceArchiveListResponse = z.infer<typeof WorkspaceArchiveListResponseSchema>;
export type WorkspaceArchiveInspectResponse = z.infer<typeof WorkspaceArchiveInspectResponseSchema>;
export type WorkspaceCreateRequest = z.infer<typeof WorkspaceCreateRequestSchema>;
export type WorkspaceCreateResponse = z.infer<typeof WorkspaceCreateResponseSchema>;
export type ProjectRenameResponsePayload = z.infer<typeof ProjectRenameResponsePayloadSchema>;
export type ProjectRemoveResponsePayload = z.infer<typeof ProjectRemoveResponsePayloadSchema>;
export type WaitForFinishResponseMessage = z.infer<typeof WaitForFinishResponseMessageSchema>;
export type AgentPermissionRequestMessage = z.infer<typeof AgentPermissionRequestMessageSchema>;
export type AgentPermissionResolvedMessage = z.infer<typeof AgentPermissionResolvedMessageSchema>;
export type AgentDeletedMessage = z.infer<typeof AgentDeletedMessageSchema>;
export type ListProviderModelsResponseMessage = z.infer<
  typeof ListProviderModelsResponseMessageSchema
>;
export type ListProviderModesResponseMessage = z.infer<
  typeof ListProviderModesResponseMessageSchema
>;
export type DaemonGetStatusResponse = z.infer<typeof DaemonGetStatusResponseSchema>;
export type DaemonConfigReloadResponse = z.infer<typeof DaemonConfigReloadResponseSchema>;
export type DaemonAuthPasswordSetRequest = z.infer<typeof DaemonAuthPasswordSetRequestSchema>;
export type DaemonAuthPasswordSetResponse = z.infer<typeof DaemonAuthPasswordSetResponseSchema>;
export type DiagnosticsResponse = z.infer<typeof DiagnosticsResponseSchema>;
export type GetProvidersSnapshotResponseMessage = z.infer<
  typeof GetProvidersSnapshotResponseMessageSchema
>;
export type ProvidersSnapshotUpdateMessage = z.infer<typeof ProvidersSnapshotUpdateMessageSchema>;
export type RefreshProvidersSnapshotResponseMessage = z.infer<
  typeof RefreshProvidersSnapshotResponseMessageSchema
>;
export type ProviderDiagnosticResponseMessage = z.infer<
  typeof ProviderDiagnosticResponseMessageSchema
>;
export type ProviderInstallation = z.infer<typeof ProviderInstallationSchema>;
export type ProviderInstanceSecretsSetRequestMessage = z.infer<
  typeof ProviderInstanceSecretsSetRequestMessageSchema
>;
export type ProviderInstanceSecretsSetResponseMessage = z.infer<
  typeof ProviderInstanceSecretsSetResponseMessageSchema
>;
export type ProviderInstallationInspection = z.infer<typeof ProviderInstallationInspectionSchema>;
export type ProviderInstallationInspectResponseMessage = z.infer<
  typeof ProviderInstallationInspectResponseMessageSchema
>;
export type ProviderInstallationUpdateCheck = z.infer<typeof ProviderInstallationUpdateCheckSchema>;
export type ProviderInstallationCheckUpdatesResponseMessage = z.infer<
  typeof ProviderInstallationCheckUpdatesResponseMessageSchema
>;
export type ProviderInstallationUpdateOutput = z.infer<
  typeof ProviderInstallationUpdateOutputSchema
>;
export type ProviderInstallationUpdateOperation = z.infer<
  typeof ProviderInstallationUpdateOperationSchema
>;
export type ProviderInstallationUpdate = z.infer<typeof ProviderInstallationUpdateSchema>;
export type ProviderInstallationUpdateProgress = Omit<
  z.infer<typeof ProviderInstallationUpdateProgressMessageSchema>["payload"],
  "subscriptionId"
>;
export type ProviderInstallationUpdateCleared = Omit<
  z.infer<typeof ProviderInstallationUpdateClearedMessageSchema>["payload"],
  "subscriptionId"
>;
export type ProviderUsageTone = z.infer<typeof ProviderUsageToneSchema>;
export type UsageProblem = z.infer<typeof UsageProblemSchema>;
export type UsageReport = z.infer<typeof UsageReportSchema>;
export type UsageUnresolved = z.infer<typeof UsageUnresolvedSchema>;
export type UsageReportEntry = z.infer<typeof UsageReportEntrySchema>;
export type UsageListReportsResponseMessage = z.infer<typeof UsageListReportsResponseMessageSchema>;
export type ProviderUsageStatus = z.infer<typeof ProviderUsageStatusSchema>;
export type ProviderUsage = z.infer<typeof ProviderUsageSchema>;
export type ProviderUsageWindow = z.infer<typeof ProviderUsageWindowSchema>;
export type ProviderUsageBalance = z.infer<typeof ProviderUsageBalanceSchema>;
export type ProviderUsageDetail = z.infer<typeof ProviderUsageDetailSchema>;
export type ScheduleCreateResponse = z.infer<typeof ScheduleCreateResponseSchema>;
export type ScheduleListResponse = z.infer<typeof ScheduleListResponseSchema>;
export type ScheduleInspectResponse = z.infer<typeof ScheduleInspectResponseSchema>;
export type SchedulePauseResponse = z.infer<typeof SchedulePauseResponseSchema>;
export type ScheduleResumeResponse = z.infer<typeof ScheduleResumeResponseSchema>;
export type ScheduleDeleteResponse = z.infer<typeof ScheduleDeleteResponseSchema>;
export type ScheduleRunOnceResponse = z.infer<typeof ScheduleRunOnceResponseSchema>;
export type ScheduleUpdateResponse = z.infer<typeof ScheduleUpdateResponseSchema>;

// Type exports for inbound message types
export type FetchAgentsRequestMessage = z.infer<typeof FetchAgentsRequestMessageSchema>;
export type FetchAgentHistoryRequestMessage = z.infer<typeof FetchAgentHistoryRequestMessageSchema>;
export type FetchRecentProviderSessionsRequestMessage = z.infer<
  typeof FetchRecentProviderSessionsRequestMessageSchema
>;
export type FetchWorkspacesRequestMessage = z.infer<typeof FetchWorkspacesRequestMessageSchema>;
export type FetchWorkspaceRequestMessage = z.infer<typeof FetchWorkspaceRequestMessageSchema>;
export type ProjectListRequestMessage = z.infer<typeof ProjectListRequestMessageSchema>;
export type FetchAgentRequestMessage = z.infer<typeof FetchAgentRequestMessageSchema>;
export type AgentForkContextRequestMessage = z.infer<typeof AgentForkContextRequestMessageSchema>;
export type SendAgentMessageRequest = z.infer<typeof SendAgentMessageRequestSchema>;
export type AgentProviderSwitchRequest = z.infer<typeof AgentProviderSwitchRequestSchema>;
export type WaitForFinishRequest = z.infer<typeof WaitForFinishRequestSchema>;
export type DictationStreamStartMessage = z.infer<typeof DictationStreamStartMessageSchema>;
export type DictationStreamChunkMessage = z.infer<typeof DictationStreamChunkMessageSchema>;
export type DictationStreamFinishMessage = z.infer<typeof DictationStreamFinishMessageSchema>;
export type DictationStreamCancelMessage = z.infer<typeof DictationStreamCancelMessageSchema>;
export type CreateAgentRequestMessage = z.infer<typeof CreateAgentRequestMessageSchema>;
export type AgentAttachment = z.infer<typeof AgentAttachmentSchema>;
export type ForkSourceMetadata = z.infer<typeof ForkSourceMetadataSchema>;
export type ForgeChangeRequestAttachment = z.infer<typeof ForgeChangeRequestAttachmentSchema>;
export type ForgeIssueAttachment = z.infer<typeof ForgeIssueAttachmentSchema>;
export type UploadedFileAttachment = z.infer<typeof UploadedFileAttachmentSchema>;
export type UploadedImage = z.infer<typeof UploadedImageSchema>;
export type FirstAgentContext = z.infer<typeof FirstAgentContextSchema>;
export type ReviewAttachment = z.infer<typeof ReviewAttachmentSchema>;
export type ListProviderModelsRequestMessage = z.infer<
  typeof ListProviderModelsRequestMessageSchema
>;
export type ListProviderModesRequestMessage = z.infer<typeof ListProviderModesRequestMessageSchema>;
export type ProviderControlsListRequestMessage = z.infer<
  typeof ProviderControlsListRequestMessageSchema
>;
export type ProviderControlsListResponseMessage = z.infer<
  typeof ProviderControlsListResponseMessageSchema
>;
export type GetProvidersSnapshotRequestMessage = z.infer<
  typeof GetProvidersSnapshotRequestMessageSchema
>;
export type RefreshProvidersSnapshotRequestMessage = z.infer<
  typeof RefreshProvidersSnapshotRequestMessageSchema
>;
export type ProviderDiagnosticRequestMessage = z.infer<
  typeof ProviderDiagnosticRequestMessageSchema
>;
export type ScheduleCreateRequest = z.infer<typeof ScheduleCreateRequestSchema>;
export type ScheduleListRequest = z.infer<typeof ScheduleListRequestSchema>;
export type ScheduleInspectRequest = z.infer<typeof ScheduleInspectRequestSchema>;
export type SchedulePauseRequest = z.infer<typeof SchedulePauseRequestSchema>;
export type ScheduleResumeRequest = z.infer<typeof ScheduleResumeRequestSchema>;
export type ScheduleDeleteRequest = z.infer<typeof ScheduleDeleteRequestSchema>;
export type ScheduleRunOnceRequest = z.infer<typeof ScheduleRunOnceRequestSchema>;
export type ScheduleUpdateRequest = z.infer<typeof ScheduleUpdateRequestSchema>;
export type ResumeAgentRequestMessage = z.infer<typeof ResumeAgentRequestMessageSchema>;
export type DeleteAgentRequestMessage = z.infer<typeof DeleteAgentRequestMessageSchema>;
export type UpdateAgentRequestMessage = z.infer<typeof UpdateAgentRequestMessageSchema>;
export type ProjectRenameRequest = z.infer<typeof ProjectRenameRequestSchema>;
export type ProjectRemoveRequest = z.infer<typeof ProjectRemoveRequestSchema>;
export type WorkspaceTitleSetRequest = z.infer<typeof WorkspaceTitleSetRequestSchema>;
export type AgentMetadataUpdateRequest = z.infer<typeof AgentMetadataUpdateRequestSchema>;
export type WorkspaceMetadataUpdateRequest = z.infer<typeof WorkspaceMetadataUpdateRequestSchema>;
export type AgentMetadataUpdateResponse = z.infer<typeof AgentMetadataUpdateResponseSchema>;
export type WorkspaceMetadataUpdateResponse = z.infer<typeof WorkspaceMetadataUpdateResponseSchema>;
export type WorkspaceBaseBranchSetRequest = z.infer<typeof WorkspaceBaseBranchSetRequestSchema>;
export type WorkspaceRecoveryInspectRequest = z.infer<typeof WorkspaceRecoveryInspectRequestSchema>;
export type WorkspaceRecoveryRestoreRequest = z.infer<typeof WorkspaceRecoveryRestoreRequestSchema>;
export type WorkspaceArchiveListRequest = z.infer<typeof WorkspaceArchiveListRequestSchema>;
export type WorkspaceArchiveInspectRequest = z.infer<typeof WorkspaceArchiveInspectRequestSchema>;
export type SetAgentModeRequestMessage = z.infer<typeof SetAgentModeRequestMessageSchema>;
export type SetAgentModelRequestMessage = z.infer<typeof SetAgentModelRequestMessageSchema>;
export type SetAgentThinkingRequestMessage = z.infer<typeof SetAgentThinkingRequestMessageSchema>;
export type AgentConfigApplyRequestMessage = z.infer<typeof AgentConfigApplyRequestMessageSchema>;
export type AgentDetachRequestMessage = z.infer<typeof AgentDetachRequestMessageSchema>;
export type AgentPermissionResponseMessage = z.infer<typeof AgentPermissionResponseMessageSchema>;
export type CheckoutStatusRequest = z.infer<typeof CheckoutStatusRequestSchema>;
export type CheckoutStatusResponse = z.infer<typeof CheckoutStatusResponseSchema>;
export type CheckoutCommitFile = z.infer<typeof CheckoutCommitFileSchema>;
export type CheckoutCommit = z.infer<typeof CheckoutCommitSchema>;
export type CheckoutCommitsListRequest = z.infer<typeof CheckoutCommitsListRequestSchema>;
export type CheckoutCommitsListResponse = z.infer<typeof CheckoutCommitsListResponseSchema>;
export type CheckoutCommitFileDiffRequest = z.infer<typeof CheckoutCommitFileDiffRequestSchema>;
export type CheckoutCommitFileDiffResponse = z.infer<typeof CheckoutCommitFileDiffResponseSchema>;
export type ParsedDiffFile = z.infer<typeof ParsedDiffFileSchema>;
export type BranchSuggestionsRequest = z.infer<typeof BranchSuggestionsRequestSchema>;
export type BranchSuggestionsResponse = z.infer<typeof BranchSuggestionsResponseSchema>;
export type ChangeRequestCheckoutSource = z.infer<typeof ChangeRequestCheckoutSourceSchema>;
export type DirectorySuggestionsRequest = z.infer<typeof DirectorySuggestionsRequestSchema>;
export type DirectorySuggestionsResponse = z.infer<typeof DirectorySuggestionsResponseSchema>;
export type WorkspaceSetupRunRequest = z.infer<typeof WorkspaceSetupRunRequestSchema>;
export type OpenProjectRequest = z.infer<typeof OpenProjectRequestSchema>;
export type ProjectAddRequest = z.infer<typeof ProjectAddRequestSchema>;
export type ProjectCreateDirectoryRequest = z.infer<typeof ProjectCreateDirectoryRequestSchema>;
export type ProjectCreateDirectoryErrorCode = z.infer<typeof ProjectCreateDirectoryErrorCodeSchema>;
export type WorkspaceGithubSearchRepositoriesRequest = z.infer<
  typeof WorkspaceGithubSearchRepositoriesRequestSchema
>;
export type ProjectGithubCloneRequest = z.infer<typeof ProjectGithubCloneRequestSchema>;
export type ProjectGithubCloneProtocol = z.infer<typeof ProjectGithubCloneProtocolSchema>;
export type ArchiveWorkspaceRequest = z.infer<typeof ArchiveWorkspaceRequestSchema>;
export type FileExplorerRequest = z.infer<typeof FileExplorerRequestSchema>;
export type FileExplorerResponse = z.infer<typeof FileExplorerResponseSchema>;
export type FileUploadRequest = z.infer<typeof FileUploadRequestSchema>;
export type FileUploadResponse = z.infer<typeof FileUploadResponseSchema>;
export type RestartServerRequestMessage = z.infer<typeof RestartServerRequestMessageSchema>;
export type ShutdownServerRequestMessage = z.infer<typeof ShutdownServerRequestMessageSchema>;
export type ClearAgentAttentionMessage = z.infer<typeof ClearAgentAttentionMessageSchema>;
export type ClearAgentAttentionResponseMessage = z.infer<
  typeof ClearAgentAttentionResponseMessageSchema
>;
export type ListCommandsRequest = z.infer<typeof ListCommandsRequestSchema>;
export type ListCommandsResponse = z.infer<typeof ListCommandsResponseSchema>;

// Terminal message types
export type ListTerminalsRequest = z.infer<typeof ListTerminalsRequestSchema>;
export type ListTerminalsResponse = z.infer<typeof ListTerminalsResponseSchema>;
export type SubscribeTerminalsRequest = z.infer<typeof SubscribeTerminalsRequestSchema>;
export type TerminalsChanged = z.infer<typeof TerminalsChangedSchema>;
export type CreateTerminalRequest = z.infer<typeof CreateTerminalRequestSchema>;
export type CreateTerminalResponse = z.infer<typeof CreateTerminalResponseSchema>;
export type RenameTerminalRequest = z.infer<typeof RenameTerminalRequestSchema>;
export type RenameTerminalResponse = z.infer<typeof RenameTerminalResponseSchema>;
export type SubscribeTerminalRequest = z.infer<typeof SubscribeTerminalRequestSchema>;
export type SubscribeTerminalResponse = z.infer<typeof SubscribeTerminalResponseSchema>;
export type TerminalInput = z.infer<typeof TerminalInputSchema>;
export type TerminalCell = z.infer<typeof TerminalCellSchema>;
export type TerminalCursorStyle = z.infer<typeof TerminalCursorStyleSchema>;
export type TerminalCursor = z.infer<typeof TerminalCursorSchema>;
export type TerminalState = z.infer<typeof TerminalStateSchema>;
export type ProviderSubagentsListRequest = z.infer<typeof ProviderSubagentListRequestMessageSchema>;
export type KillTerminalRequest = z.infer<typeof KillTerminalRequestSchema>;
export type KillTerminalResponse = z.infer<typeof KillTerminalResponseSchema>;
export type CaptureTerminalRequest = z.infer<typeof CaptureTerminalRequestSchema>;
export type CaptureTerminalResponse = z.infer<typeof CaptureTerminalResponseSchema>;
export type TerminalStreamExit = z.infer<typeof TerminalStreamExitSchema>;

// ============================================================================
// WebSocket Level Messages (wraps session messages)
// ============================================================================

// WebSocket-only messages (not session messages)
export const WSPingMessageSchema = z.object({
  type: z.literal("ping"),
});

export const WSPongMessageSchema = z.object({
  type: z.literal("pong"),
});

export const WSHelloMessageSchema = z.object({
  type: z.literal("hello"),
  sessionPermissions: z.array(DaemonPermissionSchema).optional(),
  routed: z.boolean().optional(),
  hostLink: z.boolean().optional(),
  producer: z
    .object({ serverId: z.string().min(1).max(256), sourceId: z.string().min(1).max(1024) })
    .optional(),
  clientId: z.string().min(1),
  clientType: WSClientTypeSchema,
  protocolVersion: z.number().int(),
  auth: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("password"), password: z.string() }),
      z.object({
        kind: z.literal("plugin"),
        pluginId: z.string().min(1).max(128).optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
      }),
    ])
    .optional(),
  device: z
    .object({
      alg: z.literal("ed25519"),
      publicKeyB64: z.string(),
      label: z.string().max(128).optional(),
    })
    .optional(),
  invite: z.string().min(1).max(256).optional(),
  appVersion: z.string().optional(),
  // COMPAT(connectedClients): added in v0.19.0; older clients omit clientInfo and older daemons ignore it.
  clientInfo: HelloClientInfoSchema.optional(),
  capabilities: z
    .object({
      [CLIENT_CAPS.helloRejection]: z.boolean().optional(),
      [CLIENT_CAPS.evolvableHelloRejection]: z.boolean().optional(),
      [CLIENT_CAPS.deviceAuth]: z.boolean().optional(),
      [CLIENT_CAPS.keepsHostPassword]: z.boolean().optional(),
      [CLIENT_CAPS.explicitEventSubscriptions]: z.boolean().optional(),
      [CLIENT_CAPS.reasoningMergeEnum]: z.boolean().optional(),
      [CLIENT_CAPS.selectiveAgentTimeline]: z.boolean().optional(),
      [CLIENT_CAPS.customModeIcons]: z.boolean().optional(),
      [CLIENT_CAPS.terminalReflowableSnapshot]: z.boolean().optional(),
      [CLIENT_CAPS.providerSubagents]: z.boolean().optional(),
      [CLIENT_CAPS.projectUpdates]: z.boolean().optional(),
      [CLIENT_CAPS.compactProviderSnapshots]: z.boolean().optional(),
      [CLIENT_CAPS.providerSnapshotReferences]: z.boolean().optional(),
      [CLIENT_CAPS.timelineReplacementInvalidation]: z.boolean().optional(),
      [CLIENT_CAPS.timelineRewindOperations]: z.boolean().optional(),
      [CLIENT_CAPS.boundedTimelinePages]: z.boolean().optional(),
      [CLIENT_CAPS.timelineNotifications]: z.boolean().optional(),
      [CLIENT_CAPS.pluginTimelineItems]: z.boolean().optional(),
      [CLIENT_CAPS.timelineProviderSwitches]: z.boolean().optional(),
      [CLIENT_CAPS.backgroundAgents]: z.boolean().optional(),
      [CLIENT_CAPS.projectlessWorkspaces]: z.boolean().optional(),
      [CLIENT_CAPS.workspaceArchiveWarnings]: z.boolean().optional(),
      // COMPAT(frameCodecs): added in v0.20.0, keep optional while older clients omit frame codecs.
      [CLIENT_CAPS.frameCodecs]: z.array(z.string().min(1)).optional(),
    })
    .passthrough()
    .optional(),
});

// Wrapped session message
export const WSSessionInboundSchema = z.object({
  type: z.literal("session"),
  message: SessionInboundMessageSchema,
});

export const WSSessionOutboundSchema = z.object({
  type: z.literal("session"),
  message: SessionOutboundMessageSchema,
});

export const KNOWN_HELLO_REJECTED_REASONS = [
  "password_required",
  "incorrect_password",
  "incompatible_protocol",
  "auth_required",
  "invalid_credential",
  "credential_revoked",
  "invalid_invite",
  "invite_expired",
  "invite_used",
  "account_revoked",
] as const;
export type KnownHelloRejectedReason = (typeof KNOWN_HELLO_REJECTED_REASONS)[number];

export const WSHelloChallengeMessageSchema = z.object({
  type: z.literal("hello.challenge"),
  nonce: z.string(),
  daemonPublicKeyB64: z.string(),
  serverId: z.string().optional(),
});
export type WSHelloChallengeMessage = z.infer<typeof WSHelloChallengeMessageSchema>;

export const WSHelloProofMessageSchema = z.object({
  type: z.literal("hello.proof"),
  alg: z.literal("ed25519"),
  signatureB64: z.string(),
});
export type WSHelloProofMessage = z.infer<typeof WSHelloProofMessageSchema>;

export const WSHelloRejectedMessageSchema = z.object({
  type: z.literal("hello.rejected"),
  reason: z.string().min(1),
  accepts: z.array(z.string().min(1)).optional(),
  message: z.string().optional(),
  // Open to future action types; read it with `parseHelloRejectedAction`.
  action: z.unknown().optional(),
});
export type WSHelloRejectedMessage = z.infer<typeof WSHelloRejectedMessageSchema>;
export type { HelloRejectedAction };

// Complete WebSocket message schemas
export const WSInboundMessageSchema = z.discriminatedUnion("type", [
  WSPingMessageSchema,
  WSHelloMessageSchema,
  WSHelloProofMessageSchema,
  WSSessionInboundSchema,
]);

export const WSOutboundMessageSchema = z.discriminatedUnion("type", [
  WSPongMessageSchema,
  WSSessionOutboundSchema,
  WSHelloChallengeMessageSchema,
  WSHelloRejectedMessageSchema,
]);

export type WSInboundMessage = z.infer<typeof WSInboundMessageSchema>;
export type WSOutboundMessage = z.infer<typeof WSOutboundMessageSchema>;
export type WSHelloMessage = z.infer<typeof WSHelloMessageSchema>;

// ============================================================================
// Helper functions for message conversion
// ============================================================================

/**
 * Extract session message from WebSocket message
 * Returns null if message should be handled at WS level only
 */
export function extractSessionMessage(wsMsg: WSInboundMessage): SessionInboundMessage | null {
  if (wsMsg.type === "session") {
    return wsMsg.message;
  }
  // Ping and recording_state are WS-level only
  return null;
}

/**
 * Wrap session message in WebSocket envelope
 */
export function wrapSessionMessage(sessionMsg: SessionOutboundMessage): WSOutboundMessage {
  return {
    type: "session",
    message: sessionMsg,
  };
}

export function parseServerInfoStatusPayload(payload: unknown): ServerInfoStatusPayload | null {
  const parsed = safeParseSkippingUnknownVariants(ServerInfoStatusPayloadSchema, payload);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
}
