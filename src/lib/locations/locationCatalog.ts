import type { Thread, Project, Location } from "../daemon/domain";
import { parseHostKey } from "../daemon/hostRef";
import { compareIsoDesc, readParentThreadId } from "../daemon/threads";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { normalizePosixPath, shortDisplayPath } from "../links";
import type {
  NewThreadLocation,
  ProjectLocationMode,
  SidebarState,
} from "@ren/protocol/ren/sidebar";

export interface CatalogLocation {
  location: Location;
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

const LABEL_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

export function normalizeFsPath(raw: string | null | undefined): string {
  return normalizePosixPath(raw);
}

function isSameOrDescendantNormalized(c: string, p: string): boolean {
  if (!c || !p) return false;
  if (c === p) return true;
  if (p === "/") return c.startsWith("/");
  return c.length > p.length && c.charCodeAt(p.length) === 47 && c.startsWith(p);
}

export function isSameOrDescendantPath(candidatePath: string, parentPath: string): boolean {
  return isSameOrDescendantNormalized(normalizeFsPath(candidatePath), normalizeFsPath(parentPath));
}

function resolveLocationBranchLabel(location: Location, projectLabel: string): string {
  const branch = location.branch?.trim();
  if (branch) return branch;
  const title = location.title?.trim();
  if (title) return title;
  const name = location.name.trim();
  if (name && name.toLowerCase() !== projectLabel.toLowerCase()) return name;
  return location.workspaceKind === "worktree" ? "main" : projectLabel;
}

type ProjectLocation = Location & { projectId: string };

function hasProject<T extends { projectId: string | null }>(
  location: T,
): location is T & { projectId: string } {
  return location.projectId !== null;
}

function summarizeLocationThreads(
  location: Location,
  locThreads: readonly Thread[] | undefined,
): { subagentOnly: boolean; latestAt: string; latestTitle: string } {
  let latestAt = location.createdAt ?? "";
  let latestTitle = "";
  let latestThreadAt = "";
  if (!locThreads || locThreads.length === 0) {
    return { subagentOnly: false, latestAt, latestTitle };
  }
  let topLevelCount = 0;
  for (const a of locThreads) {
    if (readParentThreadId(a, location) !== null) continue;
    topLevelCount++;
    const ts = a.updatedAt;
    if (ts > latestAt) latestAt = ts;
    const title = a.title?.trim();
    if (title && ts >= latestThreadAt) {
      latestThreadAt = ts;
      latestTitle = title;
    }
  }
  return { subagentOnly: topLevelCount === 0, latestAt, latestTitle };
}

export function buildNewThreadCatalog(
  projects: readonly Project[],
  locations: readonly Location[],
  threads: readonly Thread[],
  hostId?: string | null,
  loaded?: boolean,
): NewThreadCatalog {
  const threadsByLocation = new Map<string, Thread[]>();
  for (const a of threads) {
    if (a.archivedAt || !a.workspaceId) continue;
    const list = threadsByLocation.get(a.workspaceId);
    if (list) list.push(a);
    else threadsByLocation.set(a.workspaceId, [a]);
  }

  const worktreeDirsByOtherProject: { projectId: string | null; dir: string }[] = [];
  const visibleLocations: { location: ProjectLocation; latestAt: string; latestTitle: string }[] =
    [];
  for (const w of locations) {
    if (w.workspaceKind === "worktree") {
      const dir = normalizeFsPath(w.workspaceDirectory);
      if (dir) worktreeDirsByOtherProject.push({ projectId: w.projectId, dir });
    }
    if (!hasProject(w)) continue;
    const summary = summarizeLocationThreads(w, threadsByLocation.get(w.id));
    if (!summary.subagentOnly) {
      visibleLocations.push({
        location: w,
        latestAt: summary.latestAt,
        latestTitle: summary.latestTitle,
      });
    }
  }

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
  for (const { location: w } of visibleLocations) {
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
    const root = proj.rootPath;
    if (!root) return false;
    for (const entry of worktreeDirsByOtherProject) {
      if (entry.projectId !== proj.projectId && isSameOrDescendantNormalized(root, entry.dir)) {
        return true;
      }
    }
    return false;
  };

  const locationsByProject = new Map<string, CatalogLocation[]>();
  const locationById = new Map<string, CatalogLocation>();

  for (const { location: w, latestAt, latestTitle } of visibleLocations) {
    const proj = projectMap.get(w.projectId);
    const projectLabel = proj?.label || w.projectDisplayName || w.name || w.projectId;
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
  const ownProjects: CatalogProject[] = [];
  const allProjects: CatalogProject[] = [];

  const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  for (const proj of projectMap.values()) {
    allProjects.push(proj);
    const aliasOrNested = isAliasOrNestedProject(proj);
    if (!aliasOrNested) ownProjects.push(proj);
    const rawLocations = locationsByProject.get(proj.projectId);
    const projectLocations = rawLocations
      ? rawLocations.toSorted((a, b) => {
          if (a.latestAt !== b.latestAt) return compareIsoDesc(a.latestAt, b.latestAt);
          return (
            LABEL_COLLATOR.compare(a.label, b.label) || compareIds(a.location.id, b.location.id)
          );
        })
      : [];

    if (projectLocations.length > 0 && !aliasOrNested) {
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
    if (aLatest !== bLatest) return compareIsoDesc(aLatest, bLatest);
    return LABEL_COLLATOR.compare(a.label, b.label) || compareIds(a.projectId, b.projectId);
  });
  dormantProjects.sort(
    (a, b) => LABEL_COLLATOR.compare(a.label, b.label) || compareIds(a.projectId, b.projectId),
  );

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
  if ((location.serverId ?? null) !== catalogHost) return false;
  return location.kind === "worktree"
    ? Boolean(catalog.projectById.get(location.projectId)?.isGit)
    : Boolean(location.directoryPath.trim());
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

export function existingNewThreadLocation(
  entry: CatalogLocation,
): Extract<NewThreadLocation, { kind: "workspace" }> {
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
  if (project.isGit) {
    if (mode === "worktree") return newWorktreeLocation(project, hostId);
    if (root) return existingNewThreadLocation(root);
  }
  const { projectId, label, rootPath } = project;
  return {
    kind: "directory",
    projectId,
    directoryPath: rootPath,
    label,
    ...(hostId ? { serverId: hostId } : {}),
  };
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
