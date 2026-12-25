import { homedir } from "node:os";
import type { RenApi, RenProviderSnapshotResult } from "@ren/client";
import type { PluginServerContext } from "@ren/plugin/server";
import { AUTO_MODEL_PLUGIN_ID, type AutoPick } from "@ren/protocol/ren/auto-model";
import { handleRenRpcs } from "./rpc.js";
import { findCuratedFallbacks, type ModelMatch } from "./warm-helper/curated-models.js";
import { limitKey, type LimitSkips } from "./warm-helper/limits.js";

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
  limits: Pick<LimitSkips, "skippedUntil"> | null,
  find: (snapshot: RenProviderSnapshotResult) => ModelMatch[] = findCuratedFallbacks,
  now = Date.now,
): AutoPick {
  const matches = find(snapshot);
  const nowMs = now();
  const next = matches.find(
    ({ entry }) => !limits || limits.skippedUntil(limitKey(entry.provider), nowMs) === null,
  );
  if (next) return { kind: "model", provider: next.entry.provider, model: next.model.id };
  if (matches.length > 0) return { kind: "none" };
  const loading = snapshot.entries.some((entry) => entry.enabled && entry.status === "loading");
  return { kind: loading ? "loading" : "not-installed" };
}

export function contributeAutoModel(limits: LimitSkips | null = null) {
  return (server: PluginServerContext) => {
    handleRenRpcs(server, AUTO_MODEL_PLUGIN_ID, {
      auto: async (_input, { ren }) => resolveAutoPick(await loadSnapshot(ren, homedir()), limits),
    });
    return () => undefined;
  };
}
