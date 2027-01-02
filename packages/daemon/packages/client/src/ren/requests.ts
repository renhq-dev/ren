import type {
  AgentPromptsRequest,
  AgentPromptsResponse,
  PathInspectResponse,
  ProjectDefaultBaseBranchSetResponse,
  ProviderSubagentsListBatchEntry,
  ProviderSubagentsListBatchResponse,
  ProviderSubagentsListRunningResponse,
  RunningProviderSubagentsEntry,
} from "@ren/protocol/messages";

type Send<Type extends string, Payload> = (params: {
  requestId?: string;
  timeout?: number;
  message: { type: Type } & Record<string, unknown>;
}) => Promise<Payload>;

export type FetchAgentPromptsOptions = Omit<AgentPromptsRequest, "type" | "requestId">;

export async function fetchAgentPrompts(
  send: Send<"agent.timeline.prompts.request", AgentPromptsResponse["payload"]>,
  options: FetchAgentPromptsOptions,
) {
  const { page, error } = await send({
    message: { type: "agent.timeline.prompts.request", ...options },
  });
  if (!page) throw new Error(error ?? "Prompt history unavailable");
  return page;
}

export async function listRunningProviderSubagents(
  send: Send<
    "agent.provider_subagents.list_running.request",
    ProviderSubagentsListRunningResponse["payload"]
  >,
  options?: { requestId?: string; timeout?: number },
): Promise<RunningProviderSubagentsEntry[]> {
  const { running, error } = await send({
    ...(options?.requestId !== undefined ? { requestId: options.requestId } : {}),
    ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    message: { type: "agent.provider_subagents.list_running.request" },
  });
  if (error !== null) throw new Error(error);
  return running;
}

export async function listProviderSubagentsBatch(
  send: Send<
    "agent.provider_subagents.list_batch.request",
    ProviderSubagentsListBatchResponse["payload"]
  >,
  parentAgentIds: readonly string[],
  options?: { requestId?: string; timeout?: number },
): Promise<ProviderSubagentsListBatchEntry[]> {
  const unique = [...new Set(parentAgentIds)];
  if (unique.length === 0) return [];
  const entries: ProviderSubagentsListBatchEntry[] = [];
  for (let offset = 0; offset < unique.length; offset += 1000) {
    const chunk = unique.slice(offset, offset + 1000);
    const { byParent, error } = await send({
      ...(offset === 0 && options?.requestId !== undefined ? { requestId: options.requestId } : {}),
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
      message: { type: "agent.provider_subagents.list_batch.request", parentAgentIds: chunk },
    });
    if (error !== null) throw new Error(error);
    entries.push(...byParent);
  }
  return entries;
}

export type PathInspection = Omit<PathInspectResponse["payload"], "requestId" | "error">;

export async function inspectPath(
  send: Send<"path.inspect.request", PathInspectResponse["payload"]>,
  path: string,
  requestId?: string,
): Promise<PathInspection> {
  const payload = await send({
    ...(requestId !== undefined ? { requestId } : {}),
    message: { type: "path.inspect.request", path },
  });
  const { requestId: _requestId, error, ...inspection } = payload;
  if (error !== null) throw new Error(error);
  return inspection;
}

export async function setProjectDefaultBaseBranch(
  send: Send<
    "project.default_base_branch.set.request",
    ProjectDefaultBaseBranchSetResponse["payload"]
  >,
  projectId: string,
  defaultBaseBranch: string | null,
  requestId?: string,
): Promise<Pick<ProjectDefaultBaseBranchSetResponse["payload"], "defaultBaseBranch">> {
  const payload = await send({
    ...(requestId !== undefined ? { requestId } : {}),
    message: { type: "project.default_base_branch.set.request", projectId, defaultBaseBranch },
  });
  if (!payload.accepted) {
    throw new Error(payload.error ?? "setProjectDefaultBaseBranch rejected");
  }
  return { defaultBaseBranch: payload.defaultBaseBranch };
}
