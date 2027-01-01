import type { MutableDaemonConfig } from "@ren/protocol/messages";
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

type ConfiguredCandidate = Pick<
  MutableDaemonConfig["metadataGeneration"]["providers"][number],
  "provider" | "model" | "thinkingOptionId"
>;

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

function selectSafeModeId(entry: ProviderSnapshotEntry | undefined): string | undefined {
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

function buildCandidate(
  provider: string,
  model: string | undefined,
  thinkingOptionId: string | undefined,
  entry?: ProviderSnapshotEntry,
): HelperCandidate {
  const modeId = selectSafeModeId(entry);
  return {
    provider,
    ...(model ? { model } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(modeId ? { modeId } : {}),
  };
}

function toCuratedCandidate(match: ModelMatch, preferLowThinking: boolean): HelperCandidate {
  const thinkingOptionId = preferLowThinking ? selectLowThinkingOption(match.model) : undefined;
  return buildCandidate(match.entry.provider, match.model.id, thinkingOptionId, match.entry);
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
    return buildCandidate(
      provider,
      configuredModel ?? modelEntry?.id,
      resolveThinkingOptionId(modelEntry, configured.thinkingOptionId),
      topLevel,
    );
  }

  if (configuredModel) {
    const nested = findNestedProviderModel(modelEntries, provider, configuredModel);
    if (nested) {
      return buildCandidate(
        nested.entry.provider,
        nested.model.id,
        resolveThinkingOptionId(nested.model, configured.thinkingOptionId),
        nested.entry,
      );
    }
  }

  return buildCandidate(provider, configuredModel, configured.thinkingOptionId);
}

function enabledModelEntries(snapshot: RenProviderSnapshotResult): ProviderSnapshotEntry[] {
  return snapshot.entries.filter((entry) => entry.enabled && (entry.models?.length ?? 0) > 0);
}

export function resolveConfiguredCandidates(
  snapshot: RenProviderSnapshotResult,
  configuredProviders: readonly ConfiguredCandidate[],
): HelperCandidate[] {
  if (configuredProviders.length === 0) {
    return findCuratedFallbacks(snapshot).map((match) => toCuratedCandidate(match, false));
  }
  const enabledEntries = snapshot.entries.filter((entry) => entry.enabled);
  const modelEntries = enabledEntries.filter((entry) => (entry.models?.length ?? 0) > 0);
  const byProvider = new Map(enabledEntries.map((entry) => [entry.provider, entry]));

  return dedupeCandidates(
    configuredProviders.flatMap(
      (configured) => resolveConfiguredEntry(configured, modelEntries, byProvider) ?? [],
    ),
    (candidate) =>
      `${candidate.provider}\0${candidate.model ?? ""}\0${candidate.thinkingOptionId ?? ""}`,
  );
}

export function resolvePinnedCandidates(
  snapshot: RenProviderSnapshotResult,
  configuredModel: string | null,
  helper: Pick<WarmHelper, "skippedUntil">,
): HelperCandidate[] {
  const curated = findCuratedFallbacks(snapshot).map((match) => toCuratedCandidate(match, true));
  let candidates = curated;
  if (configuredModel) {
    const slash = configuredModel.indexOf("/");
    if (slash <= 0 || slash >= configuredModel.length - 1) return [];
    const provider = configuredModel.slice(0, slash);
    const modelId = configuredModel.slice(slash + 1);
    const enabled = enabledModelEntries(snapshot);
    const match = findExactModel(enabled, provider, modelId);
    const pinned = match
      ? toCuratedCandidate(match, true)
      : buildCandidate(
          provider,
          modelId,
          undefined,
          enabled.find((entry) => entry.provider === provider),
        );
    candidates = [pinned, ...curated];
  }

  return filterUnskipped(
    dedupeCandidates(candidates, (candidate) => describeCandidate(candidate).toLowerCase()),
    helper,
  );
}

const MAX_FENCED_CANDIDATES = 16;
const MAX_OBJECT_CANDIDATES = 64;
const MAX_OBJECT_SCAN_STEPS = 512_000;

function containerEnd(text: string, start: number, limit: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 1;
  let quoted = false;
  for (let i = start + 1; i < limit; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === open) depth++;
    else if (!quoted && ch === close && --depth === 0) return i + 1;
  }
  return -1;
}

export function readJsonReply<T>(
  raw: string | null | undefined,
  read: (value: unknown) => T | null,
): T | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const seen = new Map<string, boolean>();
  const tryCandidate = (text: string, embeddedArray = false) => {
    const cached = seen.get(text);
    if (cached !== undefined) return { skipInterior: cached, result: null };
    let value: unknown;
    try {
      value = JSON.parse(text, (key, val: unknown) => (key === "__proto__" ? undefined : val));
    } catch (error) {
      const skipInterior = error instanceof RangeError;
      seen.set(text, skipInterior);
      return { skipInterior, result: null };
    }
    seen.set(text, true);
    return { skipInterior: true, result: embeddedArray ? null : read(value) };
  };

  const skippedRanges: { start: number; end: number }[] = [];
  let fences = 0;
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const inner = match.at(1)?.trim();
    if (!inner) continue;
    const attempt = tryCandidate(inner);
    if (attempt.result !== null) return attempt.result;
    if (attempt.skipInterior) {
      skippedRanges.push({ start: match.index, end: match.index + match[0].length });
    }
    if (++fences === MAX_FENCED_CANDIDATES) break;
  }

  const direct = tryCandidate(trimmed);
  if (direct.result !== null || direct.skipInterior) return direct.result;

  const starts = /\{(?=[ \t\n\r]*["}])|\[/g;
  let remaining = MAX_OBJECT_SCAN_STEPS;
  let attempts = 0;
  while (attempts < MAX_OBJECT_CANDIDATES && remaining > 0) {
    const match = starts.exec(trimmed);
    if (!match) break;
    const start = match.index;
    const range = skippedRanges.find((span) => span.start <= start && start < span.end);
    if (range) {
      starts.lastIndex = range.end;
      continue;
    }
    const limit = Math.min(trimmed.length, start + remaining);
    const end = containerEnd(trimmed, start, limit);
    remaining -= (end < 0 ? limit : end) - start;
    if (end < 0) continue;
    attempts++;
    const attempt = tryCandidate(trimmed.slice(start, end), match[0] === "[");
    if (attempt.result !== null) return attempt.result;
    if (attempt.skipInterior) starts.lastIndex = end;
  }
  return null;
}

async function runJsonHelper<T>(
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
