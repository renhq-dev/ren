import { getErrorMessage } from "@ren/protocol/error-utils";
import type {
  ProviderSubagentsListBatchEntry,
  ProviderSubagentsListBatchRequest,
  ProviderSubagentsListBatchResponse,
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

export async function answerProviderSubagentsBatch(
  { requestId }: ProviderSubagentsListBatchRequest,
  read: () => Promise<ProviderSubagentsListBatchEntry[]>,
): Promise<ProviderSubagentsListBatchResponse> {
  const type = "agent.provider_subagents.list_batch.response";
  try {
    return { type, payload: { requestId, byParent: await read(), error: null } };
  } catch (error) {
    return { type, payload: { requestId, byParent: [], error: getErrorMessage(error) } };
  }
}
