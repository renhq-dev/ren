import { upgradeStoredCapabilities } from "../ren/agent-manager/stored-capabilities.js";
import { z } from "zod";
import type { Logger } from "pino";
import type { JsonValue } from "@ren/protocol/agent-types";

import { DatabaseClosedError, type DaemonDatabase } from "../database/index.js";
import { moveToBackup } from "../file-backup.js";
import {
  AgentMetricSchema,
  AgentOptionControlSchema,
  AgentStatusSchema,
  AgentUsageSchema,
} from "../messages.js";
import { toStoredAgentRecord } from "./agent-projections.js";
import { importLegacyAgentRecords } from "./agent-storage-legacy.js";
import {
  AgentStorageTable,
  MAX_AGENT_QUERY_LIMIT,
  agentStorageSchema,
  buildAgentColumns,
  encodeAgentRecord,
  isMidTurn,
  providerSessionsSignature,
  resolveAgentRowOrderDirections,
  type AgentColumns,
  type ImportHoldings,
  type KnownAgentRow,
  providerSessionHandles,
  type AgentHead,
  type AgentQueryFilter,
  type AgentRowBatch,
  type AgentRowQuery,
} from "./agent-storage-table.js";
import type { ManagedAgent } from "./agent-manager.js";
import {
  AGENT_MODE_PERMISSION_TIERS,
  type AgentCapabilityFlags,
  type AgentMetric,
  type AgentMode,
  type AgentOptionControl,
  type AgentSessionConfig,
  type AgentSlashCommand,
  type AgentUsage,
} from "./agent-sdk-types.js";
import { AGENT_MODE_OBJECT_SCHEMA } from "./provider-catalog-cache.js";

const SERIALIZABLE_CONFIG_SCHEMA = z
  .object({
    modeId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    providerOptions: z.record(z.string(), z.unknown()).nullable().optional(),
    toolPolicy: z
      .object({
        preapproved: z.array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("mcp"), server: z.string(), tool: z.string() }).strict(),
            z.object({ kind: z.literal("tool"), name: z.string() }).strict(),
          ]),
        ),
        unmatched: z.enum(["ask", "deny"]).optional(),
        denyMessage: z.string().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    systemPrompt: z.string().nullable().optional(),
    mcpServers: z.record(z.string(), z.any()).nullable().optional(),
  })
  .nullable()
  .optional();

const PERSISTENCE_HANDLE_OBJECT_SCHEMA = z.object({
  provider: z.string(),
  sessionId: z.string(),
  nativeHandle: z.any().optional(),
  metadata: z.record(z.string(), z.any()).optional(),
});

const STORED_CAPABILITY_FLAGS_SCHEMA: z.ZodType<AgentCapabilityFlags> = z
  .object({
    supportsStreaming: z.boolean(),
    supportsSessionPersistence: z.boolean(),
    supportsSessionListing: z.boolean().optional(),
    supportsDynamicModes: z.boolean(),
    supportsMcpServers: z.boolean(),
    supportsHttpMcpServers: z.boolean().optional(),
    supportsNativeRenTools: z.boolean().optional(),
    supportsAppendSystemPrompt: z.boolean().optional(),
    supportsReasoningStream: z.boolean(),
    supportsToolInvocations: z.boolean(),
    supportsRewindConversation: z.boolean().optional(),
    supportsRewindFiles: z.boolean().optional(),
    supportsRewindBoth: z.boolean().optional(),
  })
  .catchall(z.boolean().optional());

const STORED_AGENT_MODE_SCHEMA: z.ZodType<AgentMode> = AGENT_MODE_OBJECT_SCHEMA;

const STORED_AGENT_SLASH_COMMAND_SCHEMA: z.ZodType<AgentSlashCommand> = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string(),
  kind: z.enum(["command", "skill"]).optional().catch("command"),
});

const PERSISTENCE_HANDLE_SCHEMA = PERSISTENCE_HANDLE_OBJECT_SCHEMA.nullable().optional();

const RAW_STORED_AGENT_SCHEMA = z.object({
  id: z.string(),
  provider: z.string(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string().optional(),
  lastUserMessageAt: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  labels: z.record(z.string(), z.string()).default({}),
  metadata: z.record(z.string(), z.custom<JsonValue>()).default({}),
  lastStatus: AgentStatusSchema.default("closed"),
  lastModeId: z.string().nullable().optional(),
  config: SERIALIZABLE_CONFIG_SCHEMA,
  launchEnv: z.record(z.string(), z.string()).optional(),
  runtimeInfo: z
    .object({
      provider: z.string(),
      sessionId: z.string().nullable(),
      model: z.string().nullable().optional(),
      thinkingOptionId: z.string().nullable().optional(),
      modeId: z.string().nullable().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  controls: z.array(AgentOptionControlSchema).optional(),
  lastCapabilities: STORED_CAPABILITY_FLAGS_SCHEMA.optional().catch(undefined),
  lastAvailableModes: z.array(STORED_AGENT_MODE_SCHEMA).optional().catch(undefined),
  lastCommands: z.array(STORED_AGENT_SLASH_COMMAND_SCHEMA).nullable().optional().catch(undefined),
  persistence: PERSISTENCE_HANDLE_SCHEMA,
  previousSessions: z.array(PERSISTENCE_HANDLE_OBJECT_SCHEMA).optional(),
  lastUsage: AgentUsageSchema.optional(),
  sessionMetrics: z.array(AgentMetricSchema).optional(),
  lastError: z.string().nullable().optional(),
  lastSettledTurnId: z.string().nullable().optional(),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  internal: z.boolean().optional(),
  background: z.boolean().optional(),
  archivedAt: z.string().nullable().optional(),
  /** Queued message IDs cleared by an archive whose durable store removal is not yet confirmed. */
  archivedQueueIds: z.array(z.string().min(1)).optional(),
});

export type SerializableAgentConfig = Pick<
  AgentSessionConfig,
  | "modeId"
  | "model"
  | "thinkingOptionId"
  | "providerOptions"
  | "toolPolicy"
  | "systemPrompt"
  | "mcpServers"
>;

type RawStoredAgentRecord = z.infer<typeof RAW_STORED_AGENT_SCHEMA>;
export type StoredAgentRecord = RawStoredAgentRecord;

export {
  MAX_AGENT_QUERY_LIMIT,
  agentStorageSchema,
  isMidTurn,
  providerSessionHandles,
  resolveAgentRowOrderDirections,
};
export type {
  AgentHead,
  AgentQueryFilter,
  AgentQueryPosition,
  AgentQueryRow,
  AgentRowBatch,
  AgentRowOrder,
  AgentRowQuery,
  AgentSortKey,
  AgentSortSpec,
} from "./agent-storage-table.js";

const AGENT_STATUS_SET = new Set<string>(AgentStatusSchema.options);
const PERMISSION_TIER_SET = new Set<string>(AGENT_MODE_PERMISSION_TIERS);
const METRIC_TONE_SET = new Set<string>(["default", "ok", "warning", "danger"]);
const ATTENTION_REASON_SET = new Set<string>(["finished", "error", "permission"]);
const NOT_PLAIN = Symbol("not_plain");

const REQUIRED_CAPABILITY_KEYS = [
  "supportsStreaming",
  "supportsSessionPersistence",
  "supportsDynamicModes",
  "supportsMcpServers",
  "supportsReasoningStream",
  "supportsToolInvocations",
] as const;

const DECLARED_CAPABILITY_KEYS = [
  "supportsStreaming",
  "supportsSessionPersistence",
  "supportsSessionListing",
  "supportsDynamicModes",
  "supportsMcpServers",
  "supportsHttpMcpServers",
  "supportsNativeRenTools",
  "supportsAppendSystemPrompt",
  "supportsReasoningStream",
  "supportsToolInvocations",
  "supportsRewindConversation",
  "supportsRewindFiles",
  "supportsRewindBoth",
] as const;

const DECLARED_CAPABILITY_KEY_SET = new Set<string>(DECLARED_CAPABILITY_KEYS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return typeof (value as { toJSON?: unknown }).toJSON !== "function";
}

function clonePlainJson(value: unknown): JsonValue | typeof NOT_PLAIN {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return NOT_PLAIN;
    return value === 0 ? 0 : value;
  }
  if (Array.isArray(value)) {
    const out: JsonValue[] = [];
    for (let i = 0; i < value.length; i++) {
      const item = clonePlainJson(value[i]);
      if (item === NOT_PLAIN) return NOT_PLAIN;
      out.push(item);
    }
    return out;
  }
  if (!isPlainRecord(value)) return NOT_PLAIN;
  const out: Record<string, JsonValue> = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key === "__proto__") return NOT_PLAIN;
    const raw = value[key];
    if (raw === undefined) continue;
    const cloned = clonePlainJson(raw);
    if (cloned === NOT_PLAIN) return NOT_PLAIN;
    out[key] = cloned;
  }
  return out;
}

