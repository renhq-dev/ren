import { AUTO_MODEL_PLUGIN_ID, THREAD_TITLES_PLUGIN_ID } from "@ren/protocol/ren/auto-model";
import type { RenConfig, RenFeature } from "@ren/protocol/ren/config";
import { CREDENTIALS_PLUGIN_ID } from "@ren/protocol/ren/credentials";
import { HOST_UPDATE_PLUGIN_ID } from "@ren/protocol/ren/host-update";
import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { SWARM_PLUGIN_ID } from "@ren/protocol/ren/swarm";
import { WORKFLOWS_PLUGIN_ID } from "@ren/protocol/ren/workflows";
import { PR_WATCH_PLUGIN_ID } from "@ren/protocol/ren/pr-watch";
import { PROMPT_PREDICTIONS_PLUGIN_ID } from "@ren/protocol/ren/prompt-predictions";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { SKILLS_PLUGIN_ID } from "@ren/protocol/ren/skills";
import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";
import { isRenToolEnabled } from "../agent/ren-tool-policy.js";
import type { NativePlugin } from "../plugins/native-plugin.js";
import { contributeAutoModel } from "./auto-rpc.js";
import { NATIVE_REN_PLUGIN_IDS, resolveRenConfig, type NativeRenPluginId } from "./config.js";
import { contributeCredentials } from "./credentials/contribute.js";
import { launchCredentials, type LaunchCredentialSource } from "./credentials/launch.js";
import { admissionGuard, contributeHostUpdate, type UpdateHost } from "./host-update/index.js";
import { contributeInstructions } from "./instructions/contribute.js";
import { createPrWatch, type PrWatchHost } from "./pr-watch/contribute.js";
import { createPromptPredictions } from "./prompt-predictions/contribute.js";
import { createSidebarDelegation } from "./sidebar/delegation.js";
import { renStateDir } from "./state-dir.js";
import { contributeSidebar } from "./sidebar/contribute.js";
import { createSidebarStore, defaultStateFile } from "./sidebar/store.js";
import { createSidebarTools } from "./sidebar/tools.js";
import { contributeSkills, type SkillsHost } from "./skills/contribute.js";
import { createThreadTitles } from "./thread-titles/contribute.js";
import type { RenTool } from "./tools.js";
import { createVisualTools } from "./visuals/tools.js";
import { resolveVisualsDirForHome } from "./state-gc.js";
import { createLimitSkips } from "./warm-helper/limits.js";
import type { SwarmPruneCandidate, SwarmPruneOptions, SwarmPruneResult } from "./swarm/store.js";
import type {
  ArchivedOriginLookup,
  WorkflowHistoryPruneResult,
  WorkflowPruneOptions,
  WorkflowStore,
} from "./workflows/store.js";
import type { SwarmActivityHost } from "./swarm/attention.js";
import { createSwarm } from "./swarm/contribute.js";
import { createWorkflows } from "./workflows/contribute.js";
import type { RoutedHost } from "./remote-runs.js";

