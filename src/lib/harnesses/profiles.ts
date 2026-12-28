import {
  formatBaseHarnessLabel,
  formatHarnessLabel,
  formatReasoningLabel,
  pickDefaultModel,
  resolveModelReasoningOption,
  shouldShowHarnessPrefix,
  type HarnessCatalogEntry,
} from "./models";
import { hasOptions, type Profile } from "../daemon/profileRecords";

export type { Profile };

interface ProfileSelectionState extends Pick<
  ResolvedProfileApplication,
  "modelId" | "thinkingOptionId" | "permissionId"
> {
  provider: ResolvedProfileApplication["provider"] | null;
  options?: ResolvedProfileApplication["options"] | undefined;
  systemPrompt?: ResolvedProfileApplication["systemPrompt"] | undefined;
  checkSystemPrompt?: boolean | undefined;
  preferredId?: string | null | undefined;
}

interface ResolvedProfileApplication {
  provider: string;
  modelId: string | null;
  thinkingOptionId: string | null;
  permissionId: string | null;
  options: Record<string, unknown> | null;
  systemPrompt: string | null;
}

export function matchProfile(
  profiles: readonly Profile[],
  selection: ProfileSelectionState,
): Profile | null {
  if (!selection.provider) return null;
  let best: Profile | null = null;
  let bestScore = -1;

  for (const profile of profiles) {
    if (profile.provider !== selection.provider) continue;
    if (profile.model && profile.model !== selection.modelId) continue;
    if (profile.thinkingOptionId && profile.thinkingOptionId !== selection.thinkingOptionId)
      continue;
    if (profile.modeId && profile.modeId !== selection.permissionId) continue;
    if (selection.checkSystemPrompt) {
      const profilePrompt = profile.systemPrompt ?? null;
      const selectedPrompt = selection.systemPrompt?.trim() || null;
      if (profilePrompt !== selectedPrompt) continue;
    }

    const profileOptionEntries = profile.options ? Object.entries(profile.options) : [];
    if (selection.options !== undefined) {
      if (!hasOptions(selection.options, profile.options)) continue;
    }

    let score = 0;
    if (profile.model) score += 4;
    if (profile.thinkingOptionId) score += 2;
    if (profile.modeId) score += 2;
    if (profileOptionEntries.length > 0) score += profileOptionEntries.length * 2;
    if (selection.checkSystemPrompt && profile.systemPrompt) score += 1;

    if (profile.id === selection.preferredId) return profile;
    if (score > bestScore) {
      best = profile;
      bestScore = score;
    }
  }

  return best;
}

export function resolveProfileApplication(
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
): ResolvedProfileApplication {
  const entry = catalog.find((c) => c.provider === profile.provider) ?? null;
  const resolvedModel =
    (profile.model ? entry?.models.find((m) => m.id === profile.model) : null) ??
    (profile.model ? null : pickDefaultModel(entry?.models ?? []));
  const modelId = profile.model ?? resolvedModel?.id ?? null;

  const reasoningId = resolvedModel
    ? resolveModelReasoningOption(resolvedModel, profile.thinkingOptionId)
    : (profile.thinkingOptionId ?? null);

  let permissionId: string | null = profile.modeId ?? null;
  if (!permissionId && entry) {
    permissionId = entry.defaultModeId ?? entry.modes.at(0)?.id ?? null;
  }

  const options =
    profile.options && Object.keys(profile.options).length > 0 ? { ...profile.options } : null;

  return {
    provider: profile.provider,
    modelId,
    thinkingOptionId: reasoningId,
    permissionId,
    options,
    systemPrompt: profile.systemPrompt ?? null,
  };
}

export function describeProfileChoices(
  profile: {
    provider: string;
    model?: string | null | undefined;
    thinkingOptionId?: string | null | undefined;
    modeId?: string | null | undefined;
  },
  catalog: readonly HarnessCatalogEntry[],
  options?: {
    omitAccount?: boolean | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): { harness: string; model?: string; reasoning?: string; permissions?: string } {
  const entry = catalog.find((c) => c.provider === profile.provider);
  const model = entry?.models.find((m) => m.id === profile.model);
  const { thinkingOptionId: reasoningId, modeId: permissionId } = profile;
  const rawReasoning =
    model?.thinkingOptions.find((t) => t.id === reasoningId)?.label ?? reasoningId ?? undefined;
  const modelLabel = model?.label ?? profile.model ?? undefined;
  const reasoning = rawReasoning ? formatReasoningLabel(rawReasoning) || rawReasoning : undefined;
  const permissions =
    entry?.modes.find((m) => m.id === permissionId)?.label ?? permissionId ?? undefined;
  return {
    harness: options?.omitAccount
      ? formatBaseHarnessLabel(profile.provider, undefined, options.parentHarnessByAccountId)
      : (entry?.label ??
        formatHarnessLabel(profile.provider, undefined, options?.parentHarnessByAccountId)),
    ...(modelLabel !== undefined ? { model: modelLabel } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(permissions !== undefined ? { permissions } : {}),
  };
}

export function formatProfileBundleSummary(
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
  options?: {
    omitAccount?: boolean | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): string {
  const { harness, model, reasoning, permissions } = describeProfileChoices(
    profile,
    catalog,
    options,
  );
  return [model ? `${harness} / ${model}` : harness, reasoning, permissions]
    .filter(Boolean)
    .join(", ");
}

export function formatProfileTarget(
  profile: Pick<Profile, "provider" | "model">,
  catalog: readonly HarnessCatalogEntry[],
  options?: {
    omitAccount?: boolean | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): string {
  const { provider: harnessId, model } = profile;
  const parentHarnessByAccountId = options?.parentHarnessByAccountId;
  const entry = catalog.find((c) => c.provider === harnessId);
  const modelLabel = entry?.models.find((m) => m.id === model)?.label ?? model;
  if (modelLabel && !shouldShowHarnessPrefix(model, harnessId, parentHarnessByAccountId, catalog))
    return modelLabel;
  const harness = options?.omitAccount
    ? formatBaseHarnessLabel(harnessId, undefined, parentHarnessByAccountId)
    : (entry?.label ?? formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId));
  return modelLabel ? `${harness} / ${modelLabel}` : harness;
}

export function formatProfileDetail(
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
): string {
  const { reasoning, permissions } = describeProfileChoices(profile, catalog);
  return [permissions, profile.notes || reasoning].filter(Boolean).join(", ");
}
