import type { Thread, Location } from "../daemon/domain";
import {
  existingNewThreadLocation,
  projectLocations,
  formatLocationLabel,
  getLocationProjectId,
  locationHostId,
  normalizeFsPath,
  projectNewThreadLocation,
  newWorktreeLocation,
  type CatalogLocation,
  type CatalogProject,
  type NewThreadCatalog,
} from "./locationCatalog";
import {
  describeWorktreeChoice,
  describeWorktreeOptions,
  isCustomWorktree,
  type NewWorktreeOptions,
} from "./worktreeOptions";
import { shortDisplayPath, formatHomePath } from "../links";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { parseGitRemoteLocation } from "@ren/protocol/git-remote";
import type { NewThreadLocation, ProjectLocationMode } from "@ren/protocol/ren/sidebar";

export interface WorktreeList {
  newWorktree: { title: string; location: NewThreadLocation };
  main: {
    title: string;
    aside: string;
    location: NewThreadLocation;
    rootPath: string;
    locationIds: readonly string[];
    behindCount: number;
    isDirty: boolean;
  };
  existing: {
    kind: LocationKind;
    title: string;
    aside: string;
    location: ReturnType<typeof existingNewThreadLocation>;
    canEditBase: boolean;
  }[];
  total: number;
}

export interface ProjectRef {
  hostId: string | null;
  projectId: string;
}

export interface ProjectChoice extends ProjectRef {
  label: string;
  kind: LocationKind;
  isGit: boolean;
  aside: string;
  path: string;
  location: NewThreadLocation;
}

export interface ProjectList {
  active: ProjectChoice[];
  dormant: ProjectChoice[];
}

export function shortRefName(ref: string): string {
  return ref.replace(/^refs\/(?:heads|remotes|tags)\//, "");
}

export type LocationKind = "worktree" | "main" | "directory";

const LOCATION_KIND_KEYS = {
  worktree: "locations.kind.worktree",
  main: "locations.kind.main",
  directory: "locations.kind.directory",
} as const;

export function formatLocationKindLabel(
  kind: LocationKind,
  translator: Translator = i18n(),
): string {
  return translator.t(LOCATION_KIND_KEYS[kind]);
}

export function resolveLocationKind(
  location: Pick<Location, "workspaceKind"> | null | undefined,
): LocationKind {
  if (location?.workspaceKind === "worktree") return "worktree";
  if (location?.workspaceKind === "checkout" || location?.workspaceKind === "local_checkout") {
    return "main";
  }
  return "directory";
}

export function projectLocationKind(isGit: boolean): LocationKind {
  return isGit ? "main" : "directory";
}

export function newThreadLocationKind(
  location: NewThreadLocation | null,
  catalog: Pick<NewThreadCatalog, "locationById"> & Partial<Pick<NewThreadCatalog, "projectById">>,
): LocationKind {
  if (location?.kind === "worktree") return "worktree";
  if (location?.kind === "directory") {
    const project = location.projectId ? catalog.projectById?.get(location.projectId) : undefined;
    if (!project?.isGit) return "directory";
    return normalizeFsPath(location.directoryPath) === project.rootPath ? "main" : "worktree";
  }
  if (location?.kind !== "workspace") return "directory";
  return resolveLocationKind(catalog.locationById.get(location.workspaceId)?.location);
}

export interface ThreadLocationInfo {
  repoLabel: string | null;
  repoSlug: string | null;
  repoUrl: string | null;
  repoHost: RepoHost | null;
  branch: string | null;
  kind: LocationKind;
  pathLabel: string;
  isGit: boolean;
  isDirty: boolean | null;
  aheadCount: number;
  behindCount: number;
  diffStat: { additions: number; deletions: number } | null;
  rawCwd: string;
  rootPath?: string;
}

export function pathBasename(input: string): string {
  return input.split("/").findLast(Boolean) ?? "";
}

export function compactPathTail(displayPath: string): string {
  const parts = displayPath.split("/").filter(Boolean);
  if (parts.length <= 3) return displayPath;
  return `…/${parts[parts.length - 1]}`;
}

export type RepoHost = "github" | "gitlab";

const REPO_HOSTS: Partial<Record<string, RepoHost>> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
};

