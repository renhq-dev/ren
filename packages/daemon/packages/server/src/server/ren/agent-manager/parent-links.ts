import { getParentAgentIdFromLabels } from "@ren/protocol/agent-labels";
import type { AgentManagerOptions, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";

export async function clearParentWorkspaceLinks(
  agentId: string,
  agents: ReadonlyMap<string, ManagedAgent>,
  registry: AgentStorage,
  clear: AgentManagerOptions["clearWorkspaceParentLinks"],
): Promise<void> {
  if (!clear) return;
  const find = async (id: string) => agents.get(id) ?? (await registry.get(id));
  const agent = await find(agentId);
  if (!agent?.workspaceId) return;
  const parentAgentId = getParentAgentIdFromLabels(agent.labels);
  const parent = parentAgentId ? await find(parentAgentId) : null;
  await clear({
    workspaceId: agent.workspaceId,
    agentId,
    parentWorkspaceId: parent?.workspaceId ?? null,
  });
}
