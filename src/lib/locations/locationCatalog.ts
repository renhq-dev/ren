import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import { parseHostKey } from "../daemon/hostRef";
import { readParentThreadId } from "../daemon/threads";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatHomePath, normalizePosixPath } from "../links";
import type {
  NewThreadLocation,
  ProjectLocationMode,
  SidebarState,
} from "@ren/protocol/ren/sidebar";
import type { NewWorktreeOptions } from "./worktreeOptions";

export interface CatalogLocation {
  location: RenWorkspace;
  projectId: string;
  projectLabel: string;
  label: string;
  subtitle: string;
  latestAt: string;
  latestTitle: string;
  isWorktree: boolean;
}

export interface CatalogProject {
  projectId: string;
  label: string;
  rootPath: string;
  isGit: boolean;
  defaultBaseBranch: string | null;
}

interface CatalogProjectGroup extends Pick<CatalogProject, "projectId" | "label" | "isGit"> {
  locations: CatalogLocation[];
}

export interface NewThreadCatalog {
  hostId?: string | null;
  loaded?: boolean;
  retryProjects?: () => void;
  activeGroups: CatalogProjectGroup[];
  dormantProjects: CatalogProject[];
  onlyProject: CatalogProject | null;
  locationById: ReadonlyMap<string, CatalogLocation>;
  projectById: ReadonlyMap<string, CatalogProject>;
}

export function normalizeFsPath(raw: string | null | undefined): string {
  return normalizePosixPath(raw);
}

export function isSameOrDescendantPath(candidatePath: string, parentPath: string): boolean {
  const c = normalizeFsPath(candidatePath);
  const p = normalizeFsPath(parentPath);
  if (!c || !p) return false;
  if (c === p) return true;
  if (p === "/") return c.startsWith("/");
  return c.startsWith(`${p}/`);
}

export function shortDisplayPath(rawPath: string): string {
  return formatHomePath(normalizeFsPath(rawPath));
}

function resolveLocationBranchLabel(location: RenWorkspace, projectLabel: string): string {
  const branch = location.branch?.trim();
  if (branch) return branch;
  const title = (location as { title?: string | null }).title?.trim();
  if (title) return title;
  const name = location.name.trim();
  if (name && name.toLowerCase() !== projectLabel.toLowerCase()) return name;
  return location.workspaceKind === "worktree" ? "main" : projectLabel;
}

type ProjectLocation = RenWorkspace & { projectId: string };

function hasProject<T extends { projectId: string | null }>(
  location: T,
): location is T & { projectId: string } {
  return location.projectId !== null;
}

function isSubagentOnlyLocation(
  location: RenWorkspace,
  threadsAtLocation: readonly RenAgent[],
): boolean {
  if (threadsAtLocation.length === 0) return false;
  return threadsAtLocation.every((a) => readParentThreadId(a, location) !== null);
}

