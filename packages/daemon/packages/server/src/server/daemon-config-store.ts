import type { createDaemonListeners } from "./listeners.js";
import {
  loadPersistedConfig,
  savePersistedConfigAsync,
  loadPersistedConfigAsync,
  type PersistedConfig,
} from "./persisted-config.js";
import { ProviderOverrideSchema, ProviderOverridesSchema } from "./agent/provider-launch-config.js";
import type { AgentProfile } from "@ren/protocol/agent-profile";
import {
  MutableDaemonConfigSchema,
  MutableDaemonConfigPatchSchema,
} from "@ren/protocol/messages";
import type { AgentSkillSelection } from "@ren/protocol/messages";
import type { RenConfigPatch } from "@ren/protocol/ren/config";
import type { SpeechSettingsPatch } from "@ren/protocol/speech/rpc-schemas";
import { mergeSpeechSettingsPatch, type SpeechSettingsOwner } from "./speech/speech-settings.js";

export type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@ren/protocol/messages";

type MutableDaemonConfig = import("@ren/protocol/messages").MutableDaemonConfig;
type MutableDaemonConfigPatch = import("@ren/protocol/messages").MutableDaemonConfigPatch;
type ProviderOverride = import("./agent/provider-launch-config.js").ProviderOverride;

interface SupportedMutableConfigPatch {
  tools?: {
    enabled?: boolean;
    groups?: {
      orchestration?: boolean;
      schedules?: boolean;
    };
  };
  usage?: { enabled: boolean };
  providers?: MutableDaemonConfig["providers"];
  removeProviders?: string[];
  metadataGeneration?: Partial<MutableDaemonConfig["metadataGeneration"]>;
  idleRuntimeCleanup?: boolean;
  appendSystemPrompt?: string;
  agentProfiles?: MutableDaemonConfig["agentProfiles"];
  skills?: MutableDaemonConfig["skills"];
  pluginsEnabled?: boolean;
  plugins?: MutableDaemonConfig["plugins"];
  features?: SpeechSettingsPatch;
  ren?: RenConfigPatch;
}

const SPEECH_PERSISTED_PATHS = ["features.dictation"];

interface LoggerLike {
  child(bindings: Record<string, unknown>): LoggerLike;
  info(...args: unknown[]): void;
}

export interface DaemonConfigChangeDetails {
  removedProviders: readonly string[];
}

export interface DaemonConfigReloadResult {
  appliedPaths: string[];
  restartRequiredPaths: string[];
  overrideControlledPaths: string[];
}

export interface DaemonConfigReloadSource {
  resolve(persisted: PersistedConfig): {
    mutable: MutableDaemonConfig;
    listen?: string;
    overrideControlledPaths: readonly string[];
  };
}

type ConfigListener = (config: MutableDaemonConfig, details: DaemonConfigChangeDetails) => void;
type ConfigApplyRollback = () => void;
type ConfigApplyListener = (
  config: MutableDaemonConfig,
  previous: MutableDaemonConfig,
  details: DaemonConfigChangeDetails,
) => ConfigApplyRollback;
type FieldChangeHandler = (value: unknown) => void;

interface AppliedFieldChange {
  handler: FieldChangeHandler;
  previousValue: unknown;
}