export function parseRepoRemote(
  remoteUrl: string | null | undefined,
): { host: RepoHost; slug: string; url: string } | null {
  if (!remoteUrl) return null;
  const parsed = parseGitRemoteLocation(remoteUrl);
  if (!parsed) return null;
  const host = REPO_HOSTS[parsed.host];
  if (!host) return null;
  const slug = parsed.path.replace(/\.git$/i, "");
  const parts = slug.split("/");
  if (parts.some((part) => !part)) return null;
  if (host === "github" ? parts.length !== 2 : parts.length < 2) return null;
  return { host, slug, url: `https://${parsed.host}/${slug}` };
}

export function repoFields(remote: ReturnType<typeof parseRepoRemote>) {
  return {
    repoSlug: remote?.slug ?? null,
    repoUrl: remote?.url ?? null,
    repoHost: remote?.host ?? null,
  };
}

function countAheadBehind(git: Location["gitRuntime"]): { ahead: number; behind: number } {
  return git?.aheadBehind ?? { ahead: git?.aheadOfOrigin ?? 0, behind: git?.behindOfOrigin ?? 0 };
}

export function formatAheadBehind(
  counts: {
    ahead?: number | undefined;
    behind?: number | undefined;
  },
  translator: Translator = i18n(),
): string {
  const { ahead = 0, behind = 0 } = counts;
  const aheadText = ahead > 0 ? translator.t("locations.git.ahead", { count: ahead }) : "";
  const behindText = behind > 0 ? translator.t("locations.git.behind", { count: behind }) : "";
  if (aheadText && behindText) {
    return translator.t("locations.git.aheadBehind", { ahead: aheadText, behind: behindText });
  }
  return aheadText || behindText;
}

function resolvePathLabel(location: Location | null, rawCwd: string, displayCwd: string): string {
  if (!displayCwd) return "";
  if (location?.workspaceKind === "worktree") {
    const slug = location.worktreeSlug?.trim();
    const worktreeDir = normalizeFsPath(location.workspaceDirectory);
    if (slug && (!worktreeDir || normalizeFsPath(rawCwd) === worktreeDir)) {
      return slug;
    }
  }
  return compactPathTail(displayCwd);
}

export function resolveThreadLocation(
  thread: Pick<Thread, "cwd"> | null,
  location: Location | null,
  translator: Translator = i18n(),
): ThreadLocationInfo | null {
  return thread && describeCheckout(thread.cwd, location, translator);
}

export function describeCheckout(
  cwd: string,
  location: Location | null,
  translator: Translator,
): ThreadLocationInfo {
  const rootPath = location?.projectRootPath || "";
  const rawCwd = cwd || location?.workspaceDirectory || rootPath;
  const displayCwd = formatHomePath(rawCwd);
  const git = location?.gitRuntime;
  const locationName = (
    location?.projectCustomName ||
    location?.projectDisplayName ||
    location?.name ||
    ""
  ).trim();
  const branch = git?.currentBranch || location?.branch || null;
  const isGit = Boolean(branch || location?.projectKind === "git");
  const repoLabel =
    locationName ||
    (isGit || !displayCwd
      ? pathBasename(rawCwd) || translator.t("locations.fallback.project")
      : null);

  const { ahead, behind } = countAheadBehind(git);
  const diff = location?.diffStat;
  return {
    repoLabel,
    ...repoFields(parseRepoRemote(git?.remoteUrl)),
    branch,
    kind: resolveLocationKind(location),
    pathLabel: resolvePathLabel(location, rawCwd, displayCwd),
    isGit,
    isDirty: git?.isDirty ?? null,
    aheadCount: ahead,
    behindCount: behind,
    diffStat: diff && (diff.additions > 0 || diff.deletions > 0) ? diff : null,
    rawCwd,
    rootPath,
  };
}

