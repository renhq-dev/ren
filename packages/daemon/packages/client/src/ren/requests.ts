import type {
  AgentPromptsRequest,
  AgentPromptsResponse,
  PathInspectResponse,
  ProjectDefaultBaseBranchSetResponse,
} from "@ren/protocol/messages";

type Send<Type extends string, Payload> = (params: {
  requestId?: string;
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