function getLogger(logger: LoggerLike | undefined): LoggerLike | undefined {
  return logger?.child({ module: "daemon-config-store" });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge<T extends Record<string, unknown>>(
  current: T,
  patch: Record<string, unknown>,
): T {
  const next: Record<string, unknown> = { ...current };

  for (const [key, patchValue] of Object.entries(patch)) {
    if (patchValue === undefined) {
      continue;
    }
    const currentValue = next[key];
    if (isRecord(currentValue) && isRecord(patchValue)) {
      next[key] = deepMerge(currentValue, patchValue);
      continue;
    }
    next[key] = patchValue;
  }

  return next as T;
}

function omitProvidersFromConfig<T extends { providers?: Record<string, unknown> }>(
  config: T,
  providers: readonly string[],
): T {
  if (providers.length === 0 || !config.providers) {
    return config;
  }

  let changed = false;
  const nextProviders = { ...config.providers };
  for (const provider of providers) {
    if (provider in nextProviders) {
      delete nextProviders[provider];
      changed = true;
    }
  }

  return changed ? ({ ...config, providers: nextProviders } as T) : config;
}

function omitMetadataGenerationProvidersFromConfig<
  T extends { metadataGeneration?: { providers?: Array<{ provider?: unknown }> } },
>(config: T, providers: readonly string[]): T {
  if (providers.length === 0 || !config.metadataGeneration?.providers) {
    return config;
  }

  const removedProviderIds = new Set(providers);
  const nextProviders = config.metadataGeneration.providers.filter((entry) => {
    return typeof entry.provider !== "string" || !removedProviderIds.has(entry.provider);
  });
  if (nextProviders.length === config.metadataGeneration.providers.length) {
    return config;
  }

  return {
    ...config,
    metadataGeneration: {
      ...config.metadataGeneration,
      providers: nextProviders,
    },
  } as T;
}

function normalizeMetadataGeneration<
  T extends { metadataGeneration?: { providers?: unknown[]; instructions?: string } },
>(config: T): T {
  const metadataGeneration = config.metadataGeneration;
  if (!metadataGeneration || metadataGeneration.instructions === undefined) {
    return config;
  }

  const trimmed = metadataGeneration.instructions.trim();
  const { instructions: _ignored, ...rest } = metadataGeneration;
  return {
    ...config,
    metadataGeneration: trimmed.length > 0 ? { ...rest, instructions: trimmed } : rest,
  };
}

function omitProvidersFromOverrides(
  overrides: Record<string, ProviderOverride> | undefined,
  providers: readonly string[],
): Record<string, ProviderOverride> | undefined {
  if (!overrides) {
    return undefined;
  }

  const nextOverrides = { ...overrides };
  for (const provider of providers) {
    delete nextOverrides[provider];
  }

  return Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined;
}

function normalizeProfiles<T extends { agentProfiles?: AgentProfile[] }>(config: T): T {
  if (!config.agentProfiles) return config;
  return {
    ...config,
    agentProfiles: config.agentProfiles.map(({ options, systemPrompt, ...profile }) => {
      const prompt = systemPrompt?.trim();
      return {
        ...profile,
        ...(options && Object.keys(options).length > 0 ? { options } : {}),
        ...(prompt ? { systemPrompt: prompt } : {}),
      };
    }),
  };
}

function getValueAtPath(config: MutableDaemonConfig, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((value, segment) => (isRecord(value) ? value[segment] : undefined), config);
}

function isEqualValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const RELOADABLE_PATHS = [
  "daemon.mcp.enabled",
  "daemon.tools.enabled",
  "daemon.tools.groups.orchestration",
  "daemon.tools.groups.schedules",
  "daemon.usage.enabled",
  "daemon.hostnames",
  "daemon.cors.allowedOrigins",
  "daemon.trustedProxies",
  "daemon.git.maxProcessesPerSecond",
  "daemon.git.maxProcessConcurrency",
  "daemon.appendSystemPrompt",
  "daemon.agentProfiles",
  "agents.idleRuntimeCleanup",
  "agents.providers",
  "agents.catalogRefreshTimeoutMs",
  "agents.metadataGeneration",
  "agents.skills.selection",
  "pluginsEnabled",
  "ren",
] as const;

const PERSISTED_TO_MUTABLE_PATH = new Map<string, string>([
  ["daemon.mcp.enabled", "mcp.enabled"],
  ["daemon.tools.enabled", "tools.enabled"],
  ["daemon.tools.groups.orchestration", "tools.groups.orchestration"],
  ["daemon.tools.groups.schedules", "tools.groups.schedules"],
  ["daemon.usage.enabled", "usage.enabled"],
  ["daemon.hostnames", "hostnames"],
  ["daemon.cors.allowedOrigins", "cors.allowedOrigins"],
  ["daemon.trustedProxies", "trustedProxies"],
  ["daemon.git.maxProcessesPerSecond", "git.maxProcessesPerSecond"],
  ["daemon.git.maxProcessConcurrency", "git.maxProcessConcurrency"],
  ["daemon.appendSystemPrompt", "appendSystemPrompt"],
  ["daemon.agentProfiles", "agentProfiles"],
  ["agents.idleRuntimeCleanup", "idleRuntimeCleanup"],
  ["agents.providers", "providers"],
  ["agents.catalogRefreshTimeoutMs", "catalogRefreshTimeoutMs"],
  ["agents.metadataGeneration", "metadataGeneration"],
  ["agents.skills.selection", "skills.selection"],
  ["pluginsEnabled", "pluginsEnabled"],
  ["ren", "ren"],
]);

function pathBelongsTo(path: string, owner: string): boolean {
  return path === owner || path.startsWith(`${owner}.`);
}

function diffPaths(previous: unknown, next: unknown, prefix = ""): string[] {
  if (isEqualValue(previous, next)) return [];
  if (!isRecord(previous) || !isRecord(next)) {
    if (isRecord(previous)) return leafPaths(previous, prefix);
    if (isRecord(next)) return leafPaths(next, prefix);
    return prefix ? [prefix] : [];
  }

  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  return Array.from(keys).flatMap((key) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return diffPaths(previous[key], next[key], path);
  });
}

