import type { Logger } from "pino";
import type { AgentRunController, StartAgentRunOptions } from "../agent/agent-prompt.js";

export function captureSupersededRequests(
  agentManager: AgentRunController,
  agentId: string,
  options: StartAgentRunOptions | undefined,
  logger: Logger,
): () => Promise<void> {
  const requestIds =
    options?.clearPendingPermissions && options.activeTurnBehavior === "steer"
      ? [...(agentManager.getAgent(agentId)?.pendingPermissions.keys() ?? [])]
      : [];
  return async () => {
    for (const requestId of requestIds) {
      if (!agentManager.getAgent(agentId)?.pendingPermissions.has(requestId)) continue;
      try {
        await agentManager.respondToPermission(agentId, requestId, {
          behavior: "deny",
          message: "The user answered with a message instead of approving. Their message follows.",
        });
      } catch (error) {
        logger.warn({ err: error, agentId, requestId }, "Could not deny a superseded request");
      }
    }
  };
}
