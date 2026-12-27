import { getErrorMessage } from "@ren/protocol/error-utils";
import type {
  AgentPromptPage,
  AgentPromptsRequest,
  AgentPromptsResponse,
} from "@ren/protocol/messages";

export async function answerAgentPrompts(
  { requestId }: AgentPromptsRequest,
  read: () => Promise<AgentPromptPage>,
): Promise<AgentPromptsResponse> {
  const type = "agent.timeline.prompts.response";
  try {
    return { type, payload: { requestId, page: await read(), error: null } };
  } catch (error) {
    return { type, payload: { requestId, page: null, error: getErrorMessage(error) } };
  }
}