interface LocationPathTarget {
  path: string;
  tooltip: string;
}

interface LocationRow extends LocationPathTarget {
  kind: LocationKind;
  label: string;
}

interface LocationRows {
  project: LocationPathTarget;
  location: LocationRow | null;
}

export function describeLocationRows(
  info: Pick<
    ThreadLocationInfo,
    "kind" | "pathLabel" | "rawCwd" | "rootPath" | "repoLabel" | "repoUrl"
  >,
  translator: Translator = i18n(),
): LocationRows {
  const root = normalizeFsPath(info.rootPath);
  const cwd = normalizeFsPath(info.rawCwd);
  const atRoot = Boolean(root && cwd && root === cwd);
  const target = { path: cwd ? info.rawCwd : "", tooltip: cwd ? formatHomePath(cwd) : "" };
  const project = { path: "", tooltip: root ? formatHomePath(root) : "" };
  if (atRoot && info.kind === "directory" && info.repoLabel && !info.repoUrl) {
    return { project: { ...project, path: target.path }, location: null };
  }
  const withLocation = (label: string): LocationRows => ({
    project,
    location: { ...target, kind: info.kind, label },
  });
  if (atRoot && info.kind === "main") {
    return withLocation(formatLocationKindLabel("main", translator));
  }
  return info.pathLabel ? withLocation(info.pathLabel) : { project, location: null };
}

export function isMainCheckoutSelected(
  choice: WorktreeList["main"],
  selected: NewThreadLocation | null,
  hostId: string | null = null,
): boolean {
  if (selected?.kind === "workspace") return choice.locationIds.includes(selected.workspaceId);
  return (
    selected?.kind === "directory" &&
    (selected.serverId ?? null) === hostId &&
    normalizeFsPath(selected.directoryPath) === choice.rootPath
  );
}

function checkoutBranch(entry: CatalogLocation | undefined): string {
  return (entry?.location.gitRuntime?.currentBranch || entry?.location.branch || "").trim();
}

interface IndexedProject {
  labelRaw: string;
  rootPathRaw: string;
  labelLower: string;
  rootPathLower: string;
  shortPath: string;
  shortPathLower: string;
}

const indexedProjectCache = new WeakMap<CatalogProject, IndexedProject>();

function getIndexedProject(project: CatalogProject): IndexedProject {
  const cached = indexedProjectCache.get(project);
  if (cached && cached.labelRaw === project.label && cached.rootPathRaw === project.rootPath) {
    return cached;
  }
  const shortPath = project.rootPath ? shortDisplayPath(project.rootPath) : "";
  const indexed: IndexedProject = {
    labelRaw: project.label,
    rootPathRaw: project.rootPath,
    labelLower: project.label.toLowerCase(),
    rootPathLower: project.rootPath.toLowerCase(),
    shortPath,
    shortPathLower: shortPath.toLowerCase(),
  };
  indexedProjectCache.set(project, indexed);
  return indexed;
}

interface IndexedLocation {
  labelRaw: string;
  branchRaw: string | null | undefined;
  slugRaw: string | null | undefined;
  latestTitleRaw: string;
  workspaceDirRaw: string | null | undefined;
  projectRootRaw: string | null | undefined;
  isWorktree: boolean;
  labelLower: string;
  branchLower: string;
  slugLower: string;
  latestTitleLower: string;
  rawPathLower: string;
  shortPathLower: string;
  basenameLower: string;
  normalizedWorkspaceDir: string;
}

const indexedLocationCache = new WeakMap<CatalogLocation, IndexedLocation>();

