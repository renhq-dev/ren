import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "./workspace-registry.js";

export interface ClearWorkspaceParentLinksInput {
  workspaceId: string;
  agentId: string;
  /** The former parent's workspace, when this daemon knows it. */
  parentWorkspaceId: string | null;
}

function withoutParentLinks(
  workspace: PersistedWorkspaceRecord,
  input: ClearWorkspaceParentLinksInput,
): PersistedWorkspaceRecord {
  const { parentAgentId, ...metadata } = workspace.metadata;
  const { parentWorkspaceId, ...rest } = workspace;
  const clearsAgent = parentAgentId !== undefined && parentAgentId !== input.agentId;
  const clearsWorkspace =
    parentWorkspaceId !== undefined && parentWorkspaceId === input.parentWorkspaceId;
  if (!clearsAgent && !clearsWorkspace) return workspace;
  return {
    ...(clearsWorkspace ? rest : workspace),
    metadata: clearsAgent ? metadata : workspace.metadata,
    updatedAt: new Date().toISOString(),
  };
}

/** A workspace whose `parentAgentId` is the detached agent itself keeps it: that links its own children. */
export async function clearWorkspaceParentLinks(
  registry: Pick<WorkspaceRegistry, "get" | "update">,
  input: ClearWorkspaceParentLinksInput,
): Promise<void> {
  const workspace = await registry.get(input.workspaceId);
  if (!workspace || withoutParentLinks(workspace, input) === workspace) return;
  await registry.update(input.workspaceId, (current) => withoutParentLinks(current, input));
}
