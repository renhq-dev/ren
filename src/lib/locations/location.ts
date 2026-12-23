import type { RenAgent, RenWorkspace } from "@ren/client";
import {
  formatLocationLabel,
  getLocationProjectId,
  normalizeFsPath,
  projectNewThreadLocation,
  projectRootLocation,
  shortDisplayPath,
  type NewThreadCatalog,
} from "./locationCatalog";
import {
  describeWorktreeChoice,
  describeWorktreeOptions,
  isCustomWorktree,
  type NewWorktreeOptions,
} from "./worktreeOptions";
import { formatHomePath } from "../links";
import { locationKey, type NewThreadLocation } from "@ren/protocol/ren/sidebar";

type CatalogGroup = NewThreadCatalog["activeGroups"][number];
type CatalogProject = NewThreadCatalog["dormantProjects"][number];
type CatalogLocation = CatalogGroup["locations"][number];

type LocationChoiceRole = "main" | "new-worktree" | "existing";

export interface LocationChoice {
  key: string;
  role: LocationChoiceRole;
  kind: LocationKind;
  title: string;
  aside: string;
  path: string;
  location: NewThreadLocation;
  rootPath: string;
  locationIds: readonly string[];
  locationId: string | null;
  canEditBase: boolean;
}

interface MainCheckoutChoice extends LocationChoice {
  behindCount: number;
  isDirty: boolean;
}

interface WorktreeList {
  newWorktree: LocationChoice;
  main: MainCheckoutChoice;
  existing: LocationChoice[];
  total: number;
}

export interface ProjectChoice {
  projectId: string;
  label: string;
  kind: LocationKind;
  isGit: boolean;
  aside: string;
  path: string;
  location: NewThreadLocation;
}

interface ProjectList {
  active: ProjectChoice[];
  dormant: ProjectChoice[];
}

export type LocationKind = "worktree" | "main" | "directory";

export const LOCATION_KIND_LABELS: Record<LocationKind, string> = {
  worktree: "Worktree",
  main: "Main checkout",
  directory: "Directory",
};

