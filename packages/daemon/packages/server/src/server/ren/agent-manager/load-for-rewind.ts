import type { Logger } from "pino";
import { ensureAgentLoaded } from "../../agent/agent-loading.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";

export async function loadForRewind(
  agentId: string,
  agentManager: AgentManager,
  agentStorage: AgentStorage,
  logger: Logger,
): Promise<void> {
  const record = await agentStorage.get(agentId);
  if (!record) throw new Error(`Unknown agent '${agentId}'`);
  if (record.archivedAt) throw new Error(`Agent is archived: ${agentId}`);
  await ensureAgentLoaded(agentId, { agentManager, agentStorage, logger, purpose: "interactive" });
  if ((await agentStorage.get(agentId))?.archivedAt) {
    await agentManager.closeAgent(agentId);
    throw new Error(`Agent is archived: ${agentId}`);
  }
  await agentManager.waitForAgentClose(agentId);
}
