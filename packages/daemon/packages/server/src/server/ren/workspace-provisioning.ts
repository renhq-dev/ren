import { resolve } from "node:path";
import { areEquivalentPaths, createRealpathAwarePathMatcher } from "../../utils/path.js";
import type { ProjectConfigStore } from "../../utils/ren-config-file.js";
import type { ImportWorkspaceInput } from "../session/workspace-provisioning/workspace-provisioning-service.js";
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
