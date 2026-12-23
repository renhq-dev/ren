import type { Logger } from "pino";
import { ensureUnarchivedAgentLoaded } from "../../agent/agent-loading.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";

export async function loadForRewind(
  agentId: string,
  agentManager: AgentManager,
  agentStorage: AgentStorage,
  logger: Logger,
): Promise<void> {
  await ensureUnarchivedAgentLoaded(agentId, { agentManager, agentStorage, logger });
  await agentManager.waitForAgentClose(agentId);
}
