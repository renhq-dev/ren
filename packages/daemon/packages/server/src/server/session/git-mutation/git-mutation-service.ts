import type pino from "pino";
import { type GitMutationRefreshReason } from "../../../utils/checkout-git.js";
import type { WorkspaceGitService } from "../../workspace-git-service.js";

/**
 * Forces a workspace snapshot refresh after a Git mutation, so the workspace-creation and
 * auto-naming paths all report their changes through one module.
 */
export interface GitMutationService {
  notifyGitMutation(cwd: string, reason: GitMutationRefreshReason): Promise<void>;
}

type GitMutationGitSource = Pick<WorkspaceGitService, "getSnapshot">;

export function createGitMutationService(deps: {
  workspaceGitService: GitMutationGitSource;
  logger: pino.Logger;
  onGitMutation?: (cwd: string) => void;
}): GitMutationService {
  const { workspaceGitService, logger, onGitMutation } = deps;

  async function notifyGitMutation(cwd: string, reason: GitMutationRefreshReason): Promise<void> {
    onGitMutation?.(cwd);
    try {
      await workspaceGitService.getSnapshot(cwd, { force: true, reason });
    } catch (error) {
      logger.warn(
        { err: error, cwd, reason },
        "Failed to force-refresh workspace git snapshot after mutation",
      );
    }
  }

  return {
    notifyGitMutation,
  };
}