function clonePlainJsonObject(value: unknown): Record<string, JsonValue> | null {
  if (!isPlainRecord(value)) return null;
  const cloned = clonePlainJson(value);
  return cloned === NOT_PLAIN ? null : (cloned as Record<string, JsonValue>);
}

function cloneStringRecord(value: unknown): Record<string, string> | null {
  if (!isPlainRecord(value)) return null;
  const out: Record<string, string> = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key === "__proto__") return null;
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") return null;
    out[key] = raw;
  }
  return out;
}

type StoredConfig = NonNullable<StoredAgentRecord["config"]>;
type StoredToolPolicy = NonNullable<StoredConfig["toolPolicy"]>;

function cloneToolPolicy(value: unknown): StoredToolPolicy | null {
  if (!isPlainRecord(value)) return null;
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (value[key] === undefined) continue;
    if (key !== "preapproved" && key !== "unmatched" && key !== "denyMessage") return null;
  }
  if (!Array.isArray(value.preapproved)) return null;
  const preapproved: StoredToolPolicy["preapproved"] = [];
  for (let i = 0; i < value.preapproved.length; i++) {
    const entry: unknown = value.preapproved[i];
    if (!isPlainRecord(entry)) return null;
    const entryKeys = Object.keys(entry);
    if (entry.kind === "mcp") {
      for (let j = 0; j < entryKeys.length; j++) {
        const k = entryKeys[j]!;
        if (entry[k] === undefined) continue;
        if (k !== "kind" && k !== "server" && k !== "tool") return null;
      }
      if (typeof entry.server !== "string" || typeof entry.tool !== "string") return null;
      preapproved.push({ kind: "mcp", server: entry.server, tool: entry.tool });
    } else if (entry.kind === "tool") {
      for (let j = 0; j < entryKeys.length; j++) {
        const k = entryKeys[j]!;
        if (entry[k] === undefined) continue;
        if (k !== "kind" && k !== "name") return null;
      }
      if (typeof entry.name !== "string") return null;
      preapproved.push({ kind: "tool", name: entry.name });
    } else {
      return null;
    }
  }
  const out: StoredToolPolicy = { preapproved };
  if (value.unmatched !== undefined) {
    if (value.unmatched !== "ask" && value.unmatched !== "deny") return null;
    out.unmatched = value.unmatched;
  }
  if (value.denyMessage !== undefined) {
    if (typeof value.denyMessage !== "string") return null;
    out.denyMessage = value.denyMessage;
  }
  return out;
}

function cloneConfig(value: unknown): StoredConfig | null | typeof NOT_PLAIN {
  if (value === null) return null;
  if (!isPlainRecord(value)) return NOT_PLAIN;
  const out: StoredConfig = {};
  if (value.modeId !== undefined) {
    if (value.modeId !== null && typeof value.modeId !== "string") return NOT_PLAIN;
    out.modeId = value.modeId;
  }
  if (value.model !== undefined) {
    if (value.model !== null && typeof value.model !== "string") return NOT_PLAIN;
    out.model = value.model;
  }
  if (value.thinkingOptionId !== undefined) {
    if (value.thinkingOptionId !== null && typeof value.thinkingOptionId !== "string") {
      return NOT_PLAIN;
    }
    out.thinkingOptionId = value.thinkingOptionId;
  }
  if (value.providerOptions !== undefined) {
    if (value.providerOptions === null) {
      out.providerOptions = null;
    } else {
      const cloned = clonePlainJsonObject(value.providerOptions);
      if (!cloned) return NOT_PLAIN;
      out.providerOptions = cloned;
    }
  }
  if (value.toolPolicy !== undefined) {
    if (value.toolPolicy === null) {
      out.toolPolicy = null;
    } else {
      const cloned = cloneToolPolicy(value.toolPolicy);
      if (!cloned) return NOT_PLAIN;
      out.toolPolicy = cloned;
    }
  }
  if (value.systemPrompt !== undefined) {
    if (value.systemPrompt !== null && typeof value.systemPrompt !== "string") return NOT_PLAIN;
    out.systemPrompt = value.systemPrompt;
  }
  if (value.mcpServers !== undefined) {
    if (value.mcpServers === null) {
      out.mcpServers = null;
    } else {
      const cloned = clonePlainJsonObject(value.mcpServers);
      if (!cloned) return NOT_PLAIN;
      out.mcpServers = cloned;
    }
  }
  return out;
}

function cloneRuntimeInfo(value: unknown): StoredAgentRecord["runtimeInfo"] | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.provider !== "string") return null;
  if (value.sessionId !== null && typeof value.sessionId !== "string") return null;
  const out: NonNullable<StoredAgentRecord["runtimeInfo"]> = {
    provider: value.provider,
    sessionId: value.sessionId,
  };
  if (value.model !== undefined) {
    if (value.model !== null && typeof value.model !== "string") return null;
    out.model = value.model;
  }
  if (value.thinkingOptionId !== undefined) {
    if (value.thinkingOptionId !== null && typeof value.thinkingOptionId !== "string") return null;
    out.thinkingOptionId = value.thinkingOptionId;
  }
  if (value.modeId !== undefined) {
    if (value.modeId !== null && typeof value.modeId !== "string") return null;
    out.modeId = value.modeId;
  }
  if (value.extra !== undefined) {
    const extra = clonePlainJsonObject(value.extra);
    if (!extra) return null;
    out.extra = extra;
  }
  return out;
}

function cloneControls(value: unknown): AgentOptionControl[] | null {
  if (!Array.isArray(value)) return null;
  const out: AgentOptionControl[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainRecord(item)) return null;
    if (typeof item.key !== "string" || typeof item.label !== "string") return null;
    if (item.description !== undefined && typeof item.description !== "string") return null;
    if (item.tooltip !== undefined && typeof item.tooltip !== "string") return null;
    if (item.icon !== undefined && typeof item.icon !== "string") return null;
    if (item.type === "toggle") {
      if (item.defaultValue !== undefined && typeof item.defaultValue !== "boolean") return null;
      const control: Extract<AgentOptionControl, { type: "toggle" }> = {
        type: "toggle",
        key: item.key,
        label: item.label,
      };
      if (item.description !== undefined) control.description = item.description;
      if (item.tooltip !== undefined) control.tooltip = item.tooltip;
      if (item.icon !== undefined) control.icon = item.icon;
      if (item.defaultValue !== undefined) control.defaultValue = item.defaultValue;
      out.push(control);
    } else if (item.type === "select") {
      if (
        item.desktopTrigger !== undefined &&
        item.desktopTrigger !== "icon" &&
        item.desktopTrigger !== "label"
      ) {
        return null;
      }
      if (item.defaultValue !== undefined && typeof item.defaultValue !== "string") return null;
      if (!Array.isArray(item.choices)) return null;
      const choices: Array<{ value: string; label: string; description?: string }> = [];
      for (let j = 0; j < item.choices.length; j++) {
        const choice = item.choices[j];
        if (!isPlainRecord(choice)) return null;
        if (typeof choice.value !== "string" || typeof choice.label !== "string") return null;
        if (choice.description !== undefined && typeof choice.description !== "string") return null;
        const clonedChoice: { value: string; label: string; description?: string } =
          choice.description !== undefined
            ? { value: choice.value, label: choice.label, description: choice.description }
            : { value: choice.value, label: choice.label };
        choices.push(clonedChoice);
      }
      const control: Extract<AgentOptionControl, { type: "select" }> = {
        type: "select",
        key: item.key,
        label: item.label,
        choices,
      };
      if (item.description !== undefined) control.description = item.description;
      if (item.tooltip !== undefined) control.tooltip = item.tooltip;
      if (item.icon !== undefined) control.icon = item.icon;
      if (item.desktopTrigger !== undefined) control.desktopTrigger = item.desktopTrigger;
      if (item.defaultValue !== undefined) control.defaultValue = item.defaultValue;
      out.push(control);
    } else {
      return null;
    }
  }
  return out;
}

