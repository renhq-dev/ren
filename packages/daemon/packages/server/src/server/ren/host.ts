import type { Logger } from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import { updateAgentCommand } from "../agent/lifecycle-command.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import { deleteAgentCommand, detachAgentAndPublish } from "./agent-lifecycle.js";
import { isRenToolEnabled } from "../agent/ren-tool-policy.js";
import { swarmActivityHost } from "./swarm/attention.js";
import type { RenHost } from "./features.js";
import type { WorkspaceRegistry } from "../workspace-registry.js";

export function createRenHost(input: {
  routing: RenHost["routing"];
  agentManager: () => AgentManager;
  agentStorage: () => AgentStorage;
  workspaceRegistry?: () => Pick<WorkspaceRegistry, "get" | "remove"> | null | undefined;
  daemonConfigStore: DaemonConfigStore;
  workflowWorkspace: RenHost["runWorkspace"];
  workflowProvider: RenHost["runProvider"];
  toolsEnabled(): boolean;
  builtInSkills: RenHost["builtInSkills"];
  logger: Logger;
  publishStoredRecord(record: StoredAgentRecord): Promise<unknown>;
  publishWorkspaceUpdates(workspaceIds: Iterable<string>): Promise<void>;
  onWorkspaceBackingChanged?: (listener: (workspaceId: string) => void) => () => void;
}): RenHost {
  const { daemonConfigStore, builtInSkills, logger } = input;
  const agents = () => ({
    agentManager: input.agentManager(),
    agentStorage: input.agentStorage(),
  });
  const canUseTools: RenHost["canUseTools"] = (provider, names) => {
    const providers = daemonConfigStore.get().providers;
    const settings: Partial<typeof providers> = providers;
    return (
      input.toolsEnabled() &&
      names.every((name) => isRenToolEnabled(settings[provider]?.renTools, name))
    );
  };
  return {
    ...swarmActivityHost(input),
    routing: input.routing,
    ...(input.onWorkspaceBackingChanged
      ? { onWorkspaceBackingChanged: input.onWorkspaceBackingChanged }
      : {}),
    config: () => daemonConfigStore.get().ren,
    builtInSkills,
    profiles: () => daemonConfigStore.get().agentProfiles ?? [],
    runWorkspace: input.workflowWorkspace,
    runProvider: input.workflowProvider,
    canUseTools,
    runOrigin: async (id) => {
      const agent = input.agentManager().getAgent(id) ?? (await input.agentStorage().get(id));
      if (!agent) throw new Error("Unknown workflow origin");
      const { config, runtimeInfo } = agent;
      return {
        cwd: agent.cwd,
        workspaceId: agent.workspaceId,
        denyTools: config?.toolPolicy?.unmatched === "deny",
        config: {
          provider: agent.provider,
          model: runtimeInfo?.model ?? config?.model ?? undefined,
          modeId: runtimeInfo?.modeId ?? config?.modeId ?? undefined,
          thinkingOptionId: runtimeInfo?.thinkingOptionId ?? config?.thinkingOptionId ?? undefined,
          options: config?.providerOptions ?? undefined,
          systemPrompt: config?.systemPrompt ?? undefined,
        },
      };
    },
    providers: () => daemonConfigStore.get().providers,
    isBackground: (threadId) => input.agentManager().isBackgroundAgent(threadId),
    threadCwd: (threadId) => input.agentManager().getAgent(threadId)?.cwd ?? null,
    isThreadActive: async (threadId) => {
      const record = await input.agentStorage().get(threadId);
      return record !== null && !record.archivedAt;
    },
    onThreadDeleted: (listener) =>
      input.agentManager().subscribe(
        (event) => {
          if (event.type === "agent_removed") listener(event.agentId);
        },
        { replayState: false, includeInternal: true },
      ),
    setBackgroundWork: (work) => input.agentManager().setDaemonBackgroundWork(work),
    removeBackgroundWork: (key) => input.agentManager().removeDaemonBackgroundWork(key),
    renameThread: async (threadId, title) => {
      await updateAgentCommand(agents(), { agentId: threadId, name: title });
    },
    deleteThread: (threadId) => {
      const workspaceRegistry = input.workspaceRegistry?.() ?? undefined;
      return deleteAgentCommand(
        { ...agents(), ...(workspaceRegistry ? { workspaceRegistry } : {}), logger },
        threadId,
      );
    },
    detachThread: (threadId) =>
      detachAgentAndPublish(
        {
          ...agents(),
          publishStoredRecord: (record) => input.publishStoredRecord(record),
          publishWorkspaceUpdates: (workspaceIds) => input.publishWorkspaceUpdates(workspaceIds),
        },
        threadId,
      ),
  };
}