function leafPaths(record: Record<string, unknown>, prefix: string): string[] {
  return Object.entries(record).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return isRecord(value) ? leafPaths(value, path) : [path];
  });
}

function compactOwnedPaths(paths: readonly string[], owners: readonly string[]): string[] {
  const compacted = new Set<string>();
  for (const path of paths) {
    const owner = owners.find((candidate) => pathBelongsTo(path, candidate));
    compacted.add(owner ?? path);
  }
  return Array.from(compacted).sort();
}

function pickMetadataGenerationPatch(
  metadataGeneration: MutableDaemonConfigPatch["metadataGeneration"],
): Pick<SupportedMutableConfigPatch, "metadataGeneration"> {
  const picked: NonNullable<SupportedMutableConfigPatch["metadataGeneration"]> = {
    ...(metadataGeneration?.providers !== undefined
      ? { providers: metadataGeneration.providers }
      : {}),
    ...(metadataGeneration?.instructions !== undefined
      ? { instructions: metadataGeneration.instructions }
      : {}),
  };
  return Object.keys(picked).length > 0 ? { metadataGeneration: picked } : {};
}

function mergeToolsDaemonPatch(
  next: NonNullable<PersistedConfig["daemon"]>,
  patch: Pick<SupportedMutableConfigPatch, "tools">,
): void {
  if (patch.tools !== undefined) {
    next.tools = {
      ...next.tools,
      ...(patch.tools.enabled !== undefined ? { enabled: patch.tools.enabled } : {}),
      ...(patch.tools.groups ? { groups: { ...next.tools?.groups, ...patch.tools.groups } } : {}),
    };
  }
}

function pickToolsPatch(
  tools: MutableDaemonConfigPatch["tools"],
): Pick<SupportedMutableConfigPatch, "tools"> {
  if (!tools) return {};
  const groups: NonNullable<NonNullable<SupportedMutableConfigPatch["tools"]>["groups"]> = {
    ...(tools.groups?.orchestration !== undefined
      ? { orchestration: tools.groups.orchestration }
      : {}),
    ...(tools.groups?.schedules !== undefined ? { schedules: tools.groups.schedules } : {}),
  };
  const picked: NonNullable<SupportedMutableConfigPatch["tools"]> = {
    ...(tools.enabled !== undefined ? { enabled: tools.enabled } : {}),
    ...(Object.keys(groups).length > 0 ? { groups } : {}),
  };
  return Object.keys(picked).length > 0 ? { tools: picked } : {};
}

function pickSupportedPatchFields(patch: MutableDaemonConfigPatch): SupportedMutableConfigPatch {
  return {
    ...pickToolsPatch(patch.tools),
    usage: patch.usage,
    ...(patch.providers !== undefined ? { providers: patch.providers } : {}),
    ...(patch.removeProviders !== undefined ? { removeProviders: patch.removeProviders } : {}),
    ...pickMetadataGenerationPatch(patch.metadataGeneration),
    ...(patch.idleRuntimeCleanup !== undefined
      ? { idleRuntimeCleanup: patch.idleRuntimeCleanup }
      : {}),
    ...(patch.appendSystemPrompt !== undefined
      ? { appendSystemPrompt: patch.appendSystemPrompt }
      : {}),
    ...(patch.agentProfiles !== undefined ? { agentProfiles: patch.agentProfiles } : {}),
    ...(patch.pluginsEnabled !== undefined ? { pluginsEnabled: patch.pluginsEnabled } : {}),
    ...(patch.plugins !== undefined ? { plugins: patch.plugins } : {}),
    ...(patch.features !== undefined ? { features: patch.features } : {}),
    ...(patch.ren !== undefined ? { ren: patch.ren } : {}),
  };
}

export function applyMutableProviderConfigToOverrides(
  baseOverrides: Record<string, ProviderOverride> | undefined,
  mutableProviders: MutableDaemonConfig["providers"] | undefined,
): Record<string, ProviderOverride> | undefined {
  if (!baseOverrides && (!mutableProviders || Object.keys(mutableProviders).length === 0)) {
    return undefined;
  }

  const nextOverrides: Record<string, ProviderOverride> = { ...baseOverrides };
  for (const [providerId, providerConfig] of Object.entries(mutableProviders ?? {})) {
    const previousOverride = nextOverrides[providerId];
    const parsedOverride = ProviderOverrideSchema.strip().parse(providerConfig);
    nextOverrides[providerId] = withNormalizedShownModels({
      ...previousOverride,
      ...parsedOverride,
      ...(parsedOverride.renTools
        ? {
            renTools: {
              ...previousOverride?.renTools,
              ...parsedOverride.renTools,
            },
          }
        : {}),
    });
  }

  return nextOverrides;
}