function cloneCapabilities(value: unknown): AgentCapabilityFlags | null {
  if (!isPlainRecord(value)) return null;
  for (let i = 0; i < REQUIRED_CAPABILITY_KEYS.length; i++) {
    if (typeof value[REQUIRED_CAPABILITY_KEYS[i]!] !== "boolean") return null;
  }
  const out = {} as Record<string, boolean>;
  for (let i = 0; i < DECLARED_CAPABILITY_KEYS.length; i++) {
    const key = DECLARED_CAPABILITY_KEYS[i]!;
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "boolean") return null;
    out[key] = raw;
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (DECLARED_CAPABILITY_KEY_SET.has(key)) continue;
    if (key === "__proto__") return null;
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "boolean") return null;
    out[key] = raw;
  }
  return out as AgentCapabilityFlags;
}

function cloneAvailableModes(value: unknown): AgentMode[] | null {
  if (!Array.isArray(value)) return null;
  const out: AgentMode[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainRecord(item)) return null;
    if (typeof item.id !== "string" || typeof item.label !== "string") return null;
    if (item.description !== undefined && typeof item.description !== "string") return null;
    if (item.icon !== undefined && typeof item.icon !== "string") return null;
    if (item.colorTier !== undefined && typeof item.colorTier !== "string") return null;
    if (
      item.permissionTier !== undefined &&
      (typeof item.permissionTier !== "string" || !PERMISSION_TIER_SET.has(item.permissionTier))
    ) {
      return null;
    }
    if (item.isUnattended !== undefined && typeof item.isUnattended !== "boolean") return null;
    const mode: AgentMode = { id: item.id, label: item.label };
    if (item.description !== undefined) mode.description = item.description;
    if (item.icon !== undefined) mode.icon = item.icon;
    if (item.colorTier !== undefined) mode.colorTier = item.colorTier;
    if (item.permissionTier !== undefined) {
      mode.permissionTier = item.permissionTier as AgentMode["permissionTier"];
    }
    if (item.isUnattended !== undefined) mode.isUnattended = item.isUnattended;
    out.push(mode);
  }
  return out;
}

function cloneCommands(value: unknown): AgentSlashCommand[] | null | typeof NOT_PLAIN {
  if (value === null) return null;
  if (!Array.isArray(value)) return NOT_PLAIN;
  const out: AgentSlashCommand[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainRecord(item)) return NOT_PLAIN;
    if (
      typeof item.name !== "string" ||
      typeof item.description !== "string" ||
      typeof item.argumentHint !== "string"
    ) {
      return NOT_PLAIN;
    }
    if (item.kind !== undefined && item.kind !== "command" && item.kind !== "skill") {
      return NOT_PLAIN;
    }
    const cmd: AgentSlashCommand =
      item.kind !== undefined
        ? {
            name: item.name,
            description: item.description,
            argumentHint: item.argumentHint,
            kind: item.kind,
          }
        : {
            name: item.name,
            description: item.description,
            argumentHint: item.argumentHint,
          };
    out.push(cmd);
  }
  return out;
}

function clonePersistenceHandle(value: unknown): StoredPersistenceHandle | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.provider !== "string" || typeof value.sessionId !== "string") return null;
  const out: StoredPersistenceHandle = { provider: value.provider, sessionId: value.sessionId };
  if (value.nativeHandle !== undefined) {
    const nativeHandle = clonePlainJson(value.nativeHandle);
    if (nativeHandle === NOT_PLAIN) return null;
    out.nativeHandle = nativeHandle;
  }
  if (value.metadata !== undefined) {
    const metadata = clonePlainJsonObject(value.metadata);
    if (!metadata) return null;
    out.metadata = metadata;
  }
  return out;
}

function cloneUsage(value: unknown): AgentUsage | null {
  if (!isPlainRecord(value)) return null;
  const out: AgentUsage = {};
  if (value.inputTokens !== undefined) {
    if (typeof value.inputTokens !== "number" || !Number.isFinite(value.inputTokens)) return null;
    out.inputTokens = value.inputTokens === 0 ? 0 : value.inputTokens;
  }
  if (value.cachedInputTokens !== undefined) {
    if (typeof value.cachedInputTokens !== "number" || !Number.isFinite(value.cachedInputTokens)) {
      return null;
    }
    out.cachedInputTokens = value.cachedInputTokens === 0 ? 0 : value.cachedInputTokens;
  }
  if (value.outputTokens !== undefined) {
    if (typeof value.outputTokens !== "number" || !Number.isFinite(value.outputTokens)) return null;
    out.outputTokens = value.outputTokens === 0 ? 0 : value.outputTokens;
  }
  if (value.totalCostUsd !== undefined) {
    if (typeof value.totalCostUsd !== "number" || !Number.isFinite(value.totalCostUsd)) return null;
    out.totalCostUsd = value.totalCostUsd === 0 ? 0 : value.totalCostUsd;
  }
  if (value.contextWindowMaxTokens !== undefined) {
    if (
      typeof value.contextWindowMaxTokens !== "number" ||
      !Number.isFinite(value.contextWindowMaxTokens)
    ) {
      return null;
    }
    out.contextWindowMaxTokens =
      value.contextWindowMaxTokens === 0 ? 0 : value.contextWindowMaxTokens;
  }
  if (value.contextWindowUsedTokens !== undefined) {
    if (
      typeof value.contextWindowUsedTokens !== "number" ||
      !Number.isFinite(value.contextWindowUsedTokens)
    ) {
      return null;
    }
    out.contextWindowUsedTokens =
      value.contextWindowUsedTokens === 0 ? 0 : value.contextWindowUsedTokens;
  }
  return out;
}

function cloneSessionMetrics(value: unknown): AgentMetric[] | null {
  if (!Array.isArray(value)) return null;
  const out: AgentMetric[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainRecord(item)) return null;
    if (typeof item.label !== "string" || typeof item.value !== "string") return null;
    if (item.tone !== undefined && (typeof item.tone !== "string" || !METRIC_TONE_SET.has(item.tone))) {
      return null;
    }
    const metric: AgentMetric = { label: item.label, value: item.value };
    if (item.tone !== undefined) metric.tone = item.tone as AgentMetric["tone"];
    out.push(metric);
  }
  return out;
}