export interface RenHost extends PrWatchHost, SkillsHost, RoutedHost, SwarmActivityHost {
  config(): RenConfig | undefined;
  isBackground(threadId: string): boolean;
  renameThread(threadId: string, title: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  detachThread(threadId: string): Promise<void>;
}

export interface RenFeatures {
  sidebar: ReturnType<typeof createSidebarDelegation>;
  plugins: readonly NativePlugin[];
  launchCredentials: LaunchCredentialSource;
  prWatchesRestored(): Promise<void>;
  isWorkflowWorker(agentId: string): boolean;
  pruneSwarms(
    canPruneRun: (run: SwarmPruneCandidate) => boolean,
    options?: SwarmPruneOptions,
  ): SwarmPruneResult | null;
  workflowFiles: WorkflowStore["fileReferences"];
  pruneWorkflows(
    findArchivedOrigins: ArchivedOriginLookup,
    options?: WorkflowPruneOptions,
  ): WorkflowHistoryPruneResult | null;
  tools(caller: {
    agentId: string | undefined;
    policy: ProviderRenToolsPolicy | undefined;
  }): RenTool[];
}

export function createRenFeatures(host: RenHost, update: UpdateHost): RenFeatures {
  const isOn = (feature: RenFeature) => resolveRenConfig(host.config())[feature].enabled;
  const limits = createLimitSkips();
  const admit = admissionGuard(update.home);
  const swarm = createSwarm(host, admit);
  const workflows = createWorkflows(host, admit);
  const prWatch = createPrWatch(host);
  const visualTools = createVisualTools({
    dir: () => resolveVisualsDirForHome(update.home),
  });
  const sidebar = createSidebarStore(defaultStateFile());
  const delegation = createSidebarDelegation(sidebar, renStateDir(), (threadId) =>
    host.detachThread(threadId),
  );
  const sidebarTools = createSidebarTools(delegation.run);

  const pluginsById = {
    [HOST_UPDATE_PLUGIN_ID]: {
      contribute: contributeHostUpdate(update, workflows.activeCount, swarm.activeCount),
    },
    [CREDENTIALS_PLUGIN_ID]: { contribute: contributeCredentials },
    [INSTRUCTIONS_PLUGIN_ID]: {
      contribute: contributeInstructions({
        providers: () => host.providers(),
        isVisualsEnabled: () => isOn("visuals"),
      }),
    },
    [SWARM_PLUGIN_ID]: { contribute: swarm.contribute },
    [WORKFLOWS_PLUGIN_ID]: { contribute: workflows.contribute },
    [PR_WATCH_PLUGIN_ID]: { contribute: prWatch.contribute },
    [SIDEBAR_PLUGIN_ID]: { contribute: contributeSidebar(sidebar, delegation) },
    [SKILLS_PLUGIN_ID]: { contribute: contributeSkills(host) },
    [AUTO_MODEL_PLUGIN_ID]: { contribute: contributeAutoModel(limits) },
    [THREAD_TITLES_PLUGIN_ID]: {
      contribute: createThreadTitles(host, limits),
      isEnabled: () => isOn("threadTitles"),
    },
    [PROMPT_PREDICTIONS_PLUGIN_ID]: {
      contribute: createPromptPredictions(host, limits),
      isEnabled: () => isOn("promptPredictions"),
    },
  } satisfies Record<NativeRenPluginId, Omit<NativePlugin, "id">>;

  return {
    sidebar: delegation,
    launchCredentials,
    prWatchesRestored: () => prWatch.restored(),
    plugins: NATIVE_REN_PLUGIN_IDS.map((id) => ({ id, ...pluginsById[id] })),
    isWorkflowWorker: (id) => workflows.workerTools(id) !== undefined,
    pruneSwarms: (isOriginArchivedBefore, options) =>
      swarm.pruneArtifacts(isOriginArchivedBefore, options),
    workflowFiles: workflows.fileReferences,
    pruneWorkflows: (findArchivedOrigins, options) =>
      workflows.pruneHistory(findArchivedOrigins, options),
    tools({ agentId, policy }) {
      const worker = agentId ? workflows.workerTools(agentId) : undefined;
      if (worker) return worker;
      const peer = agentId && swarm.isPeer(agentId);
      const swarmTools = (peer ? swarm.peerTools : swarm.tools).filter((tool) =>
        isRenToolEnabled(policy, tool.name),
      );
      if (agentId && host.isBackground(agentId)) return peer ? swarmTools : [];
      const allowed = (tools: RenTool[]) =>
        tools.every((tool) => isRenToolEnabled(policy, tool.name)) ? tools : [];
      return [
        ...(isOn("visuals") ? allowed(visualTools) : []),
        ...allowed(prWatch.tools),
        ...swarmTools,
        ...workflows.tools.filter((tool) => isRenToolEnabled(policy, tool.name)),
        ...sidebarTools,
      ];
    },
  };
}