export function resolveLocationKind(
  location: Pick<RenWorkspace, "workspaceKind"> | null | undefined,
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

const TAIL_MIN = 12;
const TAIL_MAX = 20;
const TAIL_SEPARATORS = new Set(["/", "-", "_", "."]);

export function splitNameTail(name: string): { head: string; tail: string } {
  for (let i = name.length - TAIL_MIN; i > 0 && name.length - i <= TAIL_MAX; i--) {
    if (TAIL_SEPARATORS.has(name[i])) return { head: name.slice(0, i), tail: name.slice(i) };
  }
  return { head: name, tail: "" };
}

export type RepoHost = "github" | "gitlab";

const REPO_HOSTS: Record<string, RepoHost> = { "github.com": "github", "gitlab.com": "gitlab" };

const REMOTE_RE =
  /^(?:git@([^:/]+):|(?:https?|ssh):\/\/(?:git@)?([^/:]+)(?::\d+)?\/)(.+?)(?:\.git)?\/?$/i;

export function parseRepoRemote(
  remoteUrl: string | null | undefined,
): { host: RepoHost; slug: string; url: string } | null {
  const match = remoteUrl ? REMOTE_RE.exec(remoteUrl.trim()) : null;
  if (!match) return null;
  const domain = (match[1] ?? match[2]).toLowerCase();
  const host = REPO_HOSTS[domain];
  const parts = match[3].split("/");
  if (!host || parts.some((part) => !part)) return null;
  if (host === "github" ? parts.length !== 2 : parts.length < 2) return null;
  return { host, slug: match[3], url: `https://${domain}/${match[3]}` };
}

function countAheadBehind(git: RenWorkspace["gitRuntime"]): { ahead: number; behind: number } {
  return git?.aheadBehind ?? { ahead: git?.aheadOfOrigin ?? 0, behind: git?.behindOfOrigin ?? 0 };
}

export function formatAheadBehind(counts: { ahead?: number; behind?: number }): string {
  const { ahead = 0, behind = 0 } = counts;
  return [ahead > 0 && `${ahead} ahead`, behind > 0 && `${behind} behind`]
    .filter(Boolean)
    .join(", ");
}

function resolvePathLabel(
  location: RenWorkspace | null,
  rawCwd: string,
  displayCwd: string,
): string {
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
  thread: Pick<RenAgent, "cwd"> | null,
  location: RenWorkspace | null,
): ThreadLocationInfo | null {
  if (!thread) return null;

  const rawCwd = thread.cwd || location?.workspaceDirectory || location?.projectRootPath || "";
  const displayCwd = rawCwd ? formatHomePath(rawCwd) : "";
  const repoFromUrl = parseRepoRemote(location?.gitRuntime?.remoteUrl);
  const locationName = (
    location?.projectCustomName ||
    location?.projectDisplayName ||
    location?.name ||
    ""
  ).trim();
  const branch = location?.gitRuntime?.currentBranch || location?.branch || null;
  const isGit = Boolean(branch || location?.projectKind === "git");
  const repoLabel =
    locationName || (isGit || !displayCwd ? pathBasename(rawCwd) || "Project" : null);

  const counts = countAheadBehind(location?.gitRuntime);
  const rawDiff = location?.diffStat;
  const diffStat =
    rawDiff && (rawDiff.additions > 0 || rawDiff.deletions > 0)
      ? { additions: rawDiff.additions, deletions: rawDiff.deletions }
      : null;

  return {
    repoLabel,
    repoSlug: repoFromUrl?.slug ?? null,
    repoUrl: repoFromUrl?.url ?? null,
    repoHost: repoFromUrl?.host ?? null,
    branch,
    kind: resolveLocationKind(location),
    pathLabel: resolvePathLabel(location, rawCwd, displayCwd),
    isGit,
    isDirty:
      typeof location?.gitRuntime?.isDirty === "boolean" ? location.gitRuntime.isDirty : null,
    aheadCount: counts.ahead,
    behindCount: counts.behind,
    diffStat,
    rawCwd,
    rootPath: location?.projectRootPath || "",
  };
}

interface LocationPathTarget {
  path: string;
  tooltip: string;
}

interface LocationRow extends LocationPathTarget {
  kind: LocationKind;
  label: string;
  tag: string | null;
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
): LocationRows {
  const root = normalizeFsPath(info.rootPath);
  const cwd = normalizeFsPath(info.rawCwd);
  const atRoot = Boolean(root && cwd && root === cwd);
  const target = { path: cwd ? info.rawCwd : "", tooltip: cwd ? formatHomePath(cwd) : "" };
  const project = { path: "", tooltip: root ? formatHomePath(root) : "" };
  if (atRoot && info.kind === "directory" && info.repoLabel && !info.repoUrl) {
    return { project: { ...project, path: target.path }, location: null };
  }
  const withLocation = (label: string, tag: string | null = null): LocationRows => ({
    project,
    location: { ...target, kind: info.kind, label, tag },
  });
  if (atRoot && info.kind === "main") return withLocation(LOCATION_KIND_LABELS.main);
  if (info.kind === "worktree" && cwd && !atRoot && info.pathLabel) {
    return withLocation(info.pathLabel, LOCATION_KIND_LABELS.worktree);
  }
  return info.pathLabel ? withLocation(info.pathLabel) : { project, location: null };
}

function existingNewThreadLocation(entry: CatalogLocation): NewThreadLocation {
  return {
    kind: "workspace",
    workspaceId: entry.location.id,
    projectId: entry.projectId,
    label: entry.label,
  };
}

export function isChoiceSelected(
  choice: LocationChoice,
  selected: NewThreadLocation | null,
  hostId: string | null = null,
): boolean {
  if (!selected) return false;
  if (choice.role === "main") {
    if (selected.kind === "workspace") return choice.locationIds.includes(selected.workspaceId);
    if (selected.kind !== "directory") return false;
    return (
      (selected.serverId ?? null) === hostId &&
      normalizeFsPath(selected.directoryPath) === choice.rootPath
    );
  }
  return locationKey(selected) === locationKey(choice.location);
}

function checkoutBranch(entry: CatalogLocation | undefined): string {
  return (entry?.location.gitRuntime?.currentBranch || entry?.location.branch || "").trim();
}

function rootEntries(
  project: CatalogProject,
  locations: readonly CatalogLocation[],
): CatalogLocation[] {
  return locations.filter(
    (w) => !w.isWorktree && normalizeFsPath(w.location.workspaceDirectory) === project.rootPath,
  );
}

function projectLocations(
  catalog: NewThreadCatalog,
  projectId: string,
): readonly CatalogLocation[] {
  return catalog.activeGroups.find((g) => g.projectId === projectId)?.locations ?? [];
}

function textMatcher(query: string) {
  const q = query.trim().toLowerCase();
  const matches = (...texts: (string | null | undefined)[]) =>
    !q || texts.some((text) => Boolean(text) && text!.toLowerCase().includes(q));
  const matchesPath = (rawPath: string, isWorktree = false) => {
    if (!rawPath) return false;
    if (q.includes("/")) return matches(rawPath, shortDisplayPath(rawPath));
    return matches(isWorktree ? pathBasename(rawPath) : shortDisplayPath(rawPath));
  };
  return { matches, matchesPath };
}

function locationMatcher(query: string) {
  const { matches, matchesPath } = textMatcher(query);
  return (w: CatalogLocation) =>
    matches(w.label, w.location.branch, w.location.worktreeSlug, w.latestTitle) ||
    matchesPath(w.location.workspaceDirectory || w.location.projectRootPath || "", w.isWorktree);
}

export function projectMatchesQuery(
  catalog: NewThreadCatalog,
  projectId: string,
  query: string,
): boolean {
  const project = catalog.projectById.get(projectId);
  if (!project) return false;
  const { matches, matchesPath } = textMatcher(query);
  return matches(project.label) || matchesPath(project.rootPath);
}

export function pickBrowseProject(
  list: ProjectList,
  preferred: readonly (string | null | undefined)[],
): string | null {
  const all = [...list.active, ...list.dormant];
  for (const id of preferred) {
    if (id && all.some((p) => p.projectId === id)) return id;
  }
  return all[0]?.projectId ?? null;
}

export function buildProjectList(catalog: NewThreadCatalog, query: string): ProjectList {
  const { matches, matchesPath } = textMatcher(query);
  const matchesLocation = locationMatcher(query);
  const all = [
    ...catalog.activeGroups.map((g) => catalog.projectById.get(g.projectId)!),
    ...catalog.dormantProjects,
  ];
  const labelCount = new Map<string, number>();
  for (const project of all) {
    const key = project.label.toLowerCase();
    labelCount.set(key, (labelCount.get(key) ?? 0) + 1);
  }
  const choose = (
    project: CatalogProject,
    locations: readonly CatalogLocation[],
  ): ProjectChoice | null => {
    const roots = rootEntries(project, locations);
    const hit =
      matches(project.label) ||
      matchesPath(project.rootPath) ||
      (!project.isGit && matches(...roots.map((w) => w.label))) ||
      (project.isGit && locations.some(matchesLocation));
    if (!hit) return null;
    const { projectId, label, rootPath, isGit } = project;
    const duplicate = (labelCount.get(label.toLowerCase()) ?? 0) > 1;
    return {
      projectId,
      label,
      isGit,
      kind: projectLocationKind(isGit),
      aside: !isGit || duplicate ? shortDisplayPath(rootPath) : "",
      path: rootPath,
      location:
        !isGit && roots[0]
          ? existingNewThreadLocation(roots[0])
          : projectNewThreadLocation(project, catalog.hostId),
    };
  };
  const active: ProjectChoice[] = [];
  for (const group of catalog.activeGroups) {
    const built = choose(catalog.projectById.get(group.projectId)!, group.locations);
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
  defaultBase: string | null = null,
): WorktreeList | null {
  const project = catalog.projectById.get(projectId);
  if (!project?.isGit) return null;
  const matchesLocation = locationMatcher(query);
  const { rootPath } = project;
  const locations = projectLocations(catalog, projectId);
  const roots = rootEntries(project, locations);
  const root = roots[0];
  const rootIds = roots.map((w) => w.location.id);
  const base = { rootPath, canEditBase: false };
  const others = locations.filter((w) => !rootIds.includes(w.location.id));
  const existing = others.filter(matchesLocation).map<LocationChoice>((w) => ({
    key: `ws:${w.location.id}`,
    role: "existing",
    kind: resolveLocationKind(w.location),
    title: w.isWorktree ? worktreeName(w) : w.label,
    aside: w.isWorktree ? w.latestTitle : "",
    path: w.subtitle,
    location: existingNewThreadLocation(w),
    rootPath,
    locationIds: [w.location.id],
    locationId: w.location.id,
    canEditBase: Boolean(w.isWorktree && w.location.worktreeSlug),
  }));
  return {
    newWorktree: {
      ...base,
      key: `new:${projectId}`,
      role: "new-worktree",
      kind: "worktree",
      title: "New worktree",
      aside: defaultBase ? `from ${defaultBase}` : "",
      path: "",
      location: projectNewThreadLocation(project, catalog.hostId),
      locationIds: [],
      locationId: null,
    },
    main: {
      ...base,
      key: `main:${projectId}`,
      role: "main",
      kind: "main",
      title: LOCATION_KIND_LABELS.main,
      aside: checkoutBranch(root),
      path: rootPath,
      location: root
        ? existingNewThreadLocation(root)
        : projectRootLocation(project, catalog.hostId),
      locationIds: rootIds,
      locationId: root?.location.id ?? null,
      behindCount: countAheadBehind(root?.location.gitRuntime).behind,
      isDirty: root?.location.gitRuntime?.isDirty === true,
    },
    existing,
    total: others.length,
  };
}

export function describeMainCheckout(choice: MainCheckoutChoice): string {
  const behind = formatAheadBehind({ behind: choice.behindCount });
  return [
    behind && [choice.aside, behind].filter(Boolean).join(", "),
    choice.isDirty && "Uncommitted changes",
  ]
    .filter(Boolean)
    .join("\n");
}

function locationPath(location: NewThreadLocation | null, catalog: NewThreadCatalog): string {
  if (location?.kind === "workspace") {
    return normalizeFsPath(
      catalog.locationById.get(location.workspaceId)?.location.workspaceDirectory,
    );
  }
  return location?.kind === "directory" ? normalizeFsPath(location.directoryPath) : "";
}

export function isProjectChoiceSelected(
  choice: ProjectChoice,
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
): boolean {
  if (getLocationProjectId(location, catalog) !== choice.projectId) return false;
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
    label: location ? formatLocationLabel(location, catalog) : "Choose project",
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
): WorktreePill {
  if (location?.kind === "worktree") {
    if (isCustomWorktree(options, defaultBase)) {
      return {
        kind: "worktree",
        label: describeWorktreeChoice(options!),
        tooltip: describeWorktreeOptions(options!),
      };
    }
    const base = (options?.mode === "branch-off" && options.baseBranch) || defaultBase;
    return { kind: "worktree", label: "New worktree", tooltip: base ? `from ${base}` : "" };
  }
  if (location?.kind === "workspace") {
    const entry = catalog.locationById.get(location.workspaceId);
    const kind = resolveLocationKind(entry?.location);
    const project = entry ? catalog.projectById.get(entry.projectId) : undefined;
    const path = normalizeFsPath(entry?.location.workspaceDirectory);
    const tooltip = path ? formatHomePath(path) : "";
    if (entry && !entry.isWorktree && project && path === project.rootPath) {
      return { kind: "main", label: LOCATION_KIND_LABELS.main, tooltip };
    }
    return {
      kind,
      label: entry
        ? entry.isWorktree
          ? worktreeName(entry)
          : entry.label
        : location.label || "Location",
      tooltip,
    };
  }
  const project = location?.projectId ? catalog.projectById.get(location.projectId) : undefined;
  const path = normalizeFsPath(location?.directoryPath);
  const tooltip = path ? formatHomePath(path) : "";
  if (project && path === project.rootPath)
    return { kind: "main", label: LOCATION_KIND_LABELS.main, tooltip };
  return { kind: "worktree", label: pathBasename(path) || "Location", tooltip };
}

function worktreeName(entry: CatalogLocation): string {
  return entry.location.worktreeSlug?.trim() || entry.label;
}
