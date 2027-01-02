import { getErrorMessage } from "@ren/protocol/error-utils";
import type {
  ProviderSubagentsListRunningRequest,
  ProviderSubagentsListRunningResponse,
  RunningProviderSubagentsEntry,
} from "@ren/protocol/messages";

export async function answerRunningProviderSubagents(
  { requestId }: ProviderSubagentsListRunningRequest,
  read: () => Promise<RunningProviderSubagentsEntry[]>,
): Promise<ProviderSubagentsListRunningResponse> {
  const type = "agent.provider_subagents.list_running.response";
  try {
    return { type, payload: { requestId, running: await read(), error: null } };
  } catch (error) {
    return { type, payload: { requestId, running: [], error: getErrorMessage(error) } };
  }
}