function getIndexedLocation(entry: CatalogLocation): IndexedLocation {
  const { workspaceDirectory, projectRootPath, branch, worktreeSlug } = entry.location;
  const cached = indexedLocationCache.get(entry);
  if (
    cached &&
    cached.labelRaw === entry.label &&
    cached.branchRaw === branch &&
    cached.slugRaw === worktreeSlug &&
    cached.latestTitleRaw === entry.latestTitle &&
    cached.workspaceDirRaw === workspaceDirectory &&
    cached.projectRootRaw === projectRootPath &&
    cached.isWorktree === entry.isWorktree
  ) {
    return cached;
  }
  const rawPath = workspaceDirectory || projectRootPath || "";
  const shortPath = rawPath ? shortDisplayPath(rawPath) : "";
  const indexed: IndexedLocation = {
    labelRaw: entry.label,
    branchRaw: branch,
    slugRaw: worktreeSlug,
    latestTitleRaw: entry.latestTitle,
    workspaceDirRaw: workspaceDirectory,
    projectRootRaw: projectRootPath,
    isWorktree: entry.isWorktree,
    labelLower: entry.label.toLowerCase(),
    branchLower: branch ? branch.toLowerCase() : "",
    slugLower: worktreeSlug ? worktreeSlug.toLowerCase() : "",
    latestTitleLower: entry.latestTitle.toLowerCase(),
    rawPathLower: rawPath.toLowerCase(),
    shortPathLower: shortPath.toLowerCase(),
    basenameLower: entry.isWorktree && rawPath ? pathBasename(rawPath).toLowerCase() : "",
    normalizedWorkspaceDir: normalizeFsPath(workspaceDirectory),
  };
  indexedLocationCache.set(entry, indexed);
  return indexed;
}

function indexedRootEntries(
  project: CatalogProject,
  locations: readonly CatalogLocation[],
): CatalogLocation[] {
  return locations.filter(
    (w) => !w.isWorktree && getIndexedLocation(w).normalizedWorkspaceDir === project.rootPath,
  );
}

function matchesProjectQuery(project: CatalogProject, q: string, hasSlash: boolean): boolean {
  if (!q) return true;
  const indexed = getIndexedProject(project);
  if (indexed.labelLower.includes(q)) return true;
  if (!indexed.rootPathRaw) return false;
  if (hasSlash) return indexed.rootPathLower.includes(q) || indexed.shortPathLower.includes(q);
  return indexed.shortPathLower.includes(q);
}

function matchesLocationQuery(entry: CatalogLocation, q: string, hasSlash: boolean): boolean {
  if (!q) return true;
  const indexed = getIndexedLocation(entry);
  if (
    indexed.labelLower.includes(q) ||
    indexed.branchLower.includes(q) ||
    indexed.slugLower.includes(q) ||
    indexed.latestTitleLower.includes(q)
  ) {
    return true;
  }
  if (!indexed.rawPathLower) return false;
  if (hasSlash) return indexed.rawPathLower.includes(q) || indexed.shortPathLower.includes(q);
  return (indexed.isWorktree ? indexed.basenameLower : indexed.shortPathLower).includes(q);
}

export function projectMatchesQuery(
  catalog: NewThreadCatalog,
  projectId: string,
  query: string,
): boolean {
  const project = catalog.projectById.get(projectId);
  if (!project) return false;
  const q = query.trim().toLowerCase();
  return matchesProjectQuery(project, q, q.includes("/"));
}

export function sameProject(a: ProjectRef | null, b: ProjectRef | null): boolean {
  return !!a && !!b && a.hostId === b.hostId && a.projectId === b.projectId;
}

export function pickBrowseProject(
  lists: readonly ProjectList[],
  preferred: readonly (ProjectRef | null)[],
  includeDormant = true,
): ProjectChoice | null {
  const all = lists.flatMap((list) => list.active);
  if (includeDormant) all.push(...lists.flatMap((list) => list.dormant));
  for (const ref of preferred) {
    const choice = all.find((p) => sameProject(p, ref));
    if (choice) return choice;
  }
  return all[0] ?? null;
}

