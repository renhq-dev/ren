import type { RenProject, RenWorkspace } from "@ren/client";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { fileBaseName, formatHomePath } from "../links";
import type { LocationKind } from "../locations/location";
import { isSameOrDescendantPath, normalizeFsPath } from "../locations/locationCatalog";
import type { TerminalInfo } from "./terminalProtocol";

export interface TerminalScope {
  locationId: string | null;
  cwd: string;
  hostId?: string | null;
}

export type LocationRecord = Pick<
  RenWorkspace,
  | "id"
  | "projectId"
  | "projectDisplayName"
  | "projectCustomName"
  | "workspaceKind"
  | "workspaceDirectory"
  | "worktreeSlug"
  | "branch"
  | "gitRuntime"
  | "archivingAt"
  | "activityAt"
>;

type LocatedProject = Pick<
  RenProject,
  "projectId" | "projectKind" | "projectRootPath" | "projectDisplayName" | "projectCustomName"
>;

export interface LocationSources {
  locations: readonly LocationRecord[];
  projects: readonly LocatedProject[];
  scopeCwd: string | null;
}

export interface TerminalLocationSummary {
  label: string;
  kind: LocationKind;
}

export interface TerminalLocation {
  key: string;
  scope: TerminalScope;
  kind: LocationKind;
  label: string;
  detail: string | null;
  path: string;
}

export interface TerminalLocationSections {
  current: TerminalLocation | null;
  worktrees: TerminalLocation[];
  home: TerminalLocation | null;
}

function projectName(project: LocatedProject): string {
  return (
    project.projectCustomName ||
    project.projectDisplayName ||
    fileBaseName(normalizeFsPath(project.projectRootPath))
  );
}

function worktreeLabel(location: LocationRecord): string {
  return (
    location.worktreeSlug ||
    location.branch ||
    fileBaseName(normalizeFsPath(location.workspaceDirectory))
  );
}

function projectLabel(
  location: LocationRecord | null,
  project: LocatedProject | null | undefined,
): string | null {
  if (project) return projectName(project);
  return location?.projectCustomName || location?.projectDisplayName || null;
}

function findContaining<T>(
  entries: readonly T[],
  dir: string,
  rootOf: (entry: T) => string | null | undefined,
): { entry: T; depth: number } | null {
  let best: { entry: T; depth: number } | null = null;
  for (const entry of entries) {
    const root = normalizeFsPath(rootOf(entry));
    if (root.length <= (best?.depth ?? 0) || (dir !== root && !dir.startsWith(`${root}/`)))
      continue;
    best = { entry, depth: root.length };
  }
  return best;
}

function locateDir(dir: string, sources: Omit<LocationSources, "scopeCwd">) {
  const location = findContaining(sources.locations, dir, (w) => w.workspaceDirectory);
  const project = findContaining(sources.projects, dir, (p) => p.projectRootPath);
  if (!location || (project && project.depth > location.depth)) {
    return { location: null, project: project?.entry ?? null };
  }
  return {
    location: location.entry,
    project: sources.projects.find((p) => p.projectId === location.entry.projectId) ?? null,
  };
}

export function summarizeTerminalLocation(
  terminal: Pick<TerminalInfo, "cwd">,
  sources: LocationSources,
  homeDir: string | null,
): TerminalLocationSummary | null {
  const dir = normalizeFsPath(terminal.cwd);
  if (!dir) return null;
  if (dir === homeDir) return { label: "~", kind: "directory" };
  const { location, project } = locateDir(dir, sources);
  const isWorktree = location?.workspaceKind === "worktree";
  if (isWorktree && location.worktreeSlug)
    return { label: location.worktreeSlug, kind: "worktree" };
  if (project?.projectKind !== "git" || location?.workspaceKind === "directory") {
    return { label: fileBaseName(dir), kind: "directory" };
  }
  const branch = location?.gitRuntime?.currentBranch || location?.branch || "main";
  const scopeDir = normalizeFsPath(sources.scopeCwd);
  const sameProject =
    scopeDir !== "" && locateDir(scopeDir, sources).project?.projectId === project.projectId;
  return {
    label: sameProject ? branch : `${projectName(project)} / ${branch}`,
    kind: isWorktree ? "worktree" : "main",
  };
}

