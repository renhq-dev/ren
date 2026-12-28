import { getParentAddressFromLabels } from "@ren/protocol/agent-labels";
import type { AgentManagerOptions, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";

export async function clearParentWorkspaceLinks(
  agentId: string,
  serverId: string,
  agents: ReadonlyMap<string, ManagedAgent>,
  registry: AgentStorage,
  clear: AgentManagerOptions["clearWorkspaceParentLinks"],
): Promise<void> {
  if (!clear) return;
  const find = async (id: string) => agents.get(id) ?? (await registry.get(id));
  const agent = await find(agentId);
  if (!agent?.workspaceId) return;
  const address = getParentAddressFromLabels(agent.labels, serverId);
  const parent = address?.serverId === serverId ? await find(address.agentId) : null;
  await clear({
    workspaceId: agent.workspaceId,
    agentId,
    parentWorkspaceId: parent?.workspaceId ?? null,
  });
}