export function buildNewThreadCatalog(
  projects: readonly RenProject[],
  locations: readonly RenWorkspace[],
  threads: readonly RenAgent[],
  hostId?: string | null,
  loaded?: boolean,
): NewThreadCatalog {
  const visibleThreads = threads.filter((a) => !a.archivedAt);
  const threadsByLocation = new Map<string, RenAgent[]>();
  for (const a of visibleThreads) {
    if (!a.workspaceId) continue;
    const list = threadsByLocation.get(a.workspaceId);
    if (list) list.push(a);
    else threadsByLocation.set(a.workspaceId, [a]);
  }

  const worktreeDirsByOtherProject = locations
    .filter((w) => w.workspaceKind === "worktree" && Boolean(normalizeFsPath(w.workspaceDirectory)))
    .map((w) => ({ projectId: w.projectId, dir: normalizeFsPath(w.workspaceDirectory) }));

  const visibleLocations = locations.filter(
    (w): w is ProjectLocation =>
      hasProject(w) && !isSubagentOnlyLocation(w, threadsByLocation.get(w.id) ?? []),
  );

  const projectMap = new Map<string, CatalogProject>();
  for (const p of projects) {
    projectMap.set(p.projectId, {
      projectId: p.projectId,
      label: (p.projectDisplayName || p.projectRootPath.split("/").pop() || p.projectId).trim(),
      rootPath: normalizeFsPath(p.projectRootPath),
      isGit: p.projectKind === "git",
      defaultBaseBranch: p.projectDefaultBaseBranch ?? null,
    });
  }
  for (const w of visibleLocations) {
    if (!projectMap.has(w.projectId)) {
      projectMap.set(w.projectId, {
        projectId: w.projectId,
        label: (w.projectDisplayName || w.name || w.projectId).trim(),
        rootPath: normalizeFsPath(w.projectRootPath),
        isGit: w.projectKind === "git",
        defaultBaseBranch: null,
      });
    }
  }

  const isAliasOrNestedProject = (proj: CatalogProject): boolean => {
    if (!proj.rootPath) return false;
    return worktreeDirsByOtherProject.some(
      (entry) =>
        entry.projectId !== proj.projectId && isSameOrDescendantPath(proj.rootPath, entry.dir),
    );
  };

  const locationsByProject = new Map<string, CatalogLocation[]>();
  const locationById = new Map<string, CatalogLocation>();

  for (const w of visibleLocations) {
    const proj = projectMap.get(w.projectId);
    const projectLabel = proj?.label || w.projectDisplayName || w.name || w.projectId;
    const topLevelThreads = (threadsByLocation.get(w.id) ?? []).filter(
      (a) => readParentThreadId(a, w) === null,
    );
    let latestAt = (w as { createdAt?: string }).createdAt ?? "";
    let latestTitle = "";
    let latestThreadAt = "";
    for (const a of topLevelThreads) {
      const ts = a.updatedAt;
      if (ts > latestAt) latestAt = ts;
      const title = a.title?.trim();
      if (title && ts >= latestThreadAt) {
        latestThreadAt = ts;
        latestTitle = title;
      }
    }
    const locationLabel = resolveLocationBranchLabel(w, projectLabel);
    const entry: CatalogLocation = {
      location: w,
      projectId: w.projectId,
      projectLabel,
      label: locationLabel,
      subtitle: shortDisplayPath(w.workspaceDirectory || w.projectRootPath || ""),
      latestAt,
      latestTitle,
      isWorktree: w.workspaceKind === "worktree",
    };
    locationById.set(w.id, entry);
    const list = locationsByProject.get(w.projectId);
    if (list) list.push(entry);
    else locationsByProject.set(w.projectId, [entry]);
  }

  const activeGroups: CatalogProjectGroup[] = [];
  const dormantProjects: CatalogProject[] = [];

  const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  for (const proj of projectMap.values()) {
    const projectLocations = (locationsByProject.get(proj.projectId) ?? []).toSorted((a, b) => {
      if (a.latestAt !== b.latestAt) return b.latestAt.localeCompare(a.latestAt);
      return (
        a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
        compareIds(a.location.id, b.location.id)
      );
    });

    if (projectLocations.length > 0 && !isAliasOrNestedProject(proj)) {
      activeGroups.push({
        projectId: proj.projectId,
        label: proj.label,
        isGit: proj.isGit,
        locations: projectLocations,
      });
    } else {
      dormantProjects.push(proj);
    }
  }

  activeGroups.sort((a, b) => {
    const aLatest = a.locations[0]?.latestAt ?? "";
    const bLatest = b.locations[0]?.latestAt ?? "";
    if (aLatest !== bLatest) return bLatest.localeCompare(aLatest);
    return (
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
      compareIds(a.projectId, b.projectId)
    );
  });
  dormantProjects.sort(
    (a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
      compareIds(a.projectId, b.projectId),
  );

  const allProjects = [...projectMap.values()];
  const ownProjects = allProjects.filter((proj) => !isAliasOrNestedProject(proj));
  const candidates = ownProjects.length > 0 ? ownProjects : allProjects;

  return {
    ...(hostId ? { hostId } : {}),
    ...(loaded === undefined ? {} : { loaded }),
    activeGroups,
    dormantProjects,
    onlyProject: projects.length > 0 && candidates.length === 1 ? (candidates[0] ?? null) : null,
    locationById,
    projectById: projectMap,
  };
}

export function locationHostId(location: NewThreadLocation | null | undefined): string | null {
  if (!location) return null;
  if (location.kind === "workspace") return parseHostKey(location.workspaceId).hostId;
  return location.serverId ?? null;
}

export function getLocationProjectId(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
): string | null {
  if (!location) return null;
  if (location.kind === "workspace") {
    return catalog.locationById.get(location.workspaceId)?.projectId ?? location.projectId ?? null;
  }
  return location.projectId ?? null;
}

export function isLocationValid(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
): boolean {
  if (!location) return false;
  const catalogHost = catalog.hostId ?? null;
  if (location.kind === "workspace") return catalog.locationById.has(location.workspaceId);
  if (location.kind === "worktree") {
    if ((location.serverId ?? null) !== catalogHost) return false;
    const p = catalog.projectById.get(location.projectId);
    return Boolean(p?.isGit);
  }
  if ((location.serverId ?? null) !== catalogHost) return false;
  return Boolean(location.directoryPath.trim());
}

export interface CreateLocationTarget {
  mode: "reuse" | "worktree" | "directory";
  hostId?: string;
  locationId?: string;
  projectId?: string;
  directoryPath?: string;
  worktreeOptions?: NewWorktreeOptions | null;
}

export function resolveCreateLocation(
  location: NewThreadLocation,
  worktreeOptions: NewWorktreeOptions | null = null,
): CreateLocationTarget {
  if (location.kind === "workspace") return { mode: "reuse", locationId: location.workspaceId };
  if (location.kind === "worktree") {
    return {
      mode: "worktree",
      projectId: location.projectId,
      ...(worktreeOptions && { worktreeOptions }),
      ...(location.serverId ? { hostId: location.serverId } : {}),
    };
  }
  return {
    mode: "directory",
    ...(location.projectId ? { projectId: location.projectId } : {}),
    directoryPath: location.directoryPath,
    ...(location.serverId ? { hostId: location.serverId } : {}),
  };
}

export function formatLocationLabel(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  translator: Translator = i18n(),
): string {
  if (!location) return translator.t("locations.picker.chooseLocation");
  if (location.kind === "workspace") {
    const entry = catalog.locationById.get(location.workspaceId);
    if (!entry) return location.label || translator.t("locations.fallback.location");
    if (entry.label.toLowerCase() === entry.projectLabel.toLowerCase()) {
      return entry.projectLabel;
    }
    return `${entry.projectLabel} / ${entry.label}`;
  }
  if (location.kind === "worktree") {
    const proj = catalog.projectById.get(location.projectId);
    return proj?.label || location.label || translator.t("locations.fallback.project");
  }
  const proj = location.projectId ? catalog.projectById.get(location.projectId) : null;
  const path = normalizeFsPath(location.directoryPath);
  if (proj?.isGit && path && path !== proj.rootPath) {
    return `${proj.label} / ${path.slice(path.lastIndexOf("/") + 1)}`;
  }
  return (
    proj?.label ||
    location.label ||
    shortDisplayPath(location.directoryPath) ||
    translator.t("locations.kind.directory")
  );
}

export function newWorktreeLocation(
  { projectId, label }: Pick<CatalogProject, "projectId" | "label">,
  hostId?: string | null,
): NewThreadLocation {
  return { kind: "worktree", projectId, label, ...(hostId ? { serverId: hostId } : {}) };
}

export function projectRootLocation(
  { projectId, label, rootPath }: Pick<CatalogProject, "projectId" | "label" | "rootPath">,
  hostId?: string | null,
): NewThreadLocation {
  return {
    kind: "directory",
    projectId,
    directoryPath: rootPath,
    label,
    ...(hostId ? { serverId: hostId } : {}),
  };
}

export function existingNewThreadLocation(entry: CatalogLocation): NewThreadLocation {
  return {
    kind: "workspace",
    workspaceId: entry.location.id,
    projectId: entry.projectId,
    label: entry.label,
  };
}

export function rootEntries(
  project: CatalogProject,
  locations: readonly CatalogLocation[],
): CatalogLocation[] {
  return locations.filter(
    (w) => !w.isWorktree && normalizeFsPath(w.location.workspaceDirectory) === project.rootPath,
  );
}

export function projectLocations(
  catalog: NewThreadCatalog,
  projectId: string,
): readonly CatalogLocation[] {
  return catalog.activeGroups.find((g) => g.projectId === projectId)?.locations ?? [];
}

export function projectNewThreadLocation(
  project: Pick<CatalogProject, "projectId" | "label" | "rootPath" | "isGit">,
  hostId?: string | null,
  mode: ProjectLocationMode = "worktree",
  root?: CatalogLocation,
): NewThreadLocation {
  if (project.isGit && mode === "main") {
    return root ? existingNewThreadLocation(root) : projectRootLocation(project, hostId);
  }
  return project.isGit
    ? newWorktreeLocation(project, hostId)
    : projectRootLocation(project, hostId);
}

export function resolveDefaultLocation(
  catalog: NewThreadCatalog,
  defaults?: Pick<SidebarState, "defaultProjectId" | "projectLocationDefaults">,
): NewThreadLocation | null {
  const pinned = defaults?.defaultProjectId;
  const project = (pinned ? catalog.projectById.get(pinned) : null) ?? catalog.onlyProject;
  if (!project) return null;
  const mode = defaults?.projectLocationDefaults?.[project.projectId];
  const root =
    mode === "main"
      ? rootEntries(project, projectLocations(catalog, project.projectId))[0]
      : undefined;
  return projectNewThreadLocation(project, catalog.hostId, mode, root);
}

export interface PendingLocationInfo {
  locationId: string | null;
  projectId: string | null;
  projectLabel: string;
  rootPath: string;
  isGit: boolean;
  workspaceKind: "worktree" | "directory";
}

export function resolvePendingLocation(
  location: NewThreadLocation,
  catalog: NewThreadCatalog,
): PendingLocationInfo {
  const projectId = getLocationProjectId(location, catalog);
  const entry =
    location.kind === "workspace" ? catalog.locationById.get(location.workspaceId) : undefined;
  const proj = projectId ? catalog.projectById.get(projectId) : undefined;
  return {
    locationId: location.kind === "workspace" ? location.workspaceId : null,
    projectId,
    projectLabel: entry?.projectLabel || proj?.label || formatLocationLabel(location, catalog),
    rootPath:
      entry?.location.workspaceDirectory ||
      (location.kind === "directory" ? location.directoryPath : "") ||
      proj?.rootPath ||
      "",
    isGit: entry ? entry.isWorktree || entry.location.projectKind === "git" : Boolean(proj?.isGit),
    workspaceKind: location.kind === "worktree" || entry?.isWorktree ? "worktree" : "directory",
  };
}