function describeDir(
  dir: string,
  sources: Omit<LocationSources, "scopeCwd">,
): Pick<TerminalLocation, "kind" | "label" | "detail" | "path"> {
  const { location, project } = locateDir(dir, sources);
  const detail = projectLabel(location, project);
  const describe = (kind: LocationKind, label: string) => ({
    kind,
    label,
    detail: detail === label ? null : detail,
    path: formatHomePath(dir),
  });
  if (location?.workspaceKind === "worktree") return describe("worktree", worktreeLabel(location));
  if (project?.projectKind !== "git" || location?.workspaceKind === "directory") {
    return describe("directory", fileBaseName(dir));
  }
  const atRoot = dir === normalizeFsPath(project.projectRootPath);
  return describe("main", atRoot ? projectName(project) : fileBaseName(dir));
}

export function buildTerminalLocations(input: {
  scope: TerminalScope | null;
  locationSources: Omit<LocationSources, "scopeCwd">;
  homeDir: string | null;
  hostId?: string | null | undefined;
  translator?: Translator;
}): TerminalLocationSections {
  const activeTranslator = input.translator ?? i18n();
  const hostField = input.hostId ? { hostId: input.hostId } : {};
  const { projects } = input.locationSources;
  const projectById = new Map(projects.map((p) => [p.projectId, p]));
  const active = input.locationSources.locations.filter(
    (w) => !w.archivingAt && normalizeFsPath(w.workspaceDirectory) !== "",
  );
  const worktrees = active
    .filter((w) => w.workspaceKind === "worktree")
    .sort((a, b) => {
      const byActivity = (b.activityAt ?? "").localeCompare(a.activityAt ?? "");
      if (byActivity !== 0) return byActivity;
      const byLabel = worktreeLabel(a).localeCompare(worktreeLabel(b), undefined, {
        sensitivity: "base",
      });
      if (byLabel !== 0) return byLabel;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((w): TerminalLocation => {
      const dir = normalizeFsPath(w.workspaceDirectory);
      const project = w.projectId ? projectById.get(w.projectId) : undefined;
      return {
        key: dir,
        scope: { locationId: w.id, cwd: dir, ...hostField },
        kind: "worktree",
        label: worktreeLabel(w),
        detail: projectLabel(w, project),
        path: formatHomePath(dir),
      };
    });

  const exactLocationId = (dir: string) =>
    active.find((w) => normalizeFsPath(w.workspaceDirectory) === dir)?.id ?? null;
  const scopeMatchesHost =
    Boolean(input.scope) && (input.scope?.hostId ?? null) === (input.hostId ?? null);
  const homeCwd = input.homeDir ?? "~";
  const homeRow: TerminalLocation = {
    key: homeCwd,
    scope: {
      locationId: exactLocationId(homeCwd),
      cwd: homeCwd,
      ...hostField,
    },
    kind: "directory",
    label: activeTranslator.t("terminals.locations.home"),
    detail: "~",
    path: "~",
  };

  const currentDir = scopeMatchesHost ? normalizeFsPath(input.scope?.cwd) : "";
  const own = input.scope?.locationId
    ? active.find((w) => w.id === input.scope?.locationId)
    : undefined;
  const current: TerminalLocation | null = currentDir
    ? {
        ...([...worktrees, homeRow].find((row) => row.key === currentDir) ??
          describeDir(currentDir, input.locationSources)),
        key: currentDir,
        scope: {
          locationId:
            own && isSameOrDescendantPath(currentDir, own.workspaceDirectory)
              ? own.id
              : exactLocationId(currentDir),
          cwd: currentDir,
          ...hostField,
        },
      }
    : null;

  const seen = new Set<string>([currentDir]);
  const fresh = (location: TerminalLocation) => {
    if (seen.has(location.key)) return false;
    seen.add(location.key);
    return true;
  };
  return {
    current,
    worktrees: worktrees.filter(fresh),
    home: fresh(homeRow) ? homeRow : null,
  };
}
