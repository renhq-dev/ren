import { resolve } from "node:path";
import { areEquivalentPaths, createRealpathAwarePathMatcher } from "../../utils/path.js";
import type { ProjectConfigStore } from "../../utils/ren-config-file.js";
import type { DaemonCaller } from "../authorization/index.js";
import type {
  ImportWorkspaceInput,
  WorkspaceProvisioningService,
} from "../session/workspace-provisioning/workspace-provisioning-service.js";
import { findCheckoutWorkspace } from "../session/workspace-checkout/index.js";
import { resolveWorkspaceBackingPath } from "../workspace-archive-service.js";
import type { WorkspaceArchiveOperations } from "../workspace-archive-operations.js";
import type { WorkspaceGitService } from "../workspace-git-service.js";
import type {
  PersistedProjectRecord,
  PersistedWorkspaceRecord,
  ProjectRegistry,
  WorkspaceRegistry,
} from "../workspace-registry.js";

interface BaseBranchInput {
  sourceCwd: string;
  projectId?: string;
  repoRoot: string;
}

export interface RenProvisioning {
  findActiveWorkspaceForDirectory(
    cwd: string,
    projectId?: string,
  ): Promise<PersistedWorkspaceRecord | null>;
  resolveDefaultBaseBranch(input: BaseBranchInput): Promise<string | null>;
}

export interface RenProvisioningOptions {
  restoreArchivedWorkspace?: (workspaceId: string) => Promise<void>;
  projectConfigStore?: Pick<ProjectConfigStore, "read">;
}

export function createRenProvisioning(
  deps: RenProvisioningOptions & {
    workspaceRegistry: WorkspaceRegistry;
    projectRegistry: ProjectRegistry;
    findWorkspaceForDirectory(cwd: string): Promise<PersistedWorkspaceRecord | null>;
    openWorkspaceForDirectory(
      cwd: string,
    ): Promise<{ workspace: PersistedWorkspaceRecord; created: boolean }>;
    refreshWorkspaceRecord(workspace: PersistedWorkspaceRecord): Promise<PersistedWorkspaceRecord>;
  },
) {
  const { workspaceRegistry, projectRegistry } = deps;

  async function openImportWorkspace(
    input: ImportWorkspaceInput,
  ): Promise<{ workspace: PersistedWorkspaceRecord; created: boolean }> {
    const owner = input.archivedAgentWorkspaceId
      ? await workspaceRegistry.get(input.archivedAgentWorkspaceId)
      : null;
    const existing =
      owner && createRealpathAwarePathMatcher(owner.cwd)(input.cwd)
        ? owner
        : await deps.findWorkspaceForDirectory(resolve(input.cwd));
    if (existing?.archivedAt && deps.restoreArchivedWorkspace) {
      await deps.restoreArchivedWorkspace(existing.workspaceId);
      const restored = await workspaceRegistry.get(existing.workspaceId);
      if (!restored || restored.archivedAt) {
        throw new Error(`Workspace not found: ${existing.workspaceId}`);
      }
      return { workspace: restored, created: false };
    }
    return existing && existing === owner && !existing.archivedAt
      ? { workspace: await deps.refreshWorkspaceRecord(existing), created: false }
      : deps.openWorkspaceForDirectory(input.cwd);
  }

  async function findActiveWorkspaceForDirectory(
    cwd: string,
    projectId?: string,
  ): Promise<PersistedWorkspaceRecord | null> {
    const matchesCwd = createRealpathAwarePathMatcher(resolve(cwd));
    const existing = (await workspaceRegistry.listActive())
      .filter(
        (workspace) =>
          !workspace.background &&
          (projectId === undefined || workspace.projectId === projectId) &&
          matchesCwd(workspace.cwd),
      )
      .sort(
        (left, right) =>
          Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
          left.workspaceId.localeCompare(right.workspaceId),
      )
      .at(0);
    return existing ? deps.refreshWorkspaceRecord(existing) : null;
  }

  async function findSourceProject(input: BaseBranchInput): Promise<PersistedProjectRecord | null> {
    const workspaces = (await workspaceRegistry.listActive()).filter(
      (workspace) => !workspace.archivedAt,
    );
    const source =
      workspaces.find((workspace) => areEquivalentPaths(workspace.cwd, input.sourceCwd)) ??
      workspaces.find((workspace) => areEquivalentPaths(workspace.cwd, input.repoRoot));
    return source?.projectId ? projectRegistry.get(source.projectId) : null;
  }

  async function resolveDefaultBaseBranch(input: BaseBranchInput): Promise<string | null> {
    const project = input.projectId
      ? await projectRegistry.get(input.projectId)
      : ((await findSourceProject(input)) ??
        (await projectRegistry.list()).find(
          (candidate) =>
            !candidate.archivedAt && areEquivalentPaths(candidate.rootPath, input.repoRoot),
        ));
    if (project?.defaultBaseBranch) return project.defaultBaseBranch;
    if (!deps.projectConfigStore) return null;
    const config = await deps.projectConfigStore.read(project?.rootPath ?? input.repoRoot);
    return config.ok ? (config.config?.defaultBaseBranch ?? null) : null;
  }

  return { openImportWorkspace, findActiveWorkspaceForDirectory, resolveDefaultBaseBranch };
}