function tryNormalizeStoredAgentRecord(value: unknown): StoredAgentRecord | null {
  if (!isPlainRecord(value) || "capabilities" in value) return null;
  if (
    typeof value.id !== "string" ||
    typeof value.provider !== "string" ||
    typeof value.cwd !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string"
  ) {
    return null;
  }
  if (value.workspaceId !== undefined && typeof value.workspaceId !== "string") return null;
  if (value.lastActivityAt !== undefined && typeof value.lastActivityAt !== "string") return null;
  if (
    value.lastUserMessageAt !== undefined &&
    value.lastUserMessageAt !== null &&
    typeof value.lastUserMessageAt !== "string"
  ) {
    return null;
  }
  if (value.title !== undefined && value.title !== null && typeof value.title !== "string") {
    return null;
  }
  const labels = value.labels === undefined ? {} : cloneStringRecord(value.labels);
  if (!labels) return null;
  const metadata = value.metadata === undefined ? {} : clonePlainJsonObject(value.metadata);
  if (!metadata) return null;
  let lastStatus: StoredAgentRecord["lastStatus"] = "closed";
  if (value.lastStatus !== undefined) {
    if (typeof value.lastStatus !== "string" || !AGENT_STATUS_SET.has(value.lastStatus)) return null;
    lastStatus = value.lastStatus as StoredAgentRecord["lastStatus"];
  }
  if (
    value.lastModeId !== undefined &&
    value.lastModeId !== null &&
    typeof value.lastModeId !== "string"
  ) {
    return null;
  }
  const out: StoredAgentRecord = {
    id: value.id,
    provider: value.provider,
    cwd: value.cwd,
    ...(value.workspaceId !== undefined ? { workspaceId: value.workspaceId } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(value.lastActivityAt !== undefined ? { lastActivityAt: value.lastActivityAt } : {}),
    ...(value.lastUserMessageAt !== undefined
      ? { lastUserMessageAt: value.lastUserMessageAt }
      : {}),
    ...(value.title !== undefined ? { title: value.title } : {}),
    labels,
    metadata,
    lastStatus,
    ...(value.lastModeId !== undefined ? { lastModeId: value.lastModeId } : {}),
  };
  if (value.config !== undefined) {
    const config = cloneConfig(value.config);
    if (config === NOT_PLAIN) return null;
    out.config = config;
  }
  if (value.launchEnv !== undefined) {
    const launchEnv = cloneStringRecord(value.launchEnv);
    if (!launchEnv) return null;
    out.launchEnv = launchEnv;
  }
  if (value.runtimeInfo !== undefined) {
    const runtimeInfo = cloneRuntimeInfo(value.runtimeInfo);
    if (!runtimeInfo) return null;
    out.runtimeInfo = runtimeInfo;
  }
  if (value.controls !== undefined) {
    const controls = cloneControls(value.controls);
    if (!controls) return null;
    out.controls = controls;
  }
  if (value.lastCapabilities !== undefined) {
    const caps = cloneCapabilities(value.lastCapabilities);
    if (!caps) return null;
    out.lastCapabilities = caps;
  }
  if (value.lastAvailableModes !== undefined) {
    const modes = cloneAvailableModes(value.lastAvailableModes);
    if (!modes) return null;
    out.lastAvailableModes = modes;
  }
  if (value.lastCommands !== undefined) {
    const commands = cloneCommands(value.lastCommands);
    if (commands === NOT_PLAIN) return null;
    out.lastCommands = commands;
  }
  if (value.persistence !== undefined) {
    if (value.persistence === null) {
      out.persistence = null;
    } else {
      const persistence = clonePersistenceHandle(value.persistence);
      if (!persistence) return null;
      out.persistence = persistence;
    }
  }
  if (value.previousSessions !== undefined) {
    if (!Array.isArray(value.previousSessions)) return null;
    const previousSessions: StoredPersistenceHandle[] = [];
    for (let i = 0; i < value.previousSessions.length; i++) {
      const handle = clonePersistenceHandle(value.previousSessions[i]);
      if (!handle) return null;
      previousSessions.push(handle);
    }
    out.previousSessions = previousSessions;
  }
  if (value.lastUsage !== undefined) {
    const lastUsage = cloneUsage(value.lastUsage);
    if (!lastUsage) return null;
    out.lastUsage = lastUsage;
  }
  if (value.sessionMetrics !== undefined) {
    const sessionMetrics = cloneSessionMetrics(value.sessionMetrics);
    if (!sessionMetrics) return null;
    out.sessionMetrics = sessionMetrics;
  }
  if (value.lastError !== undefined) {
    if (value.lastError !== null && typeof value.lastError !== "string") return null;
    out.lastError = value.lastError;
  }
  if (value.lastSettledTurnId !== undefined) {
    if (value.lastSettledTurnId !== null && typeof value.lastSettledTurnId !== "string") {
      return null;
    }
    out.lastSettledTurnId = value.lastSettledTurnId;
  }
  if (value.requiresAttention !== undefined) {
    if (typeof value.requiresAttention !== "boolean") return null;
    out.requiresAttention = value.requiresAttention;
  }
  if (value.attentionReason !== undefined) {
    if (
      value.attentionReason !== null &&
      (typeof value.attentionReason !== "string" || !ATTENTION_REASON_SET.has(value.attentionReason))
    ) {
      return null;
    }
    out.attentionReason = value.attentionReason as StoredAgentRecord["attentionReason"];
  }
  if (value.attentionTimestamp !== undefined) {
    if (value.attentionTimestamp !== null && typeof value.attentionTimestamp !== "string") {
      return null;
    }
    out.attentionTimestamp = value.attentionTimestamp;
  }
  if (value.internal !== undefined) {
    if (typeof value.internal !== "boolean") return null;
    out.internal = value.internal;
  }
  if (value.background !== undefined) {
    if (typeof value.background !== "boolean") return null;
    out.background = value.background;
  }
  if (value.archivedAt !== undefined) {
    if (value.archivedAt !== null && typeof value.archivedAt !== "string") return null;
    out.archivedAt = value.archivedAt;
  }
  if (value.archivedQueueIds !== undefined) {
    if (!Array.isArray(value.archivedQueueIds)) return null;
    const archivedQueueIds: string[] = [];
    for (let i = 0; i < value.archivedQueueIds.length; i++) {
      const id = value.archivedQueueIds[i];
      if (typeof id !== "string" || id.length === 0) return null;
      archivedQueueIds.push(id);
    }
    out.archivedQueueIds = archivedQueueIds;
  }
  return out;
}

function equalPlainJson(candidate: unknown, stored: JsonValue): boolean {
  if (candidate === stored) {
    return typeof candidate !== "number" || Number.isFinite(candidate);
  }
  if (candidate === null || stored === null) return false;
  if (typeof candidate !== typeof stored) return false;
  if (typeof candidate !== "object" || typeof stored !== "object") return false;
  if (Array.isArray(candidate)) {
    if (!Array.isArray(stored) || candidate.length !== stored.length) return false;
    for (let i = 0; i < candidate.length; i++) {
      if (!equalPlainJson(candidate[i], stored[i]!)) return false;
    }
    return true;
  }
  if (Array.isArray(stored) || !isPlainRecord(candidate)) return false;
  return equalPlainJsonObject(candidate, stored as Record<string, JsonValue>);
}

function equalPlainJsonObject(candidate: unknown, stored: Record<string, JsonValue>): boolean {
  if (candidate === stored) return true;
  if (!isPlainRecord(candidate)) return false;
  const candidateKeys = Object.keys(candidate);
  const storedKeys = Object.keys(stored);
  let storedIdx = 0;
  for (let i = 0; i < candidateKeys.length; i++) {
    const key = candidateKeys[i]!;
    if (key === "__proto__") return false;
    const raw = candidate[key];
    if (raw === undefined) continue;
    if (storedIdx >= storedKeys.length || storedKeys[storedIdx] !== key) return false;
    if (!equalPlainJson(raw, stored[key]!)) return false;
    storedIdx++;
  }
  return storedIdx === storedKeys.length;
}

function equalStringRecord(candidate: unknown, stored: Record<string, string>): boolean {
  if (candidate === stored) return true;
  if (!isPlainRecord(candidate)) return false;
  const candidateKeys = Object.keys(candidate);
  const storedKeys = Object.keys(stored);
  let storedIdx = 0;
  for (let i = 0; i < candidateKeys.length; i++) {
    const key = candidateKeys[i]!;
    if (key === "__proto__") return false;
    const raw = candidate[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") return false;
    if (storedIdx >= storedKeys.length || storedKeys[storedIdx] !== key) return false;
    if (raw !== stored[key]) return false;
    storedIdx++;
  }
  return storedIdx === storedKeys.length;
}

function equalToolPolicy(candidate: unknown, stored: StoredToolPolicy | null | undefined): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined || candidate === null || stored === null) {
    return false;
  }
  if (!isPlainRecord(candidate)) return false;
  const keys = Object.keys(candidate);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (candidate[key] === undefined) continue;
    if (key !== "preapproved" && key !== "unmatched" && key !== "denyMessage") return false;
  }
  if (candidate.unmatched !== stored.unmatched || candidate.denyMessage !== stored.denyMessage) {
    return false;
  }
  if (!Array.isArray(candidate.preapproved) || candidate.preapproved.length !== stored.preapproved.length) {
    return false;
  }
  for (let i = 0; i < candidate.preapproved.length; i++) {
    const cEntry: unknown = candidate.preapproved[i];
    const sEntry = stored.preapproved[i]!;
    if (!isPlainRecord(cEntry) || cEntry.kind !== sEntry.kind) return false;
    const entryKeys = Object.keys(cEntry);
    if (sEntry.kind === "mcp") {
      for (let j = 0; j < entryKeys.length; j++) {
        const k = entryKeys[j]!;
        if (cEntry[k] === undefined) continue;
        if (k !== "kind" && k !== "server" && k !== "tool") return false;
      }
      if (cEntry.server !== sEntry.server || cEntry.tool !== sEntry.tool) return false;
    } else {
      for (let j = 0; j < entryKeys.length; j++) {
        const k = entryKeys[j]!;
        if (cEntry[k] === undefined) continue;
        if (k !== "kind" && k !== "name") return false;
      }
      if (cEntry.name !== sEntry.name) return false;
    }
  }
  return true;
}

