import { readFile } from "node:fs/promises";
import { PluginRegistriesSchema } from "@ren/protocol/plugin-registry";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import {
  DEFAULT_DAEMON_LISTEN,
  getDaemonConfigPath,
  parseConfigText,
} from "./daemon-config-layout.js";

import {
  ProviderOverridesSchema,
} from "./agent/provider-launch-config.js";
import type { AgentProviderRuntimeSettingsMap } from "./agent/provider-launch-config.js";
import {
  ensurePrivateFile,
  ensurePrivateFileAsync,
  writePrivateFileAtomic,
  writePrivateFileAtomicSync,
} from "./private-files.js";
import { AgentProfileSchema, AgentSkillSelectionSchema } from "@ren/protocol/agent-profile";
import { DirectoryPluginSourceSchema, PluginIdSchema } from "@ren/protocol/plugin-config";
import { RenConfigPatchSchema } from "@ren/protocol/ren/config";

// config.json rejects unknown keys so a typo fails at load. The shapes it shares with the
// protocol are wire schemas there, which ignore unknown keys, so tighten them here.
const ConfigPluginSourceSchema = z.discriminatedUnion("source", [
  DirectoryPluginSourceSchema.strict(),
]);
const ConfigAgentSkillSelectionSchema = z.discriminatedUnion("mode", [
  AgentSkillSelectionSchema.options[0].strict(),
  AgentSkillSelectionSchema.options[1].strict(),
]);

export const LogLevelSchema = z.enum(["trace", "debug", "info", "warn", "error", "fatal"]);
export const LogFormatSchema = z.enum(["pretty", "json"]);

