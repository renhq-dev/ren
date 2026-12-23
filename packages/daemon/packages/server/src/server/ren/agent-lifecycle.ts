import type { Logger } from "pino";
import { getParentAgentIdFromLabels } from "@ren/protocol/agent-labels";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import { detachAgentCommand } from "../agent/lifecycle-command.js";

export async function deleteAgentCommand(
  {
    agentManager,
    agentStorage,
    logger,
  }: { agentManager: AgentManager; agentStorage: AgentStorage; logger: Logger },
  agentId: string,
): Promise<void> {
  const knownAgent = agentManager.getAgent(agentId) ?? (await agentStorage.get(agentId));
  const preClosure = agentManager.capturePreClosureActiveState(agentId);
  const releaseTeardownGuard = agentManager.beginAgentArchive(agentId);
  agentStorage.beginDelete(agentId);
  try {
    try {
      await agentManager.closeAgent(agentId);
    } catch (error) {
      logger.warn({ err: error, agentId }, `Failed to close agent ${agentId} during delete`);
    }
    await agentManager.flush();
    try {
      await agentManager.deleteAgentState(agentId);
    } catch (error) {
      agentStorage.abandonDelete(agentId);
      throw error;
    }
    await agentStorage.remove(agentId);
    if (knownAgent) {
      const title =
        "lifecycle" in knownAgent ? (knownAgent.config.title ?? null) : (knownAgent.title ?? null);
      await agentManager.notifyAgentRemoved(
        {
          id: knownAgent.id,
          workspaceId: knownAgent.workspaceId,
          internal: knownAgent.internal,
          title,
        },
        preClosure,
      );
    }
  } finally {
    releaseTeardownGuard();
  }
}

interface DetachDependencies {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  publishStoredRecord(record: StoredAgentRecord): Promise<unknown>;
  publishWorkspaceUpdates(workspaceIds: Iterable<string>): Promise<void>;
}

export async function detachAgentAndPublish(
  dependencies: DetachDependencies,
  agentId: string,
): Promise<void> {
  const { record, live, previousParentAgentId } = await detachAgentCommand(dependencies, agentId);
  const workspaceIds = new Set<string>();
  if (!live) await dependencies.publishStoredRecord(record);
  if (record.workspaceId) workspaceIds.add(record.workspaceId);
  if (previousParentAgentId) {
    const rootWorkspaceId = await resolveDelegationRootWorkspaceId(
      dependencies,
      previousParentAgentId,
    );
    if (rootWorkspaceId) workspaceIds.add(rootWorkspaceId);
  }
  await dependencies.publishWorkspaceUpdates(workspaceIds);
}

async function resolveDelegationRootWorkspaceId(
  { agentManager, agentStorage }: DetachDependencies,
  agentId: string,
): Promise<string | null> {
  const seen = new Set<string>();
  let currentAgentId = agentId;
  while (!seen.has(currentAgentId)) {
    seen.add(currentAgentId);
    const source = agentManager.getAgent(currentAgentId) ?? (await agentStorage.get(currentAgentId));
    if (!source || ("archivedAt" in source && source.archivedAt)) return null;
    const parentAgentId = getParentAgentIdFromLabels(source.labels);
    if (!parentAgentId) return source.workspaceId ?? null;
    currentAgentId = parentAgentId;
  }
  return null;
}