/** Shown models keep their first-picked order; an empty list means show every model. */
function withNormalizedShownModels<T extends { shownModels?: string[] }>(provider: T): T {
  if (provider.shownModels === undefined) return provider;
  const { shownModels, ...rest } = provider;
  const unique = [...new Set(shownModels)];
  return (unique.length > 0 ? { ...rest, shownModels: unique } : rest) as T;
}

function withNormalizedProvidersShownModels(
  providers: MutableDaemonConfig["providers"],
): MutableDaemonConfig["providers"] {
  return Object.fromEntries(
    Object.entries(providers).map(([providerId, provider]) => [
      providerId,
      withNormalizedShownModels(provider),
    ]),
  );
}

export interface DaemonPasswordReloadOwner {
  reloadFromPersisted(persistedHash: string | undefined): { changed: boolean };
}

export interface RenSettingsOwner {
  apply(): Promise<void>;
}

export class DaemonConfigStore {
  private mutations: Promise<unknown> = Promise.resolve();
  private current: MutableDaemonConfig;
  private readonly renHome: string;
  private readonly logger: LoggerLike | undefined;
  private readonly changeListeners = new Set<ConfigListener>();
  private readonly applyListeners = new Set<ConfigApplyListener>();
  private readonly fieldChangeHandlers = new Map<string, Set<FieldChangeHandler>>();
  private readonly reloadSource: DaemonConfigReloadSource | undefined;
  private readonly startupPersisted: PersistedConfig;
  private readonly speechOwner: SpeechSettingsOwner | undefined;
  private passwordOwner?: DaemonPasswordReloadOwner;
  private renOwner?: RenSettingsOwner;
  private listeners?: ReturnType<typeof createDaemonListeners>;
  private lastKnownPersisted: PersistedConfig;

  constructor(
    renHome: string,
    initial: MutableDaemonConfig,
    logger?: LoggerLike,
    options: {
      reloadSource?: DaemonConfigReloadSource;
      startupPersisted?: PersistedConfig;
      speech?: SpeechSettingsOwner;
    } = {},
  ) {
    this.renHome = renHome;
    this.logger = getLogger(logger);
    this.reloadSource = options.reloadSource;
    this.speechOwner = options.speech;
    this.startupPersisted = options.startupPersisted ?? loadPersistedConfig(renHome, this.logger);
    this.lastKnownPersisted = this.startupPersisted;
    this.current = MutableDaemonConfigSchema.parse({
      ...normalizeProfiles(initial),
      ...this.readSpeech(this.startupPersisted),
    });
  }

  public get(): MutableDaemonConfig {
    return this.current;
  }

  public patch(
    partial:
      | MutableDaemonConfigPatch
      | ((current: MutableDaemonConfig) => MutableDaemonConfigPatch),
  ): Promise<MutableDaemonConfig> {
    return this.enqueue(() =>
      this.applySupportedPatch(
        pickSupportedPatchFields(
          MutableDaemonConfigPatchSchema.parse(
            typeof partial === "function" ? partial(this.current) : partial,
          ),
        ),
      ),
    );
  }

  public setAgentSkillSelection(selection: AgentSkillSelection): Promise<MutableDaemonConfig> {
    return this.enqueue(() => this.applySupportedPatch({ skills: { selection } }));
  }

  private async applySupportedPatch(
    parsedPatch: SupportedMutableConfigPatch,
  ): Promise<MutableDaemonConfig> {
    const { removeProviders = [], ...submittedPatch } = parsedPatch;
    const patch = normalizeProfiles(submittedPatch);
    const { features: speechPatch, providers: providersPatch, ...configPatch } = patch;
    const removedProviders = Array.from(new Set(removeProviders));
    const merged = deepMerge(this.current, configPatch);
    if (providersPatch !== undefined) {
      merged.providers = mergePatchedProviderOverrides(this.current.providers, providersPatch);
    }
    merged.providers = withNormalizedProvidersShownModels(merged.providers);
    if (speechPatch !== undefined) Object.assign(merged, this.readPatchedSpeech(speechPatch));
    if (parsedPatch.skills?.selection !== undefined) {
      merged.skills = { selection: parsedPatch.skills.selection };
    }
    if (parsedPatch.plugins !== undefined) merged.plugins = parsedPatch.plugins;
    const next = MutableDaemonConfigSchema.parse(
      normalizeMetadataGeneration(
        omitMetadataGenerationProvidersFromConfig(
          omitProvidersFromConfig(merged, removedProviders),
          removedProviders,
        ),
      ),
    );
    assertPluginsDisableAllowed(next);

    const configChanged = !isEqualValue(this.current, next);

    // An env override hides a saved value from the speech view, so a speech patch always persists.
    if (
      !configChanged &&
      removedProviders.length === 0 &&
      speechPatch === undefined
    ) {
      return this.current;
    }

    const { previous: persistedBeforePatch, knownNext } = await this.persistConfig(
      patch,
      removedProviders,
    );
    const speechChanged = this.speechPersistedChanged(this.lastKnownPersisted, knownNext);
    const renChanged = !isEqualValue(this.current.ren, next.ren);
    if (configChanged || removedProviders.length > 0) {
      try {
        this.applyReplacement(next, { removedProviders });
      } catch (error) {
        await savePersistedConfigAsync(this.renHome, persistedBeforePatch, this.logger);
        throw error;
      }
    }
    this.lastKnownPersisted = knownNext;
    if (speechChanged) await this.speechOwner?.apply(knownNext);
    if (renChanged) await this.renOwner?.apply();

    return this.current;
  }

