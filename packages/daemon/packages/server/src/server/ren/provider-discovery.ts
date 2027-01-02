import { featuresFromControls } from "@ren/protocol/option-controls";
import { parseProviderModel } from "@ren/protocol/provider-model";
import type { z } from "zod";
import type { AgentSessionConfig, ProviderSnapshotEntry } from "../agent/agent-sdk-types.js";
import type { inspectProviderInputSchema } from "./host-operation-inputs.js";
import { RenToolInputError } from "../agent/tools/types.js";

export function toProviderSummary(entry: ProviderSnapshotEntry) {
  return {
    id: entry.provider,
    label: entry.label ?? entry.provider,
    description: entry.description ?? "",
    enabled: entry.enabled,
    modes: entry.modes ?? [],
    status: entry.status === "ready" ? "available" : entry.status,
    ...(entry.error ? { error: entry.error } : {}),
  };
}

export async function inspectProvider(
  { provider, cwd, settings }: z.infer<typeof inspectProviderInputSchema> & { cwd: string },
  getProvider: (id: string, cwd: string) => Promise<ProviderSnapshotEntry | undefined>,
  listControls: (draft: AgentSessionConfig) => Promise<Parameters<typeof featuresFromControls>[0]>,
) {
  const target = parseProviderModel(provider);
  if (!target) throw new RenToolInputError("provider is required");
  const entry = await getProvider(target.provider, cwd);
  if (!entry) throw new RenToolInputError(`Provider ${target.provider} is not configured`);
  if (!entry.enabled) throw new RenToolInputError(`Provider '${target.provider}' is disabled`);
  if (entry.status !== "ready") {
    throw new RenToolInputError(entry.error ?? `Provider '${target.provider}' is unavailable`);
  }
  const selectedModel = settings?.model ?? target.model;
  const controls = await listControls({
    provider: target.provider,
    cwd,
    ...(settings?.modeId ? { modeId: settings.modeId } : {}),
    ...(selectedModel ? { model: selectedModel } : {}),
    ...(settings?.thinkingOptionId ? { thinkingOptionId: settings.thinkingOptionId } : {}),
    ...(settings?.features ? { providerOptions: settings.features } : {}),
  });
  const { label, description, enabled, status, modes } = toProviderSummary(entry);
  return {
    provider: target.provider,
    label,
    description,
    enabled,
    status,
    modes,
    selectedModel,
    features: featuresFromControls(controls),
  };
}