export function buildProjectList(
  catalog: NewThreadCatalog,
  query: string,
  defaults?: Record<string, ProjectLocationMode>,
): ProjectList {
  const q = query.trim().toLowerCase();
  const hasSlash = q.includes("/");
  const all = [
    ...catalog.activeGroups.flatMap((g) => {
      const project = catalog.projectById.get(g.projectId);
      return project ? [project] : [];
    }),
    ...catalog.dormantProjects,
  ];
  const labelCount = new Map<string, number>();
  for (const project of all) {
    const key = getIndexedProject(project).labelLower;
    labelCount.set(key, (labelCount.get(key) ?? 0) + 1);
  }
  const choose = (
    project: CatalogProject,
    locations: readonly CatalogLocation[],
  ): ProjectChoice | null => {
    const roots = indexedRootEntries(project, locations);
    const hit =
      matchesProjectQuery(project, q, hasSlash) ||
      (!project.isGit && roots.some((w) => getIndexedLocation(w).labelLower.includes(q))) ||
      (project.isGit && locations.some((w) => matchesLocationQuery(w, q, hasSlash)));
    if (!hit) return null;
    const { projectId, label, rootPath, isGit } = project;
    const indexed = getIndexedProject(project);
    const duplicate = (labelCount.get(indexed.labelLower) ?? 0) > 1;
    return {
      hostId: catalog.hostId ?? null,
      projectId,
      label,
      isGit,
      kind: projectLocationKind(isGit),
      aside: !isGit || duplicate ? indexed.shortPath : "",
      path: rootPath,
      location:
        !isGit && roots[0]
          ? existingNewThreadLocation(roots[0])
          : projectNewThreadLocation(project, catalog.hostId, defaults?.[projectId], roots[0]),
    };
  };
  const active: ProjectChoice[] = [];
  for (const group of catalog.activeGroups) {
    const project = catalog.projectById.get(group.projectId);
    if (!project) continue;
    const built = choose(project, group.locations);
    if (built) active.push(built);
  }
  const dormant: ProjectChoice[] = [];
  for (const project of catalog.dormantProjects) {
    const built = choose(project, []);
    if (built) dormant.push(built);
  }
  return { active, dormant };
}

export function buildWorktreeList(
  catalog: NewThreadCatalog,
  projectId: string,
  query = "",
  translator: Translator = i18n(),
): WorktreeList | null {
  const project = catalog.projectById.get(projectId);
  if (!project?.isGit) return null;
  const q = query.trim().toLowerCase();
  const hasSlash = q.includes("/");
  const { rootPath } = project;
  const locations = projectLocations(catalog, projectId);
  const roots = indexedRootEntries(project, locations);
  const root = roots.at(0);
  const rootIds = roots.map((w) => w.location.id);
  const others = locations.filter((w) => !rootIds.includes(w.location.id));
  const existing = others
    .filter((w) => matchesLocationQuery(w, q, hasSlash))
    .map((w) => ({
      kind: resolveLocationKind(w.location),
      title: w.isWorktree ? worktreeName(w) : w.label,
      aside: w.isWorktree ? w.latestTitle : "",
      location: existingNewThreadLocation(w),
      canEditBase: Boolean(w.isWorktree && w.location.worktreeSlug),
    }));
  return {
    newWorktree: {
      title: translator.t("locations.worktree.new"),
      location: newWorktreeLocation(project, catalog.hostId),
    },
    main: {
      title: formatLocationKindLabel("main", translator),
      aside: checkoutBranch(root),
      rootPath,
      location: projectNewThreadLocation(project, catalog.hostId, "main", root),
      locationIds: rootIds,
      behindCount: countAheadBehind(root?.location.gitRuntime).behind,
      isDirty: root?.location.gitRuntime?.isDirty === true,
    },
    existing,
    total: others.length,
  };
}

