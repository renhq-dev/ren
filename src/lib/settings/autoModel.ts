import { AUTO_MODEL_PLUGIN_ID, type AutoPick } from "@ren/protocol/ren/auto-model";
import { createEffect, createSignal, type Accessor } from "solid-js";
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

interface AutoPickCacheEntry {
  key: unknown;
  pick?: AutoPick;
  inFlight?: Promise<AutoPick | null>;
}

const autoPickCache = new WeakMap<object, AutoPickCacheEntry>();

function isCacheableAutoPick(pick: AutoPick | null): pick is AutoPick {
  return pick !== null && pick.kind !== "loading";
}

export function createAutoPick<Source extends object>(
  source: Accessor<Source | null>,
  load: (source: Source) => Promise<AutoPick | null>,
  cacheKey?: Accessor<unknown>,
): Accessor<AutoPick | null> {
  const [answer, setAnswer] = createSignal<{
    source: Source;
    pick: AutoPick | null;
  } | null>(null);
  createEffect(
    () => {
      const current = source();
      return current ? { current, key: cacheKey?.() } : null;
    },
    (target) => {
      if (!target) {
        setAnswer(null);
        return undefined;
      }
      const { current, key } = target;
      let live = true;
      if (!cacheKey) {
        void load(current).then((pick) => {
          if (live) setAnswer({ source: current, pick });
        });
        return () => {
          live = false;
        };
      }
      const cached = autoPickCache.get(current);
      if (cached && cached.key === key && cached.pick !== undefined) {
        setAnswer({ source: current, pick: cached.pick });
        return undefined;
      }
      let promise: Promise<AutoPick | null>;
      if (cached && cached.key === key && cached.inFlight) {
        promise = cached.inFlight;
      } else {
        const entry: AutoPickCacheEntry = { key };
        promise = load(current).then(
          (pick) => {
            if (autoPickCache.get(current) === entry) {
              if (isCacheableAutoPick(pick)) {
                autoPickCache.set(current, { key, pick });
              } else {
                autoPickCache.delete(current);
              }
            }
            return pick;
          },
          () => {
            if (autoPickCache.get(current) === entry) autoPickCache.delete(current);
            return null;
          },
        );
        entry.inFlight = promise;
        autoPickCache.set(current, entry);
      }
      void promise.then((pick) => {
        if (live) setAnswer({ source: current, pick });
      });
      return () => {
        live = false;
      };
    },
  );
  return () => {
    const current = source();
    if (!current) return null;
    if (cacheKey) {
      const key = cacheKey();
      const cached = autoPickCache.get(current);
      if (cached && cached.key === key && cached.pick !== undefined) return cached.pick;
    }
    const known = answer();
    return known?.source === current ? known.pick : null;
  };
}
