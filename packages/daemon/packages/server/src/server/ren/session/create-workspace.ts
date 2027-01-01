import { resolve } from "node:path";
import { BranchAlreadyCheckedOutError } from "../../../utils/worktree.js";
import { getRealpathAwareRelativePath } from "../../../utils/path.js";
import type { SessionInboundMessage } from "../../messages.js";
import type { WorkspaceProvisioningService } from "../../session/workspace-provisioning/workspace-provisioning-service.js";
import type { WorkspaceGitService } from "../../workspace-git-service.js";
import type { WorktreeWorkspaceSource } from "../../workspace-source.js";
import type { PersistedWorkspaceRecord } from "../../workspace-registry.js";

type WorkspaceCreateRequest = Extract<SessionInboundMessage, { type: "workspace.create.request" }>;

export async function findRequestedWorkspace(
  request: WorkspaceCreateRequest,
  background: boolean | undefined,
  directory: { cwd: string; projectId: string | undefined },
  provisioning: Pick<WorkspaceProvisioningService, "findActiveWorkspaceForDirectory">,
): Promise<PersistedWorkspaceRecord | null> {
  const explicitReuse =
    request.source.kind === "directory" ? request.source.reuseExisting : undefined;
  if (explicitReuse === false) return null;
  if (explicitReuse === true) {
    if (
      Boolean(request.title?.trim()) ||
      request.metadata !== undefined ||
      request.workspaceId !== undefined ||
      background === true
    ) {
      throw new Error(
        "reuseExisting cannot be combined with title, metadata, workspaceId, or background",
      );
    }
    return provisioning.findActiveWorkspaceForDirectory(directory.cwd, directory.projectId);
  }
  const asksForItsOwn =
    Boolean(request.title?.trim()) ||
    request.firstAgentContext !== undefined ||
    request.agent !== undefined ||
    request.metadata !== undefined ||
    request.workspaceId !== undefined ||
    background === true;
  if (asksForItsOwn) return null;
  return provisioning.findActiveWorkspaceForDirectory(directory.cwd, directory.projectId);
}

export async function requestCheckedOutBranch(
  error: unknown,
  request: WorkspaceCreateRequest,
  host: {
    git: Pick<WorkspaceGitService, "getCheckout">;
    isDirectory(path: string): Promise<boolean>;
    resolveIntent(request: WorkspaceCreateRequest): Promise<{ background?: boolean }>;
    resolveSourceCwd(source: WorktreeWorkspaceSource): Promise<string>;
  },
): Promise<WorkspaceCreateRequest> {
  const { source } = request;
  if (!(error instanceof BranchAlreadyCheckedOutError) || source.kind !== "worktree") throw error;
  if ((await host.resolveIntent(request)).background) throw error;
  const sourceCwd = await host.resolveSourceCwd({
    ...(source.cwd !== undefined ? { cwd: source.cwd } : {}),
    ...(source.projectId !== undefined ? { projectId: source.projectId } : {}),
  });
  const { worktreeRoot } = await host.git.getCheckout(sourceCwd);
  const within = worktreeRoot ? getRealpathAwareRelativePath(worktreeRoot, sourceCwd) : null;
  const candidates = within ? [resolve(error.checkoutPath, within)] : [];
  for (const path of [...candidates, error.checkoutPath]) {
    if (await host.isDirectory(path).catch(() => false)) {
      return { ...request, source: { kind: "directory", path, projectId: source.projectId } };
    }
  }
  throw error;
}
