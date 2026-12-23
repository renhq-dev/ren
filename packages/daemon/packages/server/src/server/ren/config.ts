import type { RenConfig, RenConfigPatch } from "@ren/protocol/ren/config";

const NATIVE_REN_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "ren-auto-model",
  "ren-credentials",
  "ren-instructions",
  "ren-pr-watch",
  "ren-prompt-predictions",
  "ren-sidebar",
  "ren-skills",
  "ren-thread-links",
  "ren-thread-titles",
  "ren-visuals",
]);

export const DEFAULT_REN_CONFIG: Required<RenConfig> = {
  threadTitles: { enabled: true },
  visuals: { enabled: true },
  promptPredictions: { enabled: true },
  mainCheckoutAutoUpdate: { enabled: true },
};

export function isNativeRenPluginId(pluginId: string): boolean {
  return NATIVE_REN_PLUGIN_IDS.has(pluginId);
}

export function resolveRenConfig(stored: RenConfigPatch | undefined): Required<RenConfig> {
  return {
    threadTitles: { ...DEFAULT_REN_CONFIG.threadTitles, ...stored?.threadTitles },
    visuals: { ...DEFAULT_REN_CONFIG.visuals, ...stored?.visuals },
    promptPredictions: { ...DEFAULT_REN_CONFIG.promptPredictions, ...stored?.promptPredictions },
    mainCheckoutAutoUpdate: {
      ...DEFAULT_REN_CONFIG.mainCheckoutAutoUpdate,
      ...stored?.mainCheckoutAutoUpdate,
    },
  };
}
