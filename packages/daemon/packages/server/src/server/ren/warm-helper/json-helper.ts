import { homedir } from "node:os";
import type { RenApi, RenProviderSnapshotResult } from "@ren/client";
import {
  findCuratedFallbacks,
  selectableModels,
  type ModelMatch,
  type ProviderModelEntry,
  type ProviderSnapshotEntry,
} from "./curated-models.js";
import { filterUnskipped, SKIPPED_STATUS, type WarmHelper } from "./warm-helper.js";

const SAFE_MODE_PREFERENCE = ["plan", "read-only", "default"] as const;
const LOW_THINKING_PREFERENCE = ["off", "low"] as const;

export interface HelperCandidate {
  provider: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
}

export interface ConfiguredCandidate {
  provider: string;
  model?: string | undefined;
  thinkingOptionId?: string | undefined;
}

interface JsonHelperRequest<T> {
  feature: string;
  title: string;
  candidate: HelperCandidate;
  systemPrompt: string;
  style?: string;
  schema: Record<string, unknown>;
  prompt: string;
  parse: (raw: string | null) => T | null;
}

interface FallbackJsonHelperRequest<T> extends Omit<JsonHelperRequest<T>, "candidate"> {
  candidates: readonly HelperCandidate[];
  logPrefix: string;
  isCancelled?: () => boolean;
}

export function describeCandidate(candidate: HelperCandidate): string {
  return candidate.model ? `${candidate.provider}/${candidate.model}` : candidate.provider;
}

export function selectSafeModeId(entry: ProviderSnapshotEntry | undefined): string | undefined {
  const modes = entry?.modes ?? [];
  return SAFE_MODE_PREFERENCE.find((preferred) => modes.some((mode) => mode.id === preferred));
}

function selectLowThinkingOption(model: ProviderModelEntry): string | undefined {
  const options = model.thinkingOptions ?? [];
  return LOW_THINKING_PREFERENCE.find((id) => options.some((option) => option.id === id));
}

function selectDefaultModel(models: readonly ProviderModelEntry[]): ProviderModelEntry | undefined {
  return models.find((model) => model.isDefault) ?? models[0];
}

function resolveThinkingOptionId(
  model: ProviderModelEntry | undefined,
  requested: string | undefined,
): string | undefined {
  if (!requested) return undefined;
  return model?.thinkingOptions?.some((option) => option.id === requested) ? requested : undefined;
}

function findNestedProviderModel(
  entries: readonly ProviderSnapshotEntry[],
  providerPrefix: string,
  modelId: string,
): ModelMatch | null {
  const composite = `${providerPrefix}/${modelId}`.toLowerCase();
  return (
    selectableModels(entries).find(({ model }) => model.id.toLowerCase() === composite) ?? null
  );
}

function findExactModel(
  entries: readonly ProviderSnapshotEntry[],
  provider: string,
  modelId: string,
): ModelMatch | null {
  const lowerProvider = provider.toLowerCase();
  const lowerModel = modelId.toLowerCase();
  const direct = selectableModels(entries).find(
    ({ entry, model }) =>
      entry.provider.toLowerCase() === lowerProvider && model.id.toLowerCase() === lowerModel,
  );
  return direct ?? findNestedProviderModel(entries, provider, modelId);
}

function toCuratedCandidate(match: ModelMatch, preferLowThinking: boolean): HelperCandidate {
  const thinkingOptionId = preferLowThinking ? selectLowThinkingOption(match.model) : undefined;
  const modeId = selectSafeModeId(match.entry);
  return {
    provider: match.entry.provider,
    model: match.model.id,
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(modeId ? { modeId } : {}),
  };
}

