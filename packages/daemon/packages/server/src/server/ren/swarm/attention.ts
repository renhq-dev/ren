import type { AgentSnapshotPayload } from "@ren/protocol/messages";
import type { SwarmPeer } from "@ren/protocol/ren/swarm";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";

export interface SwarmActivityHost {
  peerActivity(id: string): NonNullable<SwarmPeer["activity"]>;
  peerLastActivityAt?(id: string): string | undefined;
  onThreadStateChanged(listener: (id: string) => void): () => void;
  onThreadStopped?(listener: (id: string) => void): () => void;
  onWorkspaceBackingChanged?(listener: (workspaceId: string) => void): () => void;
}

export function swarmActivityHost(input: {
  agentManager(): AgentManager;
  agentStorage(): AgentStorage;
}): SwarmActivityHost {
  return {
    peerActivity(id) {
      const agent = input.agentManager().getAgent(id);
      const stored = agent ? undefined : input.agentStorage().peekSync(id);
      const attention = agent?.attention ?? stored;
      const reason = attention?.requiresAttention ? attention.attentionReason : null;
      const status = agent?.lifecycle ?? stored?.lastStatus;
      if (agent?.pendingPermissions.size || reason === "permission") return "needs_input";
      if (status === "error" || reason === "error" || stored?.lastError || stored?.archivedAt)
        return "failed";
      return status === "running" || status === "initializing" ? "working" : "idle";
    },
    peerLastActivityAt(id) {
      const agent = input.agentManager().getAgent(id);
      if (agent) return agent.updatedAt.toISOString();
      return input.agentStorage().peekSync(id)?.updatedAt;
    },
    onThreadStateChanged: (listener) =>
      input.agentManager().subscribe(
        (event) => {
          if (event.type === "agent_state") listener(event.agent.id);
          if (event.type === "stored_agent_updated") listener(event.record.id);
        },
        { replayState: false },
      ),
    onThreadStopped: (listener) => input.agentManager().onStop(listener),
  };
}

export function withBackgroundAttention(payload: AgentSnapshotPayload): AgentSnapshotPayload {
  const reason = payload.backgroundWork?.attentionReason;
  if (!reason || payload.pendingPermissions.length || payload.attentionReason === "permission")
    return payload;
  return { ...payload, requiresAttention: true, attentionReason: reason };
}
