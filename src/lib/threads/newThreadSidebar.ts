import type { RenWorkspace } from "@ren/client";
import {
  newThreadLocationKind,
  parseRepoRemote,
  resolveThreadLocation,
  type ThreadLocationInfo,
} from "../locations/location";
import { isLocationValid, type NewThreadCatalog } from "../locations/locationCatalog";
import { resolvePendingLocation } from "./pendingThreads";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { SidebarNode } from "../sidebar/sidebar";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";

export const DRAFT_DETAILS_EMPTY = "Choose a location to see its details";

const RECENT_THREAD_LIMIT = 5;

export interface DraftWorktreeBase {
  label: "Base branch" | "Branch" | "Pull request";
  value: string;
}

export interface DraftDetails {
  location: ThreadLocationInfo;
  locationRecord: RenWorkspace | null;
  projectId: string | null;
  projectLabel: string;
  worktreeBase: DraftWorktreeBase | null;
}

export function draftWorktreeBase(options: NewWorktreeOptions | null): DraftWorktreeBase {
  if (options?.mode === "checkout-branch") return { label: "Branch", value: options.branch };
  if (options?.mode === "checkout-pr")
    return { label: "Pull request", value: `#${options.prNumber}` };
  return { label: "Base branch", value: options?.baseBranch || "Default branch" };
}

function projectRemote(catalog: NewThreadCatalog, projectId: string | null) {
  const group = projectId ? catalog.activeGroups.find((g) => g.projectId === projectId) : undefined;
  for (const entry of group?.locations ?? []) {
    const remote = parseRepoRemote(entry.location.gitRuntime?.remoteUrl);
    if (remote) return remote;
  }
  return null;
}

export function resolveDraftDetails(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  worktreeOptions: NewWorktreeOptions | null,
): DraftDetails | null {
  if (!location || !isLocationValid(location, catalog)) return null;
  const { projectId, projectLabel } = resolvePendingLocation(location, catalog);
  const existingLocation =
    location.kind === "workspace"
      ? (catalog.locationById.get(location.workspaceId)?.location ?? null)
      : null;

  if (existingLocation) {
    const info = resolveThreadLocation(
      { cwd: existingLocation.workspaceDirectory ?? "" },
      existingLocation,
    );
    return (
      info && {
        location: info,
        locationRecord: existingLocation,
        projectId,
        projectLabel,
        worktreeBase: null,
      }
    );
  }

  const remote = projectRemote(catalog, projectId);
  const project = projectId ? catalog.projectById.get(projectId) : undefined;
  const repo = {
    rootPath: project?.rootPath ?? "",
    repoLabel: projectLabel,
    repoSlug: remote?.slug ?? null,
    repoUrl: remote?.url ?? null,
    repoHost: remote?.host ?? null,
  };

  if (location.kind === "worktree") {
    return {
      location: {
        ...repo,
        branch: null,
        kind: "worktree",
        pathLabel: "New worktree",
        isGit: true,
        isDirty: null,
        aheadCount: 0,
        behindCount: 0,
        diffStat: null,
        rawCwd: "",
      },
      locationRecord: null,
      projectId,
      projectLabel,
      worktreeBase: draftWorktreeBase(worktreeOptions),
    };
  }

  const info = resolveThreadLocation(
    { cwd: location.kind === "directory" ? location.directoryPath : "" },
    null,
  );
  if (!info) return null;
  return {
    location: {
      ...info,
      ...(project ? repo : {}),
      kind: newThreadLocationKind(location, catalog),
      isGit: Boolean(project?.isGit),
    },
    locationRecord: null,
    projectId,
    projectLabel,
    worktreeBase: null,
  };
}

export function selectRecentProjectThreads(
  projectId: string | null,
  nodes: Iterable<SidebarNode>,
  pendingThreadId: string | null = null,
  limit = RECENT_THREAD_LIMIT,
): SidebarNode[] {
  if (!projectId) return [];
  const recent: SidebarNode[] = [];
  for (const node of nodes) {
    if (node.thread.id === pendingThreadId) continue;
    if (node.parentId === null && node.location?.projectId === projectId) recent.push(node);
  }
  return recent
    .slice()
    .sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt))
    .slice(0, limit);
}
