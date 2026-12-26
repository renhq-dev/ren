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
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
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

export const LOCATION_KIND_LABELS: Record<LocationKind, string> = {
  get worktree() {
    return formatLocationKindLabel("worktree");
  },
  get main() {
    return formatLocationKindLabel("main");
  },
  get directory() {
    return formatLocationKindLabel("directory");
  },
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

export type RepoHost = "github" | "gitlab";

const REPO_HOSTS: Partial<Record<string, RepoHost>> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
};

const REMOTE_RE =
  /^(?:git@([^:/]+):|(?:https?|ssh):\/\/(?:git@)?([^/:]+)(?::\d+)?\/)(.+?)(?:\.git)?\/?$/i;

export function parseRepoRemote(
  remoteUrl: string | null | undefined,
): { host: RepoHost; slug: string; url: string } | null {
  const match = remoteUrl ? REMOTE_RE.exec(remoteUrl.trim()) : null;
  if (!match) return null;
  const domain = (match.at(1) ?? match.at(2) ?? "").toLowerCase();
  const host = REPO_HOSTS[domain];
  const slug = match[3];
  if (!slug) return null;
  const parts = slug.split("/");
  if (!host || parts.some((part) => !part)) return null;
  if (host === "github" ? parts.length !== 2 : parts.length < 2) return null;
  return { host, slug, url: `https://${domain}/${slug}` };
}

function countAheadBehind(git: RenWorkspace["gitRuntime"]): { ahead: number; behind: number } {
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
  translator: Translator = i18n(),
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
    locationName ||
    (isGit || !displayCwd
      ? pathBasename(rawCwd) || translator.t("locations.fallback.project")
      : null);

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
    !q || texts.some((text) => (text ? text.toLowerCase().includes(q) : false));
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
    ...catalog.activeGroups.flatMap((g) => {
      const project = catalog.projectById.get(g.projectId);
      return project ? [project] : [];
    }),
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
  defaultBase: string | null = null,
  translator: Translator = i18n(),
): WorktreeList | null {
  const project = catalog.projectById.get(projectId);
  if (!project?.isGit) return null;
  const matchesLocation = locationMatcher(query);
  const { rootPath } = project;
  const locations = projectLocations(catalog, projectId);
  const roots = rootEntries(project, locations);
  const root = roots.at(0);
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
      title: translator.t("locations.worktree.new"),
      aside: defaultBase ? translator.t("locations.worktree.fromBase", { base: defaultBase }) : "",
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
      title: formatLocationKindLabel("main", translator),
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
      : translator.t("locations.picker.chooseProject"),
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
      tooltip: base ? translator.t("locations.worktree.fromBase", { base }) : "",
    };
  }
  if (location?.kind === "workspace") {
    const entry = catalog.locationById.get(location.workspaceId);
    const kind = resolveLocationKind(entry?.location);
    const project = entry ? catalog.projectById.get(entry.projectId) : undefined;
    const path = normalizeFsPath(entry?.location.workspaceDirectory);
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