function locationPath(location: NewThreadLocation | null, catalog: NewThreadCatalog): string {
  if (location?.kind === "workspace") {
    const entry = catalog.locationById.get(location.workspaceId);
    return entry ? getIndexedLocation(entry).normalizedWorkspaceDir : "";
  }
  return location?.kind === "directory" ? normalizeFsPath(location.directoryPath) : "";
}

export function isProjectChoiceSelected(
  choice: ProjectChoice,
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
): boolean {
  if (
    locationHostId(location) !== choice.hostId ||
    getLocationProjectId(location, catalog) !== choice.projectId
  )
    return false;
  return choice.isGit || locationPath(location, catalog) === normalizeFsPath(choice.path);
}

interface ProjectPill {
  projectId: string | null;
  isGit: boolean;
  kind: LocationKind;
  label: string;
  tooltip: string;
}

export function describeProjectPill(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  translator: Translator = i18n(),
): ProjectPill {
  const projectId = getLocationProjectId(location, catalog);
  const project = projectId ? catalog.projectById.get(projectId) : undefined;
  const at = locationPath(location, catalog);
  if (project && !project.isGit && at && at !== project.rootPath) {
    return {
      projectId: project.projectId,
      isGit: false,
      kind: "directory",
      label: pathBasename(at),
      tooltip: shortDisplayPath(at),
    };
  }
  if (project) {
    return {
      projectId: project.projectId,
      isGit: project.isGit,
      kind: projectLocationKind(project.isGit),
      label: project.label,
      tooltip: shortDisplayPath(project.rootPath),
    };
  }
  const path = location?.kind === "directory" ? shortDisplayPath(location.directoryPath) : "";
  return {
    projectId: null,
    isGit: false,
    kind: "directory",
    label: location
      ? formatLocationLabel(location, catalog, translator)
      : translator.t("locations.picker.chooseLocation"),
    tooltip: path,
  };
}

interface WorktreePill {
  kind: LocationKind;
  label: string;
  tooltip: string;
}

export function describeWorktreePill(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  options: NewWorktreeOptions | null,
  defaultBase: string | null,
  translator: Translator = i18n(),
): WorktreePill {
  if (location?.kind === "worktree") {
    if (options && isCustomWorktree(options, defaultBase)) {
      return {
        kind: "worktree",
        label: describeWorktreeChoice(options, translator),
        tooltip: describeWorktreeOptions(options, translator),
      };
    }
    const base = (options?.mode === "branch-off" && options.baseBranch) || defaultBase;
    return {
      kind: "worktree",
      label: translator.t("locations.worktree.new"),
      tooltip: base ? translator.t("locations.worktree.summary.newBranchFrom", { base }) : "",
    };
  }
  if (location?.kind === "workspace") {
    const entry = catalog.locationById.get(location.workspaceId);
    const kind = resolveLocationKind(entry?.location);
    const project = entry ? catalog.projectById.get(entry.projectId) : undefined;
    const path = entry ? getIndexedLocation(entry).normalizedWorkspaceDir : "";
    const tooltip = path ? formatHomePath(path) : "";
    if (entry && !entry.isWorktree && path === project?.rootPath) {
      return { kind: "main", label: formatLocationKindLabel("main", translator), tooltip };
    }
    return {
      kind,
      label: entry
        ? entry.isWorktree
          ? worktreeName(entry)
          : entry.label
        : location.label || translator.t("locations.fallback.location"),
      tooltip,
    };
  }
  const project = location?.projectId ? catalog.projectById.get(location.projectId) : undefined;
  const path = normalizeFsPath(location?.directoryPath);
  const tooltip = path ? formatHomePath(path) : "";
  if (path === project?.rootPath)
    return { kind: "main", label: formatLocationKindLabel("main", translator), tooltip };
  return {
    kind: "worktree",
    label: pathBasename(path) || translator.t("locations.fallback.location"),
    tooltip,
  };
}

function worktreeName(entry: CatalogLocation): string {
  return entry.location.worktreeSlug?.trim() || entry.label;
}
