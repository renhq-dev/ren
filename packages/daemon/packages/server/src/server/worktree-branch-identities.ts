import type { Logger } from "pino";
import { pinRenWorktreeBranchIdentityIfMissing } from "../utils/worktree-metadata.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

// COMPAT(worktree-branch-identity): added in v0.4.0 on 2026-08-15; remove after
// 2027-02-15. Older worktrees did not pin branch-off/check-out branch identity.
// Seed it from the registry value clients already display, never from live Git.
export async function pinWorktreeBranchIdentities(options: {
  workspaceRegistry: Pick<WorkspaceRegistry, "listActive">;
  logger: Logger;
}): Promise<void> {
  for (const workspace of await options.workspaceRegistry.listActive()) {
    if (!workspace.isRenOwnedWorktree || !workspace.worktreeRoot || !workspace.branch) {
      continue;
    }
    try {
      await pinRenWorktreeBranchIdentityIfMissing(workspace.worktreeRoot, workspace.branch);
    } catch (error) {
      options.logger.warn(
        { err: error, workspaceId: workspace.workspaceId },
        "Failed to pin legacy worktree branch identity; PR association remains disabled",
      );
    }
  }
}