export async function reuseOrCreateDirectoryWorkspace(
  deps: {
    workspaceRegistry: WorkspaceRegistry;
    workspaceGitService: Pick<WorkspaceGitService, "getCheckout">;
    workspaceArchiveOperations: WorkspaceArchiveOperations;
    workspaceProvisioning: Pick<
      WorkspaceProvisioningService,
      "findActiveWorkspaceForDirectory" | "createWorkspaceForDirectory"
    >;
    renHome?: string;
    worktreesRoot?: string;
  },
  input: {
    cwd: string;
    projectId?: string;
    callerWorkspaceId?: string;
    caller?: DaemonCaller;
  },
): Promise<{ workspace: PersistedWorkspaceRecord; reused: boolean }> {
  if (input.callerWorkspaceId) {
    const callerWorkspace = await deps.workspaceRegistry.get(input.callerWorkspaceId);
    if (callerWorkspace?.background) {
      throw new Error("reuseExisting cannot be combined with title, metadata, or background");
    }
  }
  const normalizedCwd = resolve(input.cwd);
  const matchingWorkspace = await findCheckoutWorkspace(deps.workspaceRegistry, normalizedCwd);
  let checkoutPath = normalizedCwd;
  if (matchingWorkspace) {
    checkoutPath = await resolveWorkspaceBackingPath(
      {
        workspaceId: matchingWorkspace.workspaceId,
        cwd: matchingWorkspace.cwd,
        kind: matchingWorkspace.kind,
        worktreeRoot: matchingWorkspace.worktreeRoot,
        isRenOwnedWorktree: matchingWorkspace.isRenOwnedWorktree,
        mainRepoRoot: matchingWorkspace.mainRepoRoot,
        isRenOwnedDirectory: matchingWorkspace.isRenOwnedDirectory,
        ...(matchingWorkspace.worktreeManagerPluginId !== undefined
          ? { worktreeManagerPluginId: matchingWorkspace.worktreeManagerPluginId }
          : {}),
      },
      {
        ...(deps.renHome !== undefined ? { renHome: deps.renHome } : {}),
        ...(deps.worktreesRoot !== undefined ? { renWorktreesBaseRoot: deps.worktreesRoot } : {}),
      },
    );
  } else {
    const checkout = await deps.workspaceGitService.getCheckout(normalizedCwd);
    if (checkout.isGit && checkout.worktreeRoot) {
      checkoutPath = resolve(checkout.worktreeRoot);
    }
  }
  return deps.workspaceArchiveOperations.withCheckout(checkoutPath, async () => {
    const existing = await deps.workspaceProvisioning.findActiveWorkspaceForDirectory(
      normalizedCwd,
      input.projectId,
    );
    if (existing) return { workspace: existing, reused: true };
    const workspace = await deps.workspaceProvisioning.createWorkspaceForDirectory(
      normalizedCwd,
      null,
      input.projectId,
      {
        background: false,
        ...(input.callerWorkspaceId ? { callerWorkspaceId: input.callerWorkspaceId } : {}),
        ...(input.caller ? { caller: input.caller } : {}),
      },
    );
    return { workspace, reused: false };
  });
}
