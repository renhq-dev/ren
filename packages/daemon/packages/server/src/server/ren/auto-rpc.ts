import { homedir } from "node:os";
import type { RenApi, RenProviderSnapshotResult } from "@ren/client";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  AUTO_MODEL_PLUGIN_ID,
  type AutoModelPluginId,
  type AutoPick,
} from "@ren/protocol/ren/auto-model";
import { z } from "zod";
import { defineRenRpc, handleRenRpcs, renRpc } from "./rpc.js";
import { findCuratedModels, type ModelMatch } from "./warm-helper/curated-models.js";
import type { WarmHelper } from "./warm-helper/warm-helper.js";

const PROVIDER_READY_TIMEOUT_MS = 15_000;

export async function loadSnapshot(ren: RenApi, cwd: string): Promise<RenProviderSnapshotResult> {
  try {
    return await ren.providers.waitForReady({ cwd, timeoutMs: PROVIDER_READY_TIMEOUT_MS });
  } catch {
    return ren.providers.snapshot({ cwd });
  }
}

export function resolveAutoPick(
  snapshot: RenProviderSnapshotResult,
  helper: Pick<WarmHelper, "skippedUntil"> | null,
  find: (snapshot: RenProviderSnapshotResult) => ModelMatch[] = findCuratedModels,
): AutoPick {
  const matches = find(snapshot);
  const next = matches.find(({ entry }) => !helper || helper.skippedUntil(entry.provider) === null);
  if (next) return { kind: "model", provider: next.entry.provider, model: next.model.id };
  if (matches.length > 0) return { kind: "none" };
  const loading = snapshot.entries.some((entry) => entry.enabled && entry.status === "loading");
  return { kind: loading ? "loading" : "not-installed" };
}

export function handleAutoRpc(
  server: PluginServerContext,
  pluginId: AutoModelPluginId,
  helper: Pick<WarmHelper, "skippedUntil"> | null,
  find?: (snapshot: RenProviderSnapshotResult) => ModelMatch[],
): void {
  const autoRpc = defineRenRpc(pluginId, {
    name: "auto",
    input: z.object({}),
    output: z.unknown(),
  });
  handleRenRpcs(server, pluginId, {
    auto: renRpc(autoRpc, async (_input, { ren }) =>
      resolveAutoPick(await loadSnapshot(ren, homedir()), helper, find),
    ),
  });
}

export function contributeAutoModel(server: PluginServerContext) {
  handleAutoRpc(server, AUTO_MODEL_PLUGIN_ID, null);
  return () => undefined;
}
