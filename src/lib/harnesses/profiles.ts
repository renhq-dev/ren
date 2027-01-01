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
  "modelId" | "reasoningId" | "permissionId"
> {
  harnessId: ResolvedProfileApplication["harnessId"] | null;
  options?: ResolvedProfileApplication["options"] | undefined;
  instructions?: ResolvedProfileApplication["instructions"] | undefined;
  checkInstructions?: boolean | undefined;
  preferredId?: string | null | undefined;
}

interface ResolvedProfileApplication {
  harnessId: string;
  modelId: string | null;
  reasoningId: string | null;
  permissionId: string | null;
  options: Record<string, unknown> | null;
  instructions: string | null;
}

export function matchProfile(
  profiles: readonly Profile[],
  selection: ProfileSelectionState,
): Profile | null {
  if (!selection.harnessId) return null;
  let best: Profile | null = null;
  let bestScore = -1;

  for (const profile of profiles) {
    if (profile.harnessId !== selection.harnessId) continue;
    if (profile.model && profile.model !== selection.modelId) continue;
    if (profile.reasoningId && profile.reasoningId !== selection.reasoningId) continue;
    if (profile.permissionId && profile.permissionId !== selection.permissionId) continue;
    if (selection.checkInstructions) {
      const profilePrompt = profile.instructions ?? null;
      const selectedPrompt = selection.instructions?.trim() || null;
      if (profilePrompt !== selectedPrompt) continue;
    }

    const profileOptionEntries = profile.options ? Object.entries(profile.options) : [];
    if (selection.options !== undefined) {
      if (!hasOptions(selection.options, profile.options)) continue;
    }

    let score = 0;
    if (profile.model) score += 4;
    if (profile.reasoningId) score += 2;
    if (profile.permissionId) score += 2;
    if (profileOptionEntries.length > 0) score += profileOptionEntries.length * 2;
    if (selection.checkInstructions && profile.instructions) score += 1;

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
  const entry = catalog.find((c) => c.harnessId === profile.harnessId) ?? null;
  const resolvedModel =
    (profile.model ? entry?.models.find((m) => m.id === profile.model) : null) ??
    (profile.model ? null : pickDefaultModel(entry?.models ?? []));
  const modelId = profile.model ?? resolvedModel?.id ?? null;

  const reasoningId = resolvedModel
    ? resolveModelReasoningOption(resolvedModel, profile.reasoningId)
    : (profile.reasoningId ?? null);

  let permissionId: string | null = profile.permissionId ?? null;
  if (!permissionId && entry) {
    permissionId = entry.defaultPermissionId ?? entry.permissions.at(0)?.id ?? null;
  }

  const options =
    profile.options && Object.keys(profile.options).length > 0 ? { ...profile.options } : null;

  return {
    harnessId: profile.harnessId,
    modelId,
    reasoningId,
    permissionId,
    options,
    instructions: profile.instructions ?? null,
  };
}

export function describeProfileChoices(
  profile: {
    harnessId: string;
    model?: string | null | undefined;
    reasoningId?: string | null | undefined;
    permissionId?: string | null | undefined;
  },
  catalog: readonly HarnessCatalogEntry[],
  options?: {
    omitAccount?: boolean | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): { harness: string; model?: string; reasoning?: string; permissions?: string } {
  const entry = catalog.find((c) => c.harnessId === profile.harnessId);
  const model = entry?.models.find((m) => m.id === profile.model);
  const { reasoningId, permissionId } = profile;
  const rawReasoning =
    model?.reasoningOptions.find((t) => t.id === reasoningId)?.label ?? reasoningId ?? undefined;
  const modelLabel = model?.label ?? profile.model ?? undefined;
  const reasoning = rawReasoning ? formatReasoningLabel(rawReasoning) || rawReasoning : undefined;
  const permissions =
    entry?.permissions.find((m) => m.id === permissionId)?.label ?? permissionId ?? undefined;
  return {
    harness: options?.omitAccount
      ? formatBaseHarnessLabel(profile.harnessId, undefined, options.parentHarnessByAccountId)
      : (entry?.label ??
        formatHarnessLabel(profile.harnessId, undefined, options?.parentHarnessByAccountId)),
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
  profile: Pick<Profile, "harnessId" | "model">,
  catalog: readonly HarnessCatalogEntry[],
  options?: {
    omitAccount?: boolean | undefined;
    parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  },
): string {
  const { harnessId, model } = profile;
  const parentHarnessByAccountId = options?.parentHarnessByAccountId;
  const entry = catalog.find((c) => c.harnessId === harnessId);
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