  private readSpeech(
    persisted: PersistedConfig,
  ): Pick<MutableDaemonConfig, "features" | "envOverrides"> {
    return this.speechOwner ? this.speechOwner.read(persisted) : {};
  }

  private readPatchedSpeech(
    speechPatch: SpeechSettingsPatch,
  ): Pick<MutableDaemonConfig, "features" | "envOverrides"> {
    if (!this.speechOwner) {
      throw new Error("Speech settings are unavailable for this daemon instance");
    }
    return this.speechOwner.read(mergeSpeechSettingsPatch(this.lastKnownPersisted, speechPatch));
  }

  private speechPersistedChanged(previous: PersistedConfig, next: PersistedConfig): boolean {
    return diffPaths(previous, next).some((path) =>
      SPEECH_PERSISTED_PATHS.some((owner) => pathBelongsTo(path, owner)),
    );
  }

  public attachListeners(listeners: ReturnType<typeof createDaemonListeners>) {
    this.listeners = listeners;
  }

  public attachPasswordOwner(owner: DaemonPasswordReloadOwner): void {
    this.passwordOwner = owner;
  }

  public attachRenOwner(owner: RenSettingsOwner): void {
    this.renOwner = owner;
  }

  public persistAuthPasswordHash(hash: string | null): Promise<void> {
    return this.enqueue(async () => {
      const persisted = await loadPersistedConfigAsync(this.renHome, this.logger);
      const nextPersisted = applyAuthPasswordHashToPersisted(persisted, hash);
      const knownNext = applyAuthPasswordHashToPersisted(this.lastKnownPersisted, hash);
      await savePersistedConfigAsync(this.renHome, nextPersisted, this.logger);
      this.lastKnownPersisted = knownNext;
    });
  }

  public reload(): Promise<DaemonConfigReloadResult> {
    return this.enqueue(() => this.reloadPersisted());
  }