function equalConfig(candidate: unknown, stored: StoredAgentRecord["config"]): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined || candidate === null || stored === null) {
    return false;
  }
  if (!isPlainRecord(candidate)) return false;
  if (
    candidate.modeId !== stored.modeId ||
    candidate.model !== stored.model ||
    candidate.thinkingOptionId !== stored.thinkingOptionId ||
    candidate.systemPrompt !== stored.systemPrompt
  ) {
    return false;
  }
  if (!equalToolPolicy(candidate.toolPolicy, stored.toolPolicy)) return false;
  if (candidate.providerOptions !== stored.providerOptions) {
    if (
      candidate.providerOptions === undefined ||
      stored.providerOptions === undefined ||
      candidate.providerOptions === null ||
      stored.providerOptions === null ||
      !equalPlainJsonObject(
        candidate.providerOptions,
        stored.providerOptions as Record<string, JsonValue>,
      )
    ) {
      return false;
    }
  }
  if (candidate.mcpServers !== stored.mcpServers) {
    if (
      candidate.mcpServers === undefined ||
      stored.mcpServers === undefined ||
      candidate.mcpServers === null ||
      stored.mcpServers === null ||
      !equalPlainJsonObject(candidate.mcpServers, stored.mcpServers as Record<string, JsonValue>)
    ) {
      return false;
    }
  }
  return true;
}

function equalRuntimeInfo(candidate: unknown, stored: StoredAgentRecord["runtimeInfo"]): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!isPlainRecord(candidate)) return false;
  if (
    candidate.provider !== stored.provider ||
    candidate.sessionId !== stored.sessionId ||
    candidate.model !== stored.model ||
    candidate.thinkingOptionId !== stored.thinkingOptionId ||
    candidate.modeId !== stored.modeId
  ) {
    return false;
  }
  if (candidate.extra !== stored.extra) {
    if (
      candidate.extra === undefined ||
      stored.extra === undefined ||
      !equalPlainJsonObject(candidate.extra, stored.extra as Record<string, JsonValue>)
    ) {
      return false;
    }
  }
  return true;
}

function equalControls(candidate: unknown, stored: StoredAgentRecord["controls"]): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!Array.isArray(candidate) || candidate.length !== stored.length) return false;
  for (let i = 0; i < candidate.length; i++) {
    const c: unknown = candidate[i];
    const s = stored[i]!;
    if (c === s) continue;
    if (!isPlainRecord(c) || c.type !== s.type || c.key !== s.key || c.label !== s.label) {
      return false;
    }
    if (
      c.description !== s.description ||
      c.tooltip !== s.tooltip ||
      c.icon !== s.icon ||
      c.defaultValue !== s.defaultValue
    ) {
      return false;
    }
    if (s.type === "select") {
      if (c.desktopTrigger !== s.desktopTrigger) return false;
      if (!Array.isArray(c.choices) || c.choices.length !== s.choices.length) return false;
      for (let j = 0; j < s.choices.length; j++) {
        const cc: unknown = c.choices[j];
        const sc = s.choices[j]!;
        if (cc === sc) continue;
        if (
          !isPlainRecord(cc) ||
          cc.value !== sc.value ||
          cc.label !== sc.label ||
          cc.description !== sc.description
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function equalCapabilities(
  candidate: unknown,
  stored: StoredAgentRecord["lastCapabilities"],
): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!isPlainRecord(candidate)) return false;
  const storedRecord = stored as Record<string, boolean | undefined>;
  let storedCount = 0;
  for (let i = 0; i < DECLARED_CAPABILITY_KEYS.length; i++) {
    const key = DECLARED_CAPABILITY_KEYS[i]!;
    if (candidate[key] !== storedRecord[key]) return false;
    if (storedRecord[key] !== undefined) storedCount++;
  }
  const storedKeys = Object.keys(storedRecord);
  let extraStoredIdx = 0;
  const extraStoredKeys: string[] = [];
  for (let i = 0; i < storedKeys.length; i++) {
    const key = storedKeys[i]!;
    if (!DECLARED_CAPABILITY_KEY_SET.has(key)) extraStoredKeys.push(key);
  }
  const candidateKeys = Object.keys(candidate);
  let matchedDeclared = 0;
  for (let i = 0; i < candidateKeys.length; i++) {
    const key = candidateKeys[i]!;
    if (key === "__proto__") return false;
    const raw = candidate[key];
    if (raw === undefined) continue;
    if (DECLARED_CAPABILITY_KEY_SET.has(key)) {
      matchedDeclared++;
      continue;
    }
    if (extraStoredIdx >= extraStoredKeys.length || extraStoredKeys[extraStoredIdx] !== key) {
      return false;
    }
    if (raw !== storedRecord[key]) return false;
    extraStoredIdx++;
  }
  return matchedDeclared === storedCount && extraStoredIdx === extraStoredKeys.length;
}

function equalAvailableModes(
  candidate: unknown,
  stored: StoredAgentRecord["lastAvailableModes"],
): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!Array.isArray(candidate) || candidate.length !== stored.length) return false;
  for (let i = 0; i < candidate.length; i++) {
    const c: unknown = candidate[i];
    const s = stored[i]!;
    if (c === s) continue;
    if (
      !isPlainRecord(c) ||
      c.id !== s.id ||
      c.label !== s.label ||
      c.description !== s.description ||
      c.icon !== s.icon ||
      c.colorTier !== s.colorTier ||
      c.permissionTier !== s.permissionTier ||
      c.isUnattended !== s.isUnattended
    ) {
      return false;
    }
  }
  return true;
}

function equalCommands(candidate: unknown, stored: StoredAgentRecord["lastCommands"]): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined || candidate === null || stored === null) {
    return false;
  }
  if (!Array.isArray(candidate) || candidate.length !== stored.length) return false;
  for (let i = 0; i < candidate.length; i++) {
    const c: unknown = candidate[i];
    const s = stored[i]!;
    if (c === s) continue;
    if (
      !isPlainRecord(c) ||
      c.name !== s.name ||
      c.description !== s.description ||
      c.argumentHint !== s.argumentHint ||
      c.kind !== s.kind
    ) {
      return false;
    }
  }
  return true;
}

function equalPersistenceHandle(
  candidate: unknown,
  stored: StoredPersistenceHandle | null | undefined,
): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined || candidate === null || stored === null) {
    return false;
  }
  if (!isPlainRecord(candidate)) return false;
  if (candidate.provider !== stored.provider || candidate.sessionId !== stored.sessionId) {
    return false;
  }
  if (candidate.nativeHandle !== stored.nativeHandle) {
    if (
      candidate.nativeHandle === undefined ||
      stored.nativeHandle === undefined ||
      !equalPlainJson(candidate.nativeHandle, stored.nativeHandle as JsonValue)
    ) {
      return false;
    }
  }
  if (candidate.metadata !== stored.metadata) {
    if (
      candidate.metadata === undefined ||
      stored.metadata === undefined ||
      !equalPlainJsonObject(candidate.metadata, stored.metadata as Record<string, JsonValue>)
    ) {
      return false;
    }
  }
  return true;
}

function equalPreviousSessions(
  candidate: unknown,
  stored: StoredAgentRecord["previousSessions"],
): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!Array.isArray(candidate) || candidate.length !== stored.length) return false;
  for (let i = 0; i < candidate.length; i++) {
    if (!equalPersistenceHandle(candidate[i], stored[i]!)) return false;
  }
  return true;
}

function equalUsage(candidate: unknown, stored: StoredAgentRecord["lastUsage"]): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!isPlainRecord(candidate)) return false;
  return (
    candidate.inputTokens === stored.inputTokens &&
    candidate.cachedInputTokens === stored.cachedInputTokens &&
    candidate.outputTokens === stored.outputTokens &&
    candidate.totalCostUsd === stored.totalCostUsd &&
    candidate.contextWindowMaxTokens === stored.contextWindowMaxTokens &&
    candidate.contextWindowUsedTokens === stored.contextWindowUsedTokens
  );
}

function equalSessionMetrics(
  candidate: unknown,
  stored: StoredAgentRecord["sessionMetrics"],
): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!Array.isArray(candidate) || candidate.length !== stored.length) return false;
  for (let i = 0; i < candidate.length; i++) {
    const c: unknown = candidate[i];
    const s = stored[i]!;
    if (c === s) continue;
    if (!isPlainRecord(c) || c.label !== s.label || c.value !== s.value || c.tone !== s.tone) {
      return false;
    }
  }
  return true;
}

