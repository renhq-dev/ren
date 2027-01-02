import type { DaemonCaller } from "../authorization/index.js";
import type { Logger } from "pino";
import { getParentAddressFromLabels } from "@ren/protocol/agent-labels";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import type { WorkspaceRegistry } from "../workspace-registry.js";

export async function removeEmptyBackgroundDirectoryWorkspace({
  workspaceId,
  agentManager,
  agentStorage,
  workspaceRegistry,
}: {
  workspaceId: string;
  agentManager: Pick<AgentManager, "listAgents">;
  agentStorage: Pick<AgentStorage, "listHeadsByWorkspaces">;
  workspaceRegistry: Pick<WorkspaceRegistry, "get" | "remove">;
}): Promise<boolean> {
  const workspace = await workspaceRegistry.get(workspaceId);
  if (
    !workspace ||
    workspace.archivedAt ||
    !workspace.background ||
    workspace.kind !== "directory"
  ) {
    return false;
  }
  const hasLiveAgent = agentManager
    .listAgents({ includeInternal: true })
    .some((agent) => agent.workspaceId === workspaceId);
  if (hasLiveAgent) return false;
  const storedHeads = await agentStorage.listHeadsByWorkspaces([workspaceId]);
  if (storedHeads.length > 0) return false;
  await workspaceRegistry.remove(workspaceId);
  return true;
}

export async function cleanupOrphanedBackgroundWorkspaces({
  workspaceRegistry,
  agentStorage,
  logger,
}: {
  workspaceRegistry: Pick<WorkspaceRegistry, "listActive" | "remove">;
  agentStorage: Pick<AgentStorage, "listHeadsByWorkspaces">;
  logger: Logger;
}): Promise<string[]> {
  const active = await workspaceRegistry.listActive();
  const candidates = active.filter(
    (workspace) => !workspace.archivedAt && workspace.background && workspace.kind === "directory",
  );
  if (candidates.length === 0) return [];
  const heads = await agentStorage.listHeadsByWorkspaces(
    candidates.map((workspace) => workspace.workspaceId),
  );
  const occupiedWorkspaceIds = new Set(
    heads.map((head) => head.workspaceId).filter((id): id is string => Boolean(id)),
  );
  const removed: string[] = [];
  for (const workspace of candidates) {
    if (occupiedWorkspaceIds.has(workspace.workspaceId)) continue;
    await workspaceRegistry.remove(workspace.workspaceId);
    removed.push(workspace.workspaceId);
  }
  if (removed.length > 0) {
    logger.info(
      { removedCount: removed.length },
      "Removed orphaned empty background directory workspaces on startup",
    );
  }
  return removed;
}

export async function deleteAgentCommand(
  {
    agentManager,
    agentStorage,
    workspaceRegistry,
    logger,
  }: {
    agentManager: AgentManager;
    agentStorage: AgentStorage;
    workspaceRegistry?: Pick<WorkspaceRegistry, "get" | "remove">;
    logger: Logger;
  },
  agentId: string,
  caller?: DaemonCaller,
): Promise<void> {
  const knownAgent = agentManager.getAgent(agentId) ?? (await agentStorage.get(agentId));
  const preClosure = agentManager.capturePreClosureActiveState(agentId);
  const releaseTeardownGuard = agentManager.beginAgentArchive(agentId);
  agentStorage.beginDelete(agentId);
  try {
    try {
      await agentManager.closeAgent(agentId, caller ? { caller } : undefined);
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
      if (workspaceRegistry && knownAgent.workspaceId) {
        await removeEmptyBackgroundDirectoryWorkspace({
          workspaceId: knownAgent.workspaceId,
          agentManager,
          agentStorage,
          workspaceRegistry,
        }).catch((error: unknown) => {
          logger.warn(
            { err: error, agentId, workspaceId: knownAgent.workspaceId },
            "Failed to clean up empty background directory workspace after agent delete",
          );
        });
      }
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
  const { record, live, previousParentAgentId, previousParentServerId } =
    await dependencies.agentManager.detachAgent(agentId);
  const workspaceIds = new Set<string>();
  if (!live) await dependencies.publishStoredRecord(record);
  if (record.workspaceId) workspaceIds.add(record.workspaceId);
  const parentServerId = previousParentServerId?.trim();
  if (
    previousParentAgentId &&
    (!parentServerId || parentServerId === dependencies.agentManager.serverId)
  ) {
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
    const source =
      agentManager.getAgent(currentAgentId) ?? (await agentStorage.get(currentAgentId));
    if (!source || ("archivedAt" in source && source.archivedAt)) return null;
    const parent = getParentAddressFromLabels(source.labels, agentManager.serverId);
    if (!parent) return source.workspaceId ?? null;
    if (parent.serverId !== agentManager.serverId) return null;
    currentAgentId = parent.agentId;
  }
  return null;
}
