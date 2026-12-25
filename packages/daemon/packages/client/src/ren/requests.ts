import type {
  PathInspectResponse,
  ProjectDefaultBaseBranchSetResponse,
} from "@ren/protocol/messages";

type Send<Type extends string, Payload> = (params: {
  requestId?: string;
  message: { type: Type } & Record<string, unknown>;
}) => Promise<Payload>;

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
): Promise<{ defaultBaseBranch: string | null }> {
  const payload = await send({
    ...(requestId !== undefined ? { requestId } : {}),
    message: { type: "project.default_base_branch.set.request", projectId, defaultBaseBranch },
  });
  if (!payload.accepted) {
    throw new Error(payload.error ?? "setProjectDefaultBaseBranch rejected");
  }
  return { defaultBaseBranch: payload.defaultBaseBranch };
}