function equalStringArray(candidate: unknown, stored: readonly string[] | undefined): boolean {
  if (candidate === stored) return true;
  if (candidate === undefined || stored === undefined) return false;
  if (!Array.isArray(candidate) || candidate.length !== stored.length) return false;
  for (let i = 0; i < candidate.length; i++) {
    if (candidate[i] !== stored[i]) return false;
  }
  return true;
}

function equalsStoredAgentRecord(candidate: unknown, stored: StoredAgentRecord): boolean {
  if (!isPlainRecord(candidate) || "capabilities" in candidate) return false;
  if (
    candidate.updatedAt !== stored.updatedAt ||
    candidate.lastActivityAt !== stored.lastActivityAt ||
    (candidate.lastStatus ?? "closed") !== stored.lastStatus ||
    candidate.title !== stored.title ||
    candidate.lastUserMessageAt !== stored.lastUserMessageAt ||
    candidate.requiresAttention !== stored.requiresAttention ||
    candidate.attentionReason !== stored.attentionReason ||
    candidate.attentionTimestamp !== stored.attentionTimestamp ||
    candidate.archivedAt !== stored.archivedAt ||
    candidate.lastError !== stored.lastError ||
    candidate.lastSettledTurnId !== stored.lastSettledTurnId ||
    candidate.lastModeId !== stored.lastModeId ||
    candidate.workspaceId !== stored.workspaceId ||
    candidate.internal !== stored.internal ||
    candidate.background !== stored.background ||
    candidate.id !== stored.id ||
    candidate.provider !== stored.provider ||
    candidate.cwd !== stored.cwd ||
    candidate.createdAt !== stored.createdAt
  ) {
    return false;
  }
  if (!equalUsage(candidate.lastUsage, stored.lastUsage)) return false;
  if (candidate.labels === undefined) {
    if (Object.keys(stored.labels).length !== 0) return false;
  } else if (!equalStringRecord(candidate.labels, stored.labels)) {
    return false;
  }
  if (candidate.metadata === undefined) {
    if (Object.keys(stored.metadata).length !== 0) return false;
  } else if (!equalPlainJsonObject(candidate.metadata, stored.metadata)) {
    return false;
  }
  if (!equalConfig(candidate.config, stored.config)) return false;
  if (candidate.launchEnv !== stored.launchEnv) {
    if (
      candidate.launchEnv === undefined ||
      stored.launchEnv === undefined ||
      !equalStringRecord(candidate.launchEnv, stored.launchEnv)
    ) {
      return false;
    }
  }
  if (!equalRuntimeInfo(candidate.runtimeInfo, stored.runtimeInfo)) return false;
  if (!equalControls(candidate.controls, stored.controls)) return false;
  if (!equalCapabilities(candidate.lastCapabilities, stored.lastCapabilities)) return false;
  if (!equalAvailableModes(candidate.lastAvailableModes, stored.lastAvailableModes)) return false;
  if (!equalCommands(candidate.lastCommands, stored.lastCommands)) return false;
  if (!equalPersistenceHandle(candidate.persistence, stored.persistence)) return false;
  if (!equalPreviousSessions(candidate.previousSessions, stored.previousSessions)) return false;
  if (!equalSessionMetrics(candidate.sessionMetrics, stored.sessionMetrics)) return false;
  if (!equalStringArray(candidate.archivedQueueIds, stored.archivedQueueIds)) return false;
  return true;
}

export function parseStoredAgentRecord(value: unknown): StoredAgentRecord {
  return RAW_STORED_AGENT_SCHEMA.parse(upgradeStoredCapabilities(value));
}

export function nextAgentUpdatedAt(previousMs: number): Date {
  return new Date(Math.max(Date.now(), previousMs + 1));
}

type StoredPersistenceHandle = z.infer<typeof PERSISTENCE_HANDLE_OBJECT_SCHEMA>;

/** Appends a prior persistence handle to `previousSessions`, deduplicating by provider + id. */
export function appendUniquePreviousSession(
  previousSessions: readonly StoredPersistenceHandle[] | undefined,
  handle: StoredPersistenceHandle | null | undefined,
): StoredPersistenceHandle[] | undefined {
  const existing = previousSessions ? [...previousSessions] : [];
  if (!handle) return existing.length > 0 ? existing : undefined;
  const alreadyPresent = existing.some(
    (entry) =>
      entry.provider === handle.provider &&
      entry.sessionId === handle.sessionId &&
      entry.nativeHandle === handle.nativeHandle,
  );
  if (!alreadyPresent) existing.push(handle);
  return existing;
}

function resolveSnapshotFields(
  agent: ManagedAgent,
  existing: StoredAgentRecord | null | undefined,
  overrides: {
    hasTitleOverride: boolean;
    hasInternalOverride: boolean;
    options?: { title?: string | null; internal?: boolean };
  },
) {
  const title = overrides.hasTitleOverride
    ? (overrides.options?.title ?? null)
    : (existing?.title ?? null);
  const internal = overrides.hasInternalOverride
    ? overrides.options?.internal
    : (agent.internal ?? existing?.internal);
  return { title, createdAt: existing?.createdAt, internal };
}

/** Drops persisted session truth (`lastCapabilities`, `lastAvailableModes`, `lastCommands`). */
export function clearPersistedSessionTruth(record: StoredAgentRecord): StoredAgentRecord {
  const {
    lastCapabilities: _lastCapabilities,
    lastAvailableModes: _lastAvailableModes,
    lastCommands: _lastCommands,
    ...rest
  } = record;
  return rest;
}

function preserveSameProviderSessionTruth(
  record: StoredAgentRecord,
  existing: StoredAgentRecord | null | undefined,
): void {
  if (!existing || existing.provider !== record.provider) return;
  if (record.lastCapabilities === undefined && existing.lastCapabilities !== undefined) {
    record.lastCapabilities = existing.lastCapabilities;
  }
  if (record.lastAvailableModes === undefined && existing.lastAvailableModes !== undefined) {
    record.lastAvailableModes = existing.lastAvailableModes;
  }
  if (record.lastCommands === undefined && existing.lastCommands !== undefined) {
    record.lastCommands = existing.lastCommands;
  }
}

function mergeStoredAgentSnapshot(
  agent: ManagedAgent,
  existing: StoredAgentRecord | null | undefined,
  overrides: {
    hasTitleOverride: boolean;
    hasInternalOverride: boolean;
    hasPreviousSessionsOverride: boolean;
    options?: {
      title?: string | null;
      internal?: boolean;
      previousSessions?: StoredPersistenceHandle[];
    };
  },
): StoredAgentRecord {
  const record = toStoredAgentRecord(agent, resolveSnapshotFields(agent, existing, overrides));
  preserveSameProviderSessionTruth(record, existing);
  if (existing && existing.archivedAt !== undefined) {
    record.archivedAt = existing.archivedAt;
  }
  if (record.archivedAt) {
    record.requiresAttention = false;
    record.attentionReason = null;
    record.attentionTimestamp = null;
  }
  if (existing?.archivedQueueIds?.length) {
    record.archivedQueueIds = [...existing.archivedQueueIds];
  }
  if (existing?.background) {
    record.background = true;
  }
  if (!record.lastSettledTurnId && existing?.lastSettledTurnId) {
    record.lastSettledTurnId = existing.lastSettledTurnId;
  }
  const previousSessions = overrides.hasPreviousSessionsOverride
    ? overrides.options?.previousSessions
    : existing?.previousSessions;
  if (previousSessions && previousSessions.length > 0) {
    record.previousSessions = previousSessions;
  }
  return record;
}

export interface AgentRecordChange {
  /** Null when the record is new. */
  previous: StoredAgentRecord | null;
  /** Null when the record was removed. */
  next: StoredAgentRecord | null;
}

export type AgentRecordChangeListener = (change: AgentRecordChange) => void;

type RecordMutationResult = "applied" | "skipped";

export interface AgentStorageOptions {
  /** Opened with `agentStorageSchema`. The caller closes it. */
  database: DaemonDatabase;
}

/**
 * Agent records in SQLite. Only unarchived records are held in memory; archived ones are read when
 * asked for, so memory and boot time do not grow with the history.
 */
