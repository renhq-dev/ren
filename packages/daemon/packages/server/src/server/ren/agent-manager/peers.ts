import type { AgentSubscriptionTarget } from "@ren/protocol/messages";
import type { AgentStorage } from "../../agent/agent-storage.js";

export interface AwaitedAgent {
  agentId: string;
  serverId?: string;
}

export function toPeers(
  agents: readonly AwaitedAgent[] | undefined,
  registry: Pick<AgentStorage, "cachedTitle"> | undefined,
): AgentSubscriptionTarget[] {
  return (agents ?? []).map(({ agentId, serverId }) => ({
    agentId,
    title: serverId ? null : (registry?.cachedTitle(agentId) ?? null),
    ...(serverId ? { serverId } : {}),
  }));
}