const LogConfigSchema = z
  .object({
    // Legacy global log settings (kept for backwards compatibility).
    level: LogLevelSchema.optional(),
    format: LogFormatSchema.optional(),

    console: z
      .object({
        level: LogLevelSchema.optional(),
        format: LogFormatSchema.optional(),
      })
      .strict()
      .optional(),

    file: z
      .object({
        level: LogLevelSchema.optional(),
        path: z.string().min(1).optional(),
        rotate: z
          .object({
            maxSize: z.string().min(1).optional(),
            maxFiles: z.number().int().positive().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const LocalSpeechProviderSchema = z
  .object({
    modelsDir: z.string().min(1).optional(),
  })
  .strict();

const ProvidersSchema = z
  .object({
    local: LocalSpeechProviderSchema.optional(),
  })
  .strict();

const WorktreesConfigSchema = z
  .object({
    root: z.string().min(1).optional(),
  })
  .strict();

const BcryptHashSchema = z.string().regex(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/, {
  message: "Expected a bcrypt hash",
});

const DaemonAuthSchema = z
  .object({
    password: BcryptHashSchema.optional(),
  })
  .strict();

export const SpeechSttConfigSchema = z
  .object({
    provider: z.literal("local").optional(),
    model: z.string().min(1).optional(),
  })
  .strict();

const FeatureDictationSchema = z
  .object({
    enabled: z.boolean().optional(),
    stt: SpeechSttConfigSchema.optional(),
  })
  .strict();

const StructuredGenerationProviderConfigSchema = z
  .object({
    provider: z.string().min(1),
    model: z.string().min(1).optional(),
    thinkingOptionId: z.string().min(1).optional(),
  })
  .strict();

const AgentMetadataGenerationSchema = z
  .object({
    providers: z.array(StructuredGenerationProviderConfigSchema).optional(),
    instructions: z.string().optional(),
  })
  .strict();

export const PersistedConfigSchema = z
  .object({
    $schema: z.string().optional(),

    // v1 schema marker
    version: z.literal(1).optional(),

    // v1 config layout
    daemon: z
      .object({
        listen: z.string().optional(),
        hostnames: z.union([z.literal(true), z.array(z.string())]).optional(),
        trustedProxies: z
          .union([z.literal(true), z.array(z.string())])
          .optional()
          .describe(
            'Express trusted proxy setting for X-Forwarded-* headers. Defaults to ["loopback"]. Use true only when the final trusted proxy overwrites client-supplied forwarded headers.',
          ),
        mcp: z
          .object({
            enabled: z.boolean().optional(),
          })
          .strict()
          .optional(),
        tools: z
          .object({
            enabled: z.boolean().optional(),
            groups: z
              .object({
                orchestration: z.boolean().optional(),
                schedules: z.boolean().optional(),
              })
              .strict()
              .optional(),
          })
          .strict()
          .optional(),
        usage: z.object({ enabled: z.boolean().optional() }).optional(),
        git: z
          .object({
            maxProcessesPerSecond: z.number().int().positive().optional(),
            maxProcessConcurrency: z.number().int().positive().optional(),
          })
          .strict()
          .optional(),
        appendSystemPrompt: z.string().optional(),
        agentProfiles: z.array(AgentProfileSchema).optional(),
        cors: z
          .object({
            allowedOrigins: z.array(z.string()).optional(),
          })
          .strict()
          .optional(),
        auth: DaemonAuthSchema.optional(),
      })
      .strict()
      .optional(),

    providers: ProvidersSchema.optional(),
    pluginRegistries: PluginRegistriesSchema.optional(),
    pluginsEnabled: z.boolean().optional(),
    plugins: z.record(PluginIdSchema, ConfigPluginSourceSchema).optional(),
    worktrees: WorktreesConfigSchema.optional(),
    agents: z
      .object({
        providers: ProviderOverridesSchema.optional(),
        idleRuntimeCleanup: z.boolean().optional(),
        catalogRefreshTimeoutMs: z.number().int().positive().max(2_147_483_647).optional(),
        metadataGeneration: AgentMetadataGenerationSchema.optional(),
        skills: z
          .object({ selection: ConfigAgentSkillSelectionSchema.optional() })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    features: z
      .object({
        dictation: FeatureDictationSchema.optional(),
      })
      .strict()
      .optional(),

    ren: RenConfigPatchSchema.optional(),

    log: LogConfigSchema.optional(),
  })
  .strict();

type PersistedConfigSchemaOutput = z.infer<typeof PersistedConfigSchema>;

export type PersistedConfig = Omit<PersistedConfigSchemaOutput, "agents"> & {
  agents?: Omit<NonNullable<PersistedConfigSchemaOutput["agents"]>, "providers"> & {
    providers?: AgentProviderRuntimeSettingsMap;
  };
};

const DEFAULT_PERSISTED_CONFIG = PersistedConfigSchema.parse({
  version: 1,
  daemon: {
    listen: DEFAULT_DAEMON_LISTEN,
    cors: {
      allowedOrigins: [],
    },
  },
}) as PersistedConfig;

interface LoggerLike {
  child(bindings: Record<string, unknown>): LoggerLike;
  info(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
}

function getConfigPath(renHome: string): string {
  return getDaemonConfigPath(renHome);
}

function getLogger(logger: LoggerLike | undefined): LoggerLike | undefined {
  return logger?.child({ module: "config" });
}

export function loadPersistedConfig(renHome: string, logger?: LoggerLike): PersistedConfig {
  const log = getLogger(logger);
  const configPath = getConfigPath(renHome);

  if (!existsSync(configPath)) {
    try {
      writePrivateFileAtomicSync(
        configPath,
        JSON.stringify(DEFAULT_PERSISTED_CONFIG, null, 2) + "\n",
      );
      log?.info(`Initialized config file at ${configPath}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`[Config] Failed to initialize ${configPath}: ${message}`, { cause: err });
    }
  }

  let raw: string;
  try {
    ensurePrivateFile(configPath);
    raw = readFileSync(configPath, "utf-8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[Config] Failed to read ${configPath}: ${message}`, {
      cause: err,
    });
  }

  const config = parsePersistedConfigFile(configPath, raw);
  log?.info(`Loaded from ${configPath}`);
  return config;
}

/** Runtime config IO. Startup and offline CLI consumers retain their synchronous entry points. */
export async function loadPersistedConfigAsync(
  renHome: string,
  logger?: LoggerLike,
): Promise<PersistedConfig> {
  const log = getLogger(logger);
  const configPath = getConfigPath(renHome);
  let raw: string;
  await ensurePrivateFileAsync(configPath);
  try {
    raw = await readFile(configPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(
        `[Config] Failed to read ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    try {
      raw = JSON.stringify(DEFAULT_PERSISTED_CONFIG, null, 2) + "\n";
      await writePrivateFileAtomic(configPath, raw);
      log?.info(`Initialized config file at ${configPath}`);
    } catch (initializationError) {
      throw new Error(
        `[Config] Failed to initialize ${configPath}: ${initializationError instanceof Error ? initializationError.message : String(initializationError)}`,
        { cause: initializationError },
      );
    }
  }
  const config = parsePersistedConfigFile(configPath, raw);
  log?.info(`Loaded from ${configPath}`);
  return config;
}

/** Observe the file without initializing a home, identity, or default configuration. */
export function readPersistedConfig(
  renHome: string,
  options: { defaultsIfMissing?: boolean } = {},
): PersistedConfig {
  const configPath = getConfigPath(renHome);
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return options.defaultsIfMissing ? structuredClone(DEFAULT_PERSISTED_CONFIG) : {};
    throw error;
  }
  return parsePersistedConfigFile(configPath, raw);
}

export function parsePersistedConfigFile(configPath: string, raw: string): PersistedConfig {
  let parsed: unknown;
  try {
    parsed = parseConfigText(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[Config] Invalid JSON in ${configPath}: ${message}`, {
      cause: err,
    });
  }

  const result = PersistedConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`[Config] Invalid config in ${configPath}:\n${issues}`);
  }
  return result.data as PersistedConfig;
}

function configPathParts(field: string): string[] {
  const parts = field.split(".");
  let schema: z.ZodType = PersistedConfigSchema;
  for (const part of parts) {
    if (!part || ["__proto__", "prototype", "constructor"].includes(part)) {
      throw new Error(`Invalid configuration path: ${field}`);
    }
    while (
      schema instanceof z.ZodOptional ||
      schema instanceof z.ZodDefault ||
      schema instanceof z.ZodPipe
    )
      schema = (schema instanceof z.ZodPipe ? schema.in : schema.unwrap()) as z.ZodType;
    if (schema instanceof z.ZodUnion) {
      const variant = schema.options.find(
        (option) => option instanceof z.ZodObject && Object.hasOwn(option.shape, part),
      );
      if (variant instanceof z.ZodObject) schema = variant;
    }
    if (!(schema instanceof z.ZodObject) || !Object.hasOwn(schema.shape, part)) {
      throw new Error(
        `Unknown configuration path: ${field}. Replace its containing object with JSON for dynamic keys.`,
      );
    }
    schema = schema.shape[part];
  }
  return parts;
}

export function getPersistedConfigValue(config: PersistedConfig, field: string): unknown {
  return configPathParts(field).reduce<unknown>(
    (value, part) =>
      value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined,
    config,
  );
}

export function editPersistedConfig(
  renHome: string,
  field: string,
  edit: { value: unknown } | { unset: true },
): PersistedConfig {
  const parts = configPathParts(field);
  if (field === "daemon.auth" || field.startsWith("daemon.auth.")) {
    throw new Error("Use daemon set-password to change the daemon password.");
  }
  const config = readPersistedConfig(renHome, { defaultsIfMissing: true });
  let object = config as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    object[part] ??= {};
    object = object[part] as Record<string, unknown>;
  }
  const key = parts.at(-1)!;
  if (field === "daemon") {
    const previousAuth = config.daemon?.auth;
    const nextAuth =
      "value" in edit && edit.value && typeof edit.value === "object"
        ? (edit.value as Record<string, unknown>).auth
        : undefined;
    if (JSON.stringify(previousAuth) !== JSON.stringify(nextAuth))
      throw new Error("Use daemon set-password to change the daemon password.");
  }
  if ("unset" in edit) delete object[key];
  else object[key] = edit.value;
  savePersistedConfig(renHome, config);
  return config;
}

export function savePersistedConfig(
  renHome: string,
  config: PersistedConfig,
  logger?: LoggerLike,
): void {
  const log = getLogger(logger);
  const configPath = getConfigPath(renHome);

  const data = serializePersistedConfig(config);

  try {
    writePrivateFileAtomicSync(configPath, data);
    log?.info(`Saved to ${configPath}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[Config] Failed to write ${configPath}: ${message}`, {
      cause: err,
    });
  }
}

function serializePersistedConfig(config: PersistedConfig): string {
  const result = PersistedConfigSchema.safeParse(config);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`[Config] Invalid config to save:\n${issues}`);
  }

  return JSON.stringify(result.data, null, 2) + "\n";
}

export async function savePersistedConfigAsync(
  renHome: string,
  config: PersistedConfig,
  logger?: LoggerLike,
): Promise<void> {
  const configPath = getConfigPath(renHome);
  const data = serializePersistedConfig(config);
  try {
    await writePrivateFileAtomic(configPath, data);
    getLogger(logger)?.info(`Saved to ${configPath}`);
  } catch (error) {
    throw new Error(
      `[Config] Failed to write ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