export class AgentStorage {
  private readonly recordChangeListeners = new Set<AgentRecordChangeListener>();
  private readonly pendingWrites = new Map<string, Promise<RecordMutationResult>>();
  private readonly activeSyncWrites = new Set<string>();
  private readonly deleting = new Set<string>();
  /** Unarchived records. */
  private readonly active = new Map<string, StoredAgentRecord>();
  private readonly activeIdsByWorkspace = new Map<string, Set<string>>();
  private readonly activeStoredJson = new Map<string, string>();
  private readonly activeKnownRows = new Map<string, KnownAgentRow>();
  private readonly database: DaemonDatabase;
  private table: AgentStorageTable | null = null;
  private loadPromise: Promise<AgentStorageTable> | null = null;
  private readonly logger: Logger;

  /** `baseDir` holds the JSON records that are imported on the first start with SQLite. */
  constructor(
    private readonly baseDir: string,
    logger: Logger,
    options: AgentStorageOptions,
  ) {
    this.logger = logger.child({ module: "agent", component: "agent-storage" });
    this.database = options.database;
  }

  async initialize(): Promise<void> {
    await this.load();
  }

  /**
   * Called after a record is stored or removed, once the cache holds the change. Runs on every
   * write, including each snapshot of a streaming agent, so a listener must stay cheap. A
   * listener that throws is logged and does not fail the write.
   */
  onRecordChange(listener: AgentRecordChangeListener): () => void {
    this.recordChangeListeners.add(listener);
    return () => {
      this.recordChangeListeners.delete(listener);
    };
  }

  private emitRecordChange(change: AgentRecordChange): void {
    for (const listener of Array.from(this.recordChangeListeners)) {
      try {
        listener(change);
      } catch (error) {
        const agentId = change.next?.id ?? change.previous?.id;
        this.logger.error({ err: error, agentId }, "Agent record change listener failed");
      }
    }
  }

