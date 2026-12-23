import type { AutoPick } from "@ren/protocol/ren/auto-model";
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import {
  formatTargetDisplayText,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
  type TargetDisplay,
} from "../harnesses/models";

export const AUTO_RPC = "auto";
const AUTO_MODEL_PLUGIN_ID = "ren-auto-model";
export type { AutoPick };
export type AutoPluginId = "ren-thread-titles" | "ren-prompt-predictions";

type AutoRpcClient = {
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
};

export async function fetchAutoPick(
  client: AutoRpcClient,
  pluginId: AutoPluginId,
): Promise<AutoPick | null> {
  for (const id of [pluginId, AUTO_MODEL_PLUGIN_ID]) {
    try {
      return (await client.invokePluginRpc(id, AUTO_RPC, {})) as AutoPick;
    } catch {
      continue;
    }
  }
  return null;
}

export function lacksFastModel(chosen: object | null, pick: AutoPick | null): boolean {
  return chosen === null && pick?.kind === "not-installed";
}

export function describeAutoDetail(pick: AutoPick | null): string {
  return pick?.kind === "not-installed" ? "None available" : "Fastest available";
}

export const NO_FAST_MODEL = "No fast model installed";

export interface AutoLine {
  text: string;
  target: TargetDisplay | null;
}

export const AUTO_USING = "Auto is using";

export function describeAutoPick(
  pick: AutoPick | null,
  catalog: readonly HarnessCatalogEntry[],
): AutoLine | null {
  if (!pick || pick.kind === "loading") return null;
  if (pick.kind === "not-installed")
    return { text: "Choose a model to turn this on", target: null };
  if (pick.kind === "none") return { text: "No model available right now", target: null };
  const target = resolveTargetDisplay({ harnessId: pick.provider, modelId: pick.model, catalog });
  return {
    text: `${AUTO_USING} ${formatTargetDisplayText(target, { harness: "always" })}`,
    target,
  };
}

export function createAutoPick<Source extends object>(
  source: Accessor<Source | null>,
  load: (source: Source) => Promise<AutoPick | null>,
): Accessor<AutoPick | null> {
  const [answer, setAnswer] = createSignal<{ source: Source; pick: AutoPick | null } | null>(null);
  createEffect(() => {
    const current = source();
    if (!current) {
      setAnswer(null);
      return;
    }
    let live = true;
    void load(current).then((pick) => {
      if (live) setAnswer({ source: current, pick });
    });
    onCleanup(() => {
      live = false;
    });
  });
  return () => {
    const known = answer();
    return known && known.source === source() ? known.pick : null;
  };
}
