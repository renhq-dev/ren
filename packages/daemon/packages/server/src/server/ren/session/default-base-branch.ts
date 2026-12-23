import type { Logger } from "pino";
import { getErrorMessageOr } from "@ren/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type { ProjectUpdate } from "../../workspace-reconciliation-service.js";
import type { ProjectRegistry } from "../../workspace-registry.js";

export async function setProjectDefaultBaseBranch(
  request: Extract<SessionInboundMessage, { type: "project.default_base_branch.set.request" }>,
  host: {
    projectRegistry: Pick<ProjectRegistry, "update">;
    logger: Logger;
    emit(message: SessionOutboundMessage): void;
    emitProjectUpdate(update: ProjectUpdate): Promise<void>;
  },
): Promise<void> {
  const { projectId, requestId } = request;
  const defaultBaseBranch = request.defaultBaseBranch?.trim() || null;
  try {
    const updated = await host.projectRegistry.update(projectId, (project) => ({
      ...project,
      defaultBaseBranch,
      updatedAt: new Date().toISOString(),
    }));
    if (!updated) throw new Error("Project not found");
    host.emit({
      type: "project.default_base_branch.set.response",
      payload: { requestId, projectId, accepted: true, defaultBaseBranch, error: null },
    });
    await host.emitProjectUpdate({ kind: "upsert", project: updated });
  } catch (error) {
    host.logger.error(
      { err: error, projectId, requestId },
      "Failed to set the project's default base branch",
    );
    host.emit({
      type: "project.default_base_branch.set.response",
      payload: {
        requestId,
        projectId,
        accepted: false,
        defaultBaseBranch: null,
        error: getErrorMessageOr(error, "Failed to set the default base branch"),
      },
    });
  }
}