  private async reloadPersisted(): Promise<DaemonConfigReloadResult> {
    if (!this.reloadSource) {
      throw new Error("Daemon config reload is unavailable for this daemon instance");
    }

    const persisted = await loadPersistedConfigAsync(this.renHome, this.logger);
    const resolved = this.reloadSource.resolve(persisted);
    // Plugin source changes require the plugin lifecycle operation or a daemon
    // restart. The global switch is independently reloadable.
    const desired = MutableDaemonConfigSchema.parse({
      ...normalizeProfiles(resolved.mutable),
      plugins: this.current.plugins,
      ...this.readSpeech(persisted),
    });
    assertPluginsDisableAllowed(desired);
    const changedSinceLastApply = diffPaths(this.lastKnownPersisted, persisted);
    const overrideControlledPaths = compactOwnedPaths(
      changedSinceLastApply.filter((path) =>
        resolved.overrideControlledPaths.some((owner) => pathBelongsTo(path, owner)),
      ),
      resolved.overrideControlledPaths,
    );
    const appliedPaths: string[] = RELOADABLE_PATHS.filter((persistedPath) => {
      if (resolved.overrideControlledPaths.some((owner) => pathBelongsTo(persistedPath, owner))) {
        return false;
      }
      const mutablePath = PERSISTED_TO_MUTABLE_PATH.get(persistedPath);
      return (
        mutablePath !== undefined &&
        !isEqualValue(
          getValueAtPath(this.current, mutablePath),
          getValueAtPath(desired, mutablePath),
        )
      );
    });
    const listenChange = await this.listeners?.apply(resolved.listen ?? persisted.daemon?.listen);
    if (listenChange?.applied) appliedPaths.push("daemon.listen");
    const passwordOverrideControlled = resolved.overrideControlledPaths.some((owner) =>
      pathBelongsTo("daemon.auth.password", owner),
    );
    const passwordChange =
      this.passwordOwner && !passwordOverrideControlled
        ? this.passwordOwner.reloadFromPersisted(persisted.daemon?.auth?.password)
        : null;
    if (passwordChange?.changed) appliedPaths.push("daemon.auth.password");
    const restartRequiredPaths = compactOwnedPaths(
      diffPaths(this.startupPersisted, persisted).filter((path) => {
        if (path === "daemon.listen" && listenChange) return false;
        if (this.passwordOwner && pathBelongsTo(path, "daemon.auth.password")) return false;
        if (path === "$schema" || path === "version") return false;
        if (RELOADABLE_PATHS.some((owner) => pathBelongsTo(path, owner))) return false;
        if (this.speechOwner && SPEECH_PERSISTED_PATHS.some((owner) => pathBelongsTo(path, owner)))
          return false;
        return !resolved.overrideControlledPaths.some((owner) => pathBelongsTo(path, owner));
      }),
      [],
    );

    if (listenChange?.restartRequired) {
      restartRequiredPaths.push("daemon.listen");
      restartRequiredPaths.sort();
    }

    const removedProviders = Object.keys(this.current.providers).filter(
      (provider) => !(provider in desired.providers),
    );
    const speechChanged = this.speechPersistedChanged(this.lastKnownPersisted, persisted);
    const renChanged = !isEqualValue(this.current.ren, desired.ren);
    this.applyReplacement(desired, { removedProviders });
    this.lastKnownPersisted = persisted;
    if (speechChanged && this.speechOwner) {
      await this.speechOwner.apply(persisted);
      appliedPaths.push(
        ...SPEECH_PERSISTED_PATHS.filter((owner) =>
          changedSinceLastApply.some((path) => pathBelongsTo(path, owner)),
        ),
      );
    }
    if (renChanged) await this.renOwner?.apply();

    return {
      appliedPaths: [...appliedPaths].sort(),
      restartRequiredPaths,
      overrideControlledPaths,
    };
  }

