import { AUTO_MODEL_PLUGIN_ID, THREAD_TITLES_PLUGIN_ID } from "@ren/protocol/ren/auto-model";
import type { RenConfig, RenConfigPatch } from "@ren/protocol/ren/config";
import { CREDENTIALS_PLUGIN_ID } from "@ren/protocol/ren/credentials";
import { HOST_UPDATE_PLUGIN_ID } from "@ren/protocol/ren/host-update";
import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { SWARM_PLUGIN_ID } from "@ren/protocol/ren/swarm";
import { WORKFLOWS_PLUGIN_ID } from "@ren/protocol/ren/workflows";
import { PR_WATCH_PLUGIN_ID } from "@ren/protocol/ren/pr-watch";
import { PROMPT_PREDICTIONS_PLUGIN_ID } from "@ren/protocol/ren/prompt-predictions";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { SKILLS_PLUGIN_ID } from "@ren/protocol/ren/skills";

const THREAD_LINKS_PLUGIN_ID = "ren-thread-links";
const VISUALS_PLUGIN_ID = "ren-visuals";

export const NATIVE_REN_PLUGIN_IDS = [
  HOST_UPDATE_PLUGIN_ID,
  CREDENTIALS_PLUGIN_ID,
  INSTRUCTIONS_PLUGIN_ID,
  PR_WATCH_PLUGIN_ID,
  WORKFLOWS_PLUGIN_ID,
  SWARM_PLUGIN_ID,
  SIDEBAR_PLUGIN_ID,
  SKILLS_PLUGIN_ID,
  AUTO_MODEL_PLUGIN_ID,
  THREAD_TITLES_PLUGIN_ID,
  PROMPT_PREDICTIONS_PLUGIN_ID,
] as const;

export const RESERVED_REN_PLUGIN_IDS = [
  ...NATIVE_REN_PLUGIN_IDS,
  THREAD_LINKS_PLUGIN_ID,
  VISUALS_PLUGIN_ID,
] as const;

export type NativeRenPluginId = (typeof NATIVE_REN_PLUGIN_IDS)[number];
type ReservedRenPluginId = (typeof RESERVED_REN_PLUGIN_IDS)[number];

const RESERVED_REN_PLUGIN_ID_SET: ReadonlySet<string> = new Set(RESERVED_REN_PLUGIN_IDS);

export const DEFAULT_REN_CONFIG: Required<RenConfig> = {
  threadTitles: { enabled: true },
  visuals: { enabled: true },
  promptPredictions: { enabled: true },
  mainCheckoutAutoUpdate: { enabled: true },
};

export function isNativeRenPluginId(pluginId: string): pluginId is ReservedRenPluginId {
  return RESERVED_REN_PLUGIN_ID_SET.has(pluginId);
}

export function resolveRenConfig(stored: RenConfigPatch | undefined): Required<RenConfig> {
  return {
    threadTitles: {
      ...DEFAULT_REN_CONFIG.threadTitles,
      ...stored?.threadTitles,
      enabled: stored?.threadTitles?.enabled ?? DEFAULT_REN_CONFIG.threadTitles.enabled,
    },
    visuals: {
      ...DEFAULT_REN_CONFIG.visuals,
      ...stored?.visuals,
      enabled: stored?.visuals?.enabled ?? DEFAULT_REN_CONFIG.visuals.enabled,
    },
    promptPredictions: {
      ...DEFAULT_REN_CONFIG.promptPredictions,
      ...stored?.promptPredictions,
      enabled: stored?.promptPredictions?.enabled ?? DEFAULT_REN_CONFIG.promptPredictions.enabled,
    },
    mainCheckoutAutoUpdate: {
      ...DEFAULT_REN_CONFIG.mainCheckoutAutoUpdate,
      ...stored?.mainCheckoutAutoUpdate,
      enabled:
        stored?.mainCheckoutAutoUpdate?.enabled ??
        DEFAULT_REN_CONFIG.mainCheckoutAutoUpdate.enabled,
    },
  };
}