  /** Returns unarchived agents from memory only. */
  async listActive(): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.active.values());
  }

  /** Strictly bounded slim-row query with keyset pagination and zero `record_json` output columns. */
  async queryRows(query: AgentRowQuery): Promise<AgentRowBatch> {
    const table = await this.load();
    return table.queryRows(query);
  }

  /** Counts matching non-internal agents grouped by workspace ID without hydrating `record_json`. */
  async countByWorkspace(filter: AgentQueryFilter): Promise<Map<string, number>> {
    const table = await this.load();
    return table.countByWorkspace(filter);
  }

  /** Batch-hydrates full records for `agentIds`, serving unarchived records from memory first. */
  async getMany(agentIds: readonly string[]): Promise<Map<string, StoredAgentRecord>> {
    const table = await this.load();
    const result = new Map<string, StoredAgentRecord>();
    if (agentIds.length === 0) return result;
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const agentId of agentIds) {
      if (seen.has(agentId)) continue;
      seen.add(agentId);
      const cached = this.active.get(agentId);
      if (cached) {
        result.set(agentId, cached);
      } else {
        missing.push(agentId);
      }
    }
    if (missing.length > 0) {
      for (const [id, record] of table.getMany(missing)) {
        result.set(id, record);
      }
    }
    return result;
  }

  /** Archived records that still say a turn was under way, for startup to close. */
  async listArchivedMidTurn(): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(table.readArchivedMidTurn());
  }

  async countAll(): Promise<number> {
    const table = await this.load();
    return table.count();
  }

  async listByWorkspaces(
    workspaceIds: Iterable<string>,
    options?: { includeArchived?: boolean },
  ): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    const selected = Array.from(new Set(workspaceIds));
    if (options?.includeArchived) return this.preferCached(table.readByWorkspaces(selected));
    return selected.flatMap((workspaceId) =>
      Array.from(this.activeIdsByWorkspace.get(workspaceId) ?? [], (id) => this.active.get(id)!),
    );
  }

  /** The agents of `workspaceIds`, archived too, without reading their records. */
  async listHeadsByWorkspaces(workspaceIds: Iterable<string>): Promise<AgentHead[]> {
    const table = await this.load();
    return table.readHeadsByWorkspaces(Array.from(new Set(workspaceIds)));
  }

  async listByWorkspace(workspaceId: string): Promise<StoredAgentRecord[]> {
    return this.listByWorkspaces([workspaceId], { includeArchived: true });
  }

  async lastUserMessageAtByWorkspace(
    workspaceIds?: Iterable<string>,
    options?: { excludeAgentIds?: Iterable<string> },
  ): Promise<ReadonlyMap<string, string>> {
    const table = await this.load();
    return table.readLastUserMessageTimes({
      workspaceIds: workspaceIds && Array.from(workspaceIds),
      excludeAgentIds: Array.from(options?.excludeAgentIds ?? []),
    });
  }

  async get(agentId: string): Promise<StoredAgentRecord | null> {
    const table = await this.load();
    return this.read(table, agentId);
  }

  cachedTitle(agentId: string): string | null {
    return this.active.get(agentId)?.title ?? null;
  }

  /** A synchronous read, or undefined when the database is not loaded or has closed. */
  peekSync(agentId: string): StoredAgentRecord | null | undefined {
    if (!this.table) return undefined;
    try {
      return this.read(this.table, agentId);
    } catch (error) {
      if (error instanceof DatabaseClosedError) return undefined;
      throw error;
    }
  }

  async listByProviderSession(
    provider: string | readonly string[],
    providerHandleId: string,
    options?: { includePreviousSessions?: boolean },
  ): Promise<StoredAgentRecord[]> {
    const table = await this.load();
    return this.preferCached(
      table.readByProviderSession({
        providers: typeof provider === "string" ? [provider] : provider,
        sessionId: providerHandleId,
        includePreviousSessions: options?.includePreviousSessions === true,
      }),
    );
  }

  /**
   * The provider sessions stored agents keep out of the import picker, and which of `agentIds` it
   * offers again.
   */
  async readImportHoldings(agentIds: readonly string[]): Promise<ImportHoldings> {
    const table = await this.load();
    return table.readImportHoldings(agentIds);
  }

  /** Ids of agents that are not internal and start with `prefix`. */
  async listIdsByPrefix(prefix: string, options?: { ignoreCase?: boolean }): Promise<string[]> {
    const table = await this.load();
    return table.readIdsByPrefix(prefix, { ignoreCase: options?.ignoreCase === true });
  }

  /** Ids of agents that are not internal and titled exactly `title`. */
  async listIdsByTitle(title: string): Promise<string[]> {
    const table = await this.load();
    return table.readIdsByTitle(title);
  }

  async upsert(record: StoredAgentRecord): Promise<void> {
    if (!this.table) await this.load();
    await this.queueRecordMutation(record.id, () => record);
  }

  private queueRecordMutation(
    agentId: string,
    mutate: (existing: StoredAgentRecord | null) => StoredAgentRecord | null,
    onStored?: () => void,
  ): Promise<RecordMutationResult> {
    const pending = this.pendingWrites.get(agentId);
    if (!pending && this.table && !this.activeSyncWrites.has(agentId)) {
      if (this.deleting.has(agentId)) return Promise.resolve("skipped");
      const table = this.table;
      this.activeSyncWrites.add(agentId);
      try {
        const existing = this.read(table, agentId);
        const record = mutate(existing);
        if (record) this.writeRecord(table, record, existing, onStored);
        return Promise.resolve("applied");
      } finally {
        this.activeSyncWrites.delete(agentId);
      }
    }

    const previous = this.waitForPendingWrite(agentId);
    const next = previous.then(async (): Promise<RecordMutationResult> => {
      const table = this.table ?? (await this.load());
      if (this.deleting.has(agentId)) return "skipped";

      const existing = this.read(table, agentId);
      const record = mutate(existing);
      if (record) this.writeRecord(table, record, existing, onStored);
      return "applied";
    });

    const tracked = next.finally(() => {
      if (this.pendingWrites.get(agentId) === tracked) {
        this.pendingWrites.delete(agentId);
      }
    });

    this.pendingWrites.set(agentId, tracked);
    return tracked;
  }

  private writeRecord(
    table: AgentStorageTable,
    record: StoredAgentRecord,
    previous: StoredAgentRecord | null,
    onStored?: () => void,
  ): void {
    // Cache what a later read of the database returns. The copy also keeps a caller that goes on
    // editing its record from editing the stored one. A record no read could parse, say from a
    // provider's stray value, is kept as written rather than failing the write.
    const known = this.activeKnownRows.get(record.id);
    if (known && previous && equalsStoredAgentRecord(record, previous)) {
      onStored?.();
      return;
    }
    let next = tryNormalizeStoredAgentRecord(record);
    if (!next) {
      const copy: StoredAgentRecord = JSON.parse(encodeAgentRecord(record));
      next = RAW_STORED_AGENT_SCHEMA.safeParse(upgradeStoredCapabilities(copy)).data ?? copy;
    }
    const json = encodeAgentRecord(next);
    if (this.activeStoredJson.get(next.id) === json) {
      onStored?.();
      return;
    }
    const nextKnown = next.id === record.id ? known : this.activeKnownRows.get(next.id);
    const columns = buildAgentColumns(next, json);
    const hasNul = json.includes("\\u0000");
    const sessionsSignature = providerSessionsSignature(next);
    const changed = table.writeIfChanged(next, {
      json,
      columns,
      hasNul,
      known: nextKnown,
      sessionsSignature,
    });
    onStored?.();
    if (!changed) return;
    this.cacheRecord(next, json, columns, hasNul, sessionsSignature);
    this.emitRecordChange({ previous, next });
  }

  beginDelete(agentId: string): void {
    this.deleting.add(agentId);
  }

  /** Ends a delete that did not happen; the agent's record takes writes again. */
  abandonDelete(agentId: string): void {
    this.deleting.delete(agentId);
  }

  async remove(agentId: string): Promise<void> {
    const table = await this.load();
    this.beginDelete(agentId);
    await this.waitForPendingWrite(agentId);
    const removed = this.read(table, agentId);
    table.delete(agentId);
    this.evictRecord(agentId);
    if (removed) this.emitRecordChange({ previous: removed, next: null });
  }

  async applySnapshot(
    agent: ManagedAgent,
    options?: {
      title?: string | null;
      internal?: boolean;
      previousSessions?: StoredPersistenceHandle[];
      pendingFields?: Pick<ManagedAgent, "metadata"> | Pick<ManagedAgent, "labels">;
    },
  ): Promise<void> {
    if (!this.table) await this.load();
    const hasTitleOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "title");
    const hasInternalOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "internal");
    const hasPreviousSessionsOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "previousSessions");
    const fields = options?.pendingFields;
    let updatedAt: Date;
    const result = await this.queueRecordMutation(
      agent.id,
      (existing) => {
        let snapshot = agent;
        if (fields) {
          updatedAt = nextAgentUpdatedAt(agent.updatedAt.getTime());
          snapshot = { ...agent, ...fields, updatedAt };
        }
        return mergeStoredAgentSnapshot(snapshot, existing, {
          hasTitleOverride,
          hasInternalOverride,
          hasPreviousSessionsOverride,
          options,
        });
      },
      // Publish inside the write queue, before listeners or another snapshot can read the agent.
      fields ? () => Object.assign(agent, fields, { updatedAt }) : undefined,
    );
    if (fields && result === "skipped") {
      throw new Error(`Agent ${agent.id} is being deleted`);
    }
  }

  async setArchivedQueueIds(
    agentId: string,
    ids: readonly string[] | undefined,
    options?: { mode?: "replace" | "merge" | "remove" },
  ): Promise<void> {
    if (!this.table) await this.load();
    const mode = options?.mode ?? "replace";
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) return null;
      const prev = existing.archivedQueueIds ?? [];
      let next: string[];
      if (mode === "merge") {
        next = Array.from(new Set([...prev, ...(ids ?? [])]));
      } else if (mode === "remove") {
        const toRemove = new Set(ids ?? []);
        next = prev.filter((id) => !toRemove.has(id));
      } else {
        next = Array.from(new Set(ids ?? []));
      }
      if (prev.length === next.length && prev.every((id, index) => id === next[index])) {
        return null;
      }
      if (!next.length) {
        const { archivedQueueIds: _removed, ...rest } = existing;
        return rest;
      }
      return { ...existing, archivedQueueIds: next };
    });
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    if (!this.table) await this.load();
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found`);
      return { ...existing, title };
    });
  }

  async flush(): Promise<void> {
    await this.load().catch(() => undefined);
    const writes = Array.from(this.pendingWrites.values());
    await Promise.allSettled(writes);
  }

  private load(): Promise<AgentStorageTable> {
    if (this.table) return Promise.resolve(this.table);
    // A failed load is retried by the next caller.
    this.loadPromise ??= this.doLoad().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  private async doLoad(): Promise<AgentStorageTable> {
    const table = new AgentStorageTable(this.database, (json, agentId) =>
      this.decodeRecord(json, agentId),
    );
    const imported =
      table.readLegacyImport() ??
      (await importLegacyAgentRecords({
        directory: this.baseDir,
        table,
        parse: parseStoredAgentRecord,
        logger: this.logger,
      }));
    if (imported.legacyDir === "pending") {
      try {
        await moveToBackup(this.baseDir);
        table.markLegacyImport({ ...imported, legacyDir: "retired" });
      } catch (error) {
        // The database is authoritative from the import on; only the cleanup waits.
        this.logger.warn(
          { err: error },
          "Failed to rename the legacy agent directory; retrying on the next start",
        );
      }
    }
    for (const { record, json } of table.readActiveEntries()) {
      this.cacheLoadedRecord(record, json);
    }
    this.table = table;
    return table;
  }

  private decodeRecord(json: string, agentId: string): StoredAgentRecord | null {
    try {
      return parseStoredAgentRecord(JSON.parse(json));
    } catch (error) {
      this.logger.error({ err: error, agentId }, "Skipping invalid agent record");
      return null;
    }
  }

  private read(table: AgentStorageTable, agentId: string): StoredAgentRecord | null {
    return this.active.get(agentId) ?? table.get(agentId);
  }

  private preferCached(records: StoredAgentRecord[]): StoredAgentRecord[] {
    return records.map((record) => this.active.get(record.id) ?? record);
  }

  private cacheLoadedRecord(record: StoredAgentRecord, json: string): void {
    this.evictRecord(record.id);
    if (record.archivedAt) return;
    this.active.set(record.id, record);
    this.activeStoredJson.set(record.id, json);
    if (!record.workspaceId) return;
    const ids = this.activeIdsByWorkspace.get(record.workspaceId) ?? new Set<string>();
    ids.add(record.id);
    this.activeIdsByWorkspace.set(record.workspaceId, ids);
  }

  private cacheRecord(
    record: StoredAgentRecord,
    json: string,
    columns: AgentColumns,
    hasNul: boolean,
    sessionsSignature: string,
  ): void {
    if (record.archivedAt) {
      this.evictRecord(record.id);
      return;
    }
    const prevWorkspaceId = this.active.get(record.id)?.workspaceId;
    this.active.set(record.id, record);
    this.activeStoredJson.set(record.id, json);
    if (hasNul) {
      this.activeKnownRows.delete(record.id);
    } else {
      this.activeKnownRows.set(record.id, { columns, sessionsSignature });
    }
    if (prevWorkspaceId !== record.workspaceId) {
      if (prevWorkspaceId) {
        const prevIds = this.activeIdsByWorkspace.get(prevWorkspaceId);
        prevIds?.delete(record.id);
        if (prevIds?.size === 0) this.activeIdsByWorkspace.delete(prevWorkspaceId);
      }
      if (record.workspaceId) {
        let ids = this.activeIdsByWorkspace.get(record.workspaceId);
        if (!ids) {
          ids = new Set<string>();
          this.activeIdsByWorkspace.set(record.workspaceId, ids);
        }
        ids.add(record.id);
      }
    }
  }

  private evictRecord(agentId: string): void {
    const workspaceId = this.active.get(agentId)?.workspaceId;
    this.active.delete(agentId);
    this.activeStoredJson.delete(agentId);
    this.activeKnownRows.delete(agentId);
    if (!workspaceId) return;
    const ids = this.activeIdsByWorkspace.get(workspaceId);
    ids?.delete(agentId);
    if (ids?.size === 0) this.activeIdsByWorkspace.delete(workspaceId);
  }

  /**
   * The caught tail of the agent's write queue: resolves once every write
   * queued so far has settled, absorbing any rejection so waiting never
   * fails just because an earlier write did. Callers that must observe their
   * own write's outcome await the promise queueRecordMutation returns.
   */
  private async waitForPendingWrite(agentId: string): Promise<void> {
    await this.pendingWrites.get(agentId)?.catch(() => undefined);
  }
}