  private applyReplacement(
    next: MutableDaemonConfig,
    changeDetails: DaemonConfigChangeDetails,
  ): void {
    const changedFieldPaths = Array.from(this.fieldChangeHandlers.keys()).filter((path) => {
      return !isEqualValue(getValueAtPath(this.current, path), getValueAtPath(next, path));
    });
    if (isEqualValue(this.current, next) && changeDetails.removedProviders.length === 0) return;

    const previous = this.current;
    const appliedFieldChanges: AppliedFieldChange[] = [];
    const applyRollbacks: ConfigApplyRollback[] = [];
    this.current = next;
    try {
      for (const path of changedFieldPaths) {
        const handlers = this.fieldChangeHandlers.get(path);
        if (!handlers) {
          continue;
        }
        const value = getValueAtPath(next, path);
        const previousValue = getValueAtPath(previous, path);
        for (const handler of handlers) {
          appliedFieldChanges.push({ handler, previousValue });
          handler(value);
        }
      }
      for (const listener of this.applyListeners) {
        applyRollbacks.push(listener(next, previous, changeDetails));
      }
    } catch (error) {
      this.current = previous;
      const rollbackErrors: unknown[] = [];
      for (const rollback of applyRollbacks.toReversed()) {
        try {
          rollback();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      for (const change of appliedFieldChanges.toReversed()) {
        try {
          change.handler(change.previousValue);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length > 0) {
        const rollbackFailure = new Error(
          "Daemon config apply failed and one or more live owners could not roll back",
          { cause: error },
        );
        Object.assign(rollbackFailure, { rollbackErrors });
        throw rollbackFailure;
      }
      throw error;
    }

    for (const listener of this.changeListeners) {
      try {
        listener(next, changeDetails);
      } catch (error) {
        this.logger?.info({ error }, "Daemon config change notification failed");
      }
    }
  }

  public onFieldChange(path: string, handler: FieldChangeHandler): () => void {
    const handlers = this.fieldChangeHandlers.get(path) ?? new Set<FieldChangeHandler>();
    handlers.add(handler);
    this.fieldChangeHandlers.set(path, handlers);

    return () => {
      const currentHandlers = this.fieldChangeHandlers.get(path);
      if (!currentHandlers) {
        return;
      }
      currentHandlers.delete(handler);
      if (currentHandlers.size === 0) {
        this.fieldChangeHandlers.delete(path);
      }
    };
  }

  public onChange(listener: ConfigListener): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  public onApply(listener: ConfigApplyListener): () => void {
    // A live owner must either throw before changing its state or return a
    // rollback that restores the previous config. Notifications belong in
    // onChange so they run only after every live owner commits.
    this.applyListeners.add(listener);
    return () => {
      this.applyListeners.delete(listener);
    };
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(operation);
    this.mutations = result.catch(() => {});
    return result;
  }

  private async persistConfig(
    patch: Omit<SupportedMutableConfigPatch, "removeProviders">,
    removeProviders: readonly string[],
  ): Promise<{ previous: PersistedConfig; knownNext: PersistedConfig }> {
    const persisted = await loadPersistedConfigAsync(this.renHome, this.logger);
    const merge = (source: PersistedConfig) =>
      mergeMutablePatchIntoPersistedConfig({
        persisted: source,
        patch,
        removeProviders,
        pluginsBeforePatch: this.current.plugins ?? {},
      });
    const nextPersisted = merge(persisted);
    const knownNext = merge(this.lastKnownPersisted);
    await savePersistedConfigAsync(this.renHome, nextPersisted, this.logger);
    return { previous: persisted, knownNext };
  }
}

function applyAuthPasswordHashToPersisted(
  persisted: PersistedConfig,
  hash: string | null,
): PersistedConfig {
  const nextDaemon: NonNullable<PersistedConfig["daemon"]> = { ...persisted.daemon };
  if (hash !== null) {
    nextDaemon.auth = { ...nextDaemon.auth, password: hash };
  } else if (nextDaemon.auth) {
    const { password: _removed, ...restAuth } = nextDaemon.auth;
    if (Object.keys(restAuth).length > 0) {
      nextDaemon.auth = restAuth;
    } else {
      delete nextDaemon.auth;
    }
  }
  const { daemon: _prevDaemon, ...restPersisted } = persisted;
  return Object.keys(nextDaemon).length > 0
    ? { ...restPersisted, daemon: nextDaemon }
    : restPersisted;
}

function mergeMutablePatchIntoPersistedConfig(params: {
  persisted: PersistedConfig;
  patch: Omit<SupportedMutableConfigPatch, "removeProviders">;
  removeProviders: readonly string[];
  pluginsBeforePatch: PluginSources;
}): PersistedConfig {
  const { persisted, patch, removeProviders, pluginsBeforePatch } = params;
  const daemon = mergeMutableDaemonPatch(persisted.daemon, patch);
  const agents = mergeMutableAgentPatch(persisted.agents, patch, removeProviders);
  const withSpeech = patch.features
    ? mergeSpeechSettingsPatch(persisted, patch.features)
    : persisted;
  return {
    ...withSpeech,
    ...(patch.pluginsEnabled !== undefined ? { pluginsEnabled: patch.pluginsEnabled } : {}),
    ...(patch.plugins !== undefined
      ? {
          plugins: applyChangedPluginEntries({
            persisted: persisted.plugins,
            before: pluginsBeforePatch,
            after: patch.plugins,
          }),
        }
      : {}),
    ...(patch.ren !== undefined
      ? {
          ren: deepMerge(
            (persisted.ren ?? {}) as Record<string, unknown>,
            patch.ren as Record<string, unknown>,
          ),
        }
      : {}),
    ...(daemon ? { daemon } : { daemon: undefined }),
    ...(agents ? { agents } : { agents: undefined }),
  } as PersistedConfig;
}

type PluginSources = NonNullable<MutableDaemonConfig["plugins"]>;

function enabledRequiredPluginIds(plugins: MutableDaemonConfig["plugins"]): string[] {
  return Object.entries(plugins ?? {})
    .filter(([, source]) => source.enabled !== false && source.required === true)
    .map(([pluginId]) => pluginId)
    .sort((left, right) => left.localeCompare(right));
}

function assertPluginsDisableAllowed(
  config: Pick<MutableDaemonConfig, "pluginsEnabled" | "plugins">,
): void {
  if (config.pluginsEnabled === true) return;
  const requiredIds = enabledRequiredPluginIds(config.plugins);
  if (requiredIds.length === 0) return;
  throw new Error(
    `Cannot disable plugins while required plugins are enabled: ${requiredIds.join(", ")}. Clear their required flag or disable them first.`,
  );
}

// The daemon never reloads plugin entries from config.json, so its copy can be stale. Writing only
// the entries this patch changed keeps entries other writers put on disk until the next restart.
function applyChangedPluginEntries(params: {
  persisted: PersistedConfig["plugins"];
  before: PluginSources;
  after: PluginSources;
}): PluginSources {
  const { persisted, before, after } = params;
  const next: PluginSources = { ...persisted };
  for (const [pluginId, source] of Object.entries(after)) {
    if (!isEqualValue(before[pluginId], source)) next[pluginId] = source;
  }
  for (const pluginId of Object.keys(before)) {
    if (!(pluginId in after)) delete next[pluginId];
  }
  return next;
}

function mergeMutableAgentPatch(
  persistedAgents: PersistedConfig["agents"],
  patch: Omit<SupportedMutableConfigPatch, "removeProviders">,
  removeProviders: readonly string[],
): PersistedConfig["agents"] {
  if (
    patch.providers === undefined &&
    patch.metadataGeneration === undefined &&
    patch.skills === undefined &&
    patch.idleRuntimeCleanup === undefined &&
    removeProviders.length === 0
  ) {
    return persistedAgents;
  }

  const next = { ...persistedAgents } as Record<string, unknown>;
  const persistedProviderOverrides = omitProvidersFromOverrides(
    persistedAgents?.providers as Record<string, ProviderOverride> | undefined,
    removeProviders,
  );
  const providerOverrides = applyMutableProviderConfigToOverrides(
    persistedProviderOverrides,
    patch.providers,
  );
  if (providerOverrides) next["providers"] = providerOverrides;
  else delete next["providers"];

  const nextMetadataGeneration = mergeMetadataGenerationPatch(
    persistedAgents?.metadataGeneration,
    patch.metadataGeneration,
    removeProviders,
  );
  if (nextMetadataGeneration) next["metadataGeneration"] = nextMetadataGeneration;
  else delete next["metadataGeneration"];

  if (patch.skills?.selection !== undefined) {
    next["skills"] = { selection: patch.skills.selection };
  }

  if (patch.idleRuntimeCleanup !== undefined) {
    next["idleRuntimeCleanup"] = patch.idleRuntimeCleanup;
  }

  return Object.keys(next).length > 0 ? (next as PersistedConfig["agents"]) : undefined;
}

function mergeMutableDaemonPatch(
  persistedDaemon: PersistedConfig["daemon"],
  patch: Omit<SupportedMutableConfigPatch, "removeProviders">,
): PersistedConfig["daemon"] {
  const next = { ...persistedDaemon } as NonNullable<PersistedConfig["daemon"]>;
  mergeToolsDaemonPatch(next, patch);
  if (patch.usage) next.usage = patch.usage;
  if (patch.appendSystemPrompt !== undefined) next.appendSystemPrompt = patch.appendSystemPrompt;
  if (patch.agentProfiles !== undefined) next.agentProfiles = patch.agentProfiles;
  return Object.keys(next).length > 0 ? next : undefined;
}

function mergeMetadataGenerationPatch(
  persisted: NonNullable<PersistedConfig["agents"]>["metadataGeneration"],
  patch: SupportedMutableConfigPatch["metadataGeneration"],
  removeProviders: readonly string[],
): NonNullable<PersistedConfig["agents"]>["metadataGeneration"] {
  if (patch === undefined && removeProviders.length === 0) {
    return persisted;
  }

  const next: NonNullable<NonNullable<PersistedConfig["agents"]>["metadataGeneration"]> = {
    ...persisted,
  };
  if (patch?.providers !== undefined) {
    next.providers = patch.providers;
  } else if (removeProviders.length > 0 && persisted?.providers) {
    const removed = new Set(removeProviders);
    next.providers = persisted.providers.filter((entry) => !removed.has(entry.provider));
  }

  if (patch?.instructions !== undefined) {
    const trimmed = patch.instructions.trim();
    if (trimmed.length > 0) {
      next.instructions = trimmed;
    } else {
      delete next.instructions;
    }
  }

  return Object.keys(next).length > 0 ? next : undefined;
}

function mergePatchedProviderOverrides(
  currentProviders: MutableDaemonConfig["providers"] | undefined,
  providersPatch: NonNullable<SupportedMutableConfigPatch["providers"]>,
): Record<string, ProviderOverride> {
  const mergedProviders =
    applyMutableProviderConfigToOverrides(currentProviders, providersPatch) ?? {};
  // The wire patch is partial, so completeness rules apply to the merged entries. They are the
  // same rules config.json is loaded with.
  const patchedProviders: Record<string, ProviderOverride> = {};
  for (const providerId of Object.keys(providersPatch)) {
    const merged = mergedProviders[providerId];
    if (merged) patchedProviders[providerId] = merged;
  }
  const validation = ProviderOverridesSchema.safeParse(patchedProviders);
  if (!validation.success) {
    throw new Error(validation.error.issues[0]?.message ?? "Invalid provider configuration.");
  }
  return mergedProviders;
}
