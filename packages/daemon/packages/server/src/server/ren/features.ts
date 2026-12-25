import { AUTO_MODEL_PLUGIN_ID, THREAD_TITLES_PLUGIN_ID } from "@ren/protocol/ren/auto-model";
import type { RenConfig, RenFeature } from "@ren/protocol/ren/config";
import { CREDENTIALS_PLUGIN_ID } from "@ren/protocol/ren/credentials";
import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { PR_WATCH_PLUGIN_ID } from "@ren/protocol/ren/pr-watch";
import { PROMPT_PREDICTIONS_PLUGIN_ID } from "@ren/protocol/ren/prompt-predictions";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { SKILLS_PLUGIN_ID } from "@ren/protocol/ren/skills";
import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";
import { isRenToolEnabled } from "../agent/ren-tool-policy.js";
import type { NativePlugin } from "../plugins/native-plugin.js";
import { contributeAutoModel } from "./auto-rpc.js";
import {
  NATIVE_REN_PLUGIN_IDS,
  resolveRenConfig,
  THREAD_LINKS_PLUGIN_ID,
  VISUALS_PLUGIN_ID,
  type NativeRenPluginId,
} from "./config.js";
import { contributeCredentials } from "./credentials/contribute.js";
import { launchCredentials, type LaunchCredentialSource } from "./credentials/launch.js";
import { contributeInstructions } from "./instructions/contribute.js";
import { createPrWatch, type PrWatchHost } from "./pr-watch/contribute.js";
import { createPromptPredictions } from "./prompt-predictions/contribute.js";
import { contributeSidebar } from "./sidebar/contribute.js";
import { createSidebarStore, defaultStateFile } from "./sidebar/store.js";
import { createSidebarTools } from "./sidebar/tools.js";
import { contributeSkills, type SkillsHost } from "./skills/contribute.js";
import { contributeThreadLinks } from "./thread-links/contribute.js";
import { createThreadTitles } from "./thread-titles/contribute.js";
import type { RenTool } from "./tools.js";
import { contributeVisuals } from "./visuals/contribute.js";
import { createVisualTools } from "./visuals/tools.js";

export interface RenHost extends PrWatchHost, SkillsHost {
  config(): RenConfig | undefined;
  isBackground(threadId: string): boolean;
  renameThread(threadId: string, title: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  detachThread(threadId: string): Promise<void>;
}

export interface RenFeatures {
  plugins: readonly NativePlugin[];
  launchCredentials: LaunchCredentialSource;
  prWatchesRestored(): Promise<void>;
  tools(caller: {
    agentId: string | undefined;
    policy: ProviderRenToolsPolicy | undefined;
  }): RenTool[];
}

export function createRenFeatures(host: RenHost): RenFeatures {
  const isOn = (feature: RenFeature) => resolveRenConfig(host.config())[feature].enabled;
  const prWatch = createPrWatch(host);
  const visualTools = createVisualTools();
  const sidebar = createSidebarStore(defaultStateFile());
  const sidebarTools = createSidebarTools({
    store: sidebar,
    detachThread: (threadId) => host.detachThread(threadId),
  });

  const pluginsById = {
    [CREDENTIALS_PLUGIN_ID]: { contribute: contributeCredentials },
    [INSTRUCTIONS_PLUGIN_ID]: { contribute: contributeInstructions },
    [THREAD_LINKS_PLUGIN_ID]: { contribute: contributeThreadLinks },
    [PR_WATCH_PLUGIN_ID]: { contribute: prWatch.contribute },
    [SIDEBAR_PLUGIN_ID]: { contribute: contributeSidebar(sidebar) },
    [SKILLS_PLUGIN_ID]: { contribute: contributeSkills(host) },
    [AUTO_MODEL_PLUGIN_ID]: { contribute: contributeAutoModel },
    [VISUALS_PLUGIN_ID]: { contribute: contributeVisuals, isEnabled: () => isOn("visuals") },
    [THREAD_TITLES_PLUGIN_ID]: {
      contribute: createThreadTitles(host),
      isEnabled: () => isOn("threadTitles"),
    },
    [PROMPT_PREDICTIONS_PLUGIN_ID]: {
      contribute: createPromptPredictions(host),
      isEnabled: () => isOn("promptPredictions"),
    },
  } satisfies Record<NativeRenPluginId, Omit<NativePlugin, "id">>;

  return {
    launchCredentials,
    prWatchesRestored: () => prWatch.restored(),
    plugins: NATIVE_REN_PLUGIN_IDS.map((id) => ({ id, ...pluginsById[id] })),
    tools({ agentId, policy }) {
      if (agentId && host.isBackground(agentId)) return [];
      const allowed = (tools: RenTool[]) =>
        tools.every((tool) => isRenToolEnabled(policy, tool.name)) ? tools : [];
      return [
        ...(isOn("visuals") ? allowed(visualTools) : []),
        ...allowed(prWatch.tools),
        ...sidebarTools,
      ];
    },
  };
}
