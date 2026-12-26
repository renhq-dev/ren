import { AUTO_MODEL_PLUGIN_ID, type AutoPick } from "@ren/protocol/ren/auto-model";
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import { invokeRenRpc, type DaemonRpcClient } from "../daemon/daemonRpc";
import {
  formatTargetDisplayText,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
  type TargetDisplay,
} from "../harnesses/models";
import { t } from "../i18n/runtime";

export const AUTO_RPC = "auto";
export type { AutoPick };
export type AutoPluginId = "ren-thread-titles" | "ren-prompt-predictions";

export async function fetchAutoPick(
  client: DaemonRpcClient,
  _pluginId?: AutoPluginId,
): Promise<AutoPick | null> {
  try {
    return await invokeRenRpc(client, AUTO_MODEL_PLUGIN_ID, AUTO_RPC, {});
  } catch {
    return null;
  }
}

export function lacksFastModel(chosen: object | null, pick: AutoPick | null): boolean {
  return chosen === null && pick?.kind === "not-installed";
}

export function describeAutoDetail(pick: AutoPick | null): string {
  return pick?.kind === "not-installed"
    ? t("settings.autoModel.noneAvailable")
    : t("settings.autoModel.fastestAvailable");
}

export const noFastModelLabel = () => t("settings.autoModel.noFastModel");

export interface AutoLine {
  text: string;
  target: TargetDisplay | null;
}

export function describeAutoPick(
  pick: AutoPick | null,
  catalog: readonly HarnessCatalogEntry[],
): AutoLine | null {
  if (!pick || pick.kind === "loading") return null;
  if (pick.kind === "not-installed")
    return { text: t("settings.autoModel.chooseModel"), target: null };
  if (pick.kind === "none") return { text: t("settings.autoModel.noneRightNow"), target: null };
  const target = resolveTargetDisplay({ harnessId: pick.provider, modelId: pick.model, catalog });
  return {
    text: t("settings.autoModel.using", {
      target: formatTargetDisplayText(target, { harness: "always" }),
    }),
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