function dedupeCandidates(
  candidates: readonly HelperCandidate[],
  keyOf: (candidate: HelperCandidate) => string,
): HelperCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = keyOf(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function resolveConfiguredEntry(
  configured: ConfiguredCandidate,
  modelEntries: readonly ProviderSnapshotEntry[],
  byProvider: ReadonlyMap<string, ProviderSnapshotEntry>,
): HelperCandidate | null {
  const provider = configured.provider.trim();
  if (!provider) return null;
  const configuredModel = configured.model?.trim();
  const topLevel = byProvider.get(provider);

  if (topLevel) {
    const models = topLevel.models ?? [];
    const modelEntry = configuredModel
      ? models.find((model) => model.id === configuredModel)
      : selectDefaultModel(models);
    const modelId = configuredModel ?? modelEntry?.id;
    const thinkingOptionId = resolveThinkingOptionId(modelEntry, configured.thinkingOptionId);
    const modeId = selectSafeModeId(topLevel);
    return {
      provider,
      ...(modelId ? { model: modelId } : {}),
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
      ...(modeId ? { modeId } : {}),
    };
  }

  if (configuredModel) {
    const nested = findNestedProviderModel(modelEntries, provider, configuredModel);
    if (nested) {
      const thinkingOptionId = resolveThinkingOptionId(nested.model, configured.thinkingOptionId);
      const modeId = selectSafeModeId(nested.entry);
      return {
        provider: nested.entry.provider,
        model: nested.model.id,
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
        ...(modeId ? { modeId } : {}),
      };
    }
  }

  return {
    provider,
    ...(configuredModel ? { model: configuredModel } : {}),
    ...(configured.thinkingOptionId ? { thinkingOptionId: configured.thinkingOptionId } : {}),
  };
}

export function resolveConfiguredCandidates(
  snapshot: RenProviderSnapshotResult,
  configuredProviders: readonly ConfiguredCandidate[],
): HelperCandidate[] {
  const enabledEntries = snapshot.entries.filter((entry) => entry.enabled);
  const modelEntries = enabledEntries.filter((entry) => (entry.models?.length ?? 0) > 0);
  const byProvider = new Map(enabledEntries.map((entry) => [entry.provider, entry]));

  if (configuredProviders.length > 0) {
    return dedupeCandidates(
      configuredProviders.flatMap(
        (configured) => resolveConfiguredEntry(configured, modelEntries, byProvider) ?? [],
      ),
      (candidate) =>
        `${candidate.provider}\0${candidate.model ?? ""}\0${candidate.thinkingOptionId ?? ""}`,
    );
  }

  return findCuratedFallbacks(snapshot).map((match) => toCuratedCandidate(match, false));
}

export function resolvePinnedCandidates(
  snapshot: RenProviderSnapshotResult,
  configuredModel: string | null,
  helper: Pick<WarmHelper, "skippedUntil">,
): HelperCandidate[] {
  const curated = findCuratedFallbacks(snapshot).map((match) => toCuratedCandidate(match, true));
  let candidates: HelperCandidate[];
  if (configuredModel) {
    const slash = configuredModel.indexOf("/");
    if (slash <= 0 || slash >= configuredModel.length - 1) return [];
    const provider = configuredModel.slice(0, slash);
    const modelId = configuredModel.slice(slash + 1);
    const enabled = snapshot.entries.filter(
      (entry) => entry.enabled && (entry.models?.length ?? 0) > 0,
    );
    const match = findExactModel(enabled, provider, modelId);
    const modeId = match
      ? undefined
      : selectSafeModeId(enabled.find((entry) => entry.provider === provider));
    const pinned: HelperCandidate = match
      ? toCuratedCandidate(match, true)
      : { provider, model: modelId, ...(modeId ? { modeId } : {}) };
    candidates = [pinned, ...curated];
  } else {
    candidates = curated;
  }

  return filterUnskipped(
    dedupeCandidates(candidates, (candidate) => describeCandidate(candidate).toLowerCase()),
    helper,
  );
}

export function readJsonReply<T>(
  raw: string | null | undefined,
  read: (value: unknown) => T | null,
): T | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1];
  const braced = trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1);
  for (const text of [fenced, trimmed, braced]) {
    if (!text) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    const result = read(value);
    if (result !== null) return result;
  }
  return null;
}

export async function runJsonHelper<T>(
  ren: RenApi,
  helper: WarmHelper,
  request: JsonHelperRequest<T>,
  signal: AbortSignal,
): Promise<T | null> {
  const { feature, candidate, systemPrompt, style = "", parse } = request;
  const provider = describeCandidate(candidate);
  const { modeId, thinkingOptionId } = candidate;
  const result = await helper.run(
    ren,
    {
      key: JSON.stringify([provider, modeId, thinkingOptionId, style]),
      provider,
      ...(modeId !== undefined ? { modeId } : {}),
      ...(thinkingOptionId !== undefined ? { thinkingOptionId } : {}),
      systemPrompt,
      cwd: homedir(),
      title: request.title,
      metadata: { "ren.helper": feature },
      outputSchema: request.schema,
    },
    request.prompt,
    signal,
    (raw) => parse(raw) !== null,
  );
  if (!result || result.status === SKIPPED_STATUS) return null;
  if (result.status !== "idle") {
    console.error(
      `[ren-${feature}] ${provider} ended with status=${result.status}: ${result.error ?? "no output"}`,
    );
    return null;
  }
  return parse(result.lastMessage);
}

export async function runJsonHelperWithFallback<T>(
  ren: RenApi,
  helper: WarmHelper,
  request: FallbackJsonHelperRequest<T>,
  signal: AbortSignal,
): Promise<T | null> {
  const { candidates, logPrefix, isCancelled = () => signal.aborted, ...base } = request;
  for (const candidate of candidates) {
    if (isCancelled()) return null;
    try {
      const value = await runJsonHelper(ren, helper, { ...base, candidate }, signal);
      if (value !== null) return value;
    } catch (error) {
      if (isCancelled()) return null;
      console.error(`${logPrefix} Candidate ${describeCandidate(candidate)} threw:`, error);
    }
  }
  return null;
}
