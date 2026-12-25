import type { Logger } from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import { updateAgentCommand } from "../agent/lifecycle-command.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import { deleteAgentCommand, detachAgentAndPublish } from "./agent-lifecycle.js";
import type { RenHost } from "./features.js";

export function createRenHost(input: {
  agentManager: () => AgentManager;
  agentStorage: () => AgentStorage;
  daemonConfigStore: DaemonConfigStore;
  builtInSkills: RenHost["builtInSkills"];
  logger: Logger;
  publishStoredRecord(record: StoredAgentRecord): Promise<unknown>;
  publishWorkspaceUpdates(workspaceIds: Iterable<string>): Promise<void>;
}): RenHost {
  const { daemonConfigStore, builtInSkills, logger } = input;
  const agents = () => ({
    agentManager: input.agentManager(),
    agentStorage: input.agentStorage(),
  });
  return {
    config: () => daemonConfigStore.get().ren,
    builtInSkills,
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
    deleteThread: (threadId) => deleteAgentCommand({ ...agents(), logger }, threadId),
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
