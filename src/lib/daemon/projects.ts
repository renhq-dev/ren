import type { Accessor, Setter } from "solid-js";
import type { RenAgent, RenApi, RenProject, RenProjectUpdate, RenWorkspace } from "@ren/client";
import type { DaemonClient, PathInspection } from "@ren/client/internal/daemon-client";
import { i18n } from "../i18n/runtime";
import { rawIdFromKey, type HostConnection, type HostId, type HostKeyInput } from "./hostRef";
import { subscribeScopedEvent, type ManagedSub } from "./clientSubscriptions";
import {
  addLocalProject,
  cloneGithubRepo,
  createDirectoryProject,
  type CloneRequest,
  type NewDirectoryRequest,
  type OnboardedLocation,
} from "./projectOnboarding";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";

type WriteInput = Parameters<DaemonClient["writeProjectConfig"]>[0];
export type ProjectConfig = WriteInput["config"];
type ProjectConfigRevision = NonNullable<WriteInput["expectedRevision"]>;
type ReadResult = Awaited<ReturnType<DaemonClient["readProjectConfig"]>>;
export type ProjectConfigError = Extract<ReadResult, { ok: false }>["error"];

export interface ProjectConfigSnapshot {
  config: ProjectConfig | null;
  revision: ProjectConfigRevision | null;
}

type ProjectConfigResult =
  | ({ ok: true } & ProjectConfigSnapshot)
  | { ok: false; error: ProjectConfigError };

const SUGGESTION_LIMIT = 30;

type GithubRepository = Pick<
  Awaited<ReturnType<DaemonClient["searchGithubRepositories"]>>["repositories"][number],
  "nameWithOwner" | "description"
>;

export interface ProjectsHost {
  projects: () => RenProject[];
  locations: () => RenWorkspace[];
  threads: () => RenAgent[];
  refreshProjects: () => void;
  addProject: (path: string) => Promise<NewThreadLocation>;
  cloneProject: (request: CloneRequest) => Promise<NewThreadLocation>;
  createDirectory: (request: NewDirectoryRequest) => Promise<NewThreadLocation>;
  setWorktreeBaseBranch: (worktreeId: HostKeyInput, baseRef: string) => Promise<void>;
  suggestBranches: (cwd: string, query: string, exact?: boolean) => Promise<string[]>;
  suggestDirectories: (query: string) => Promise<string[]>;
  inspectPath: (path: string) => Promise<PathInspection>;
  searchRepositories: (query: string) => Promise<GithubRepository[]>;
  renameProject: (projectId: string, customName: string | null) => Promise<void>;
  setDefaultBaseBranch: (projectId: string, branch: string) => Promise<void>;
  removeProject: (projectId: string, options?: { force?: boolean }) => Promise<void>;
  readProjectConfig: (rootPath: string) => Promise<ProjectConfigResult>;
  writeProjectConfig: (
    rootPath: string,
    config: ProjectConfig,
    revision: ProjectConfigRevision | null,
  ) => Promise<ProjectConfigResult>;
}

function applyProjectUpdate(prev: RenProject[], update: RenProjectUpdate): RenProject[] {
  if (update.kind === "remove") {
    return prev.some((p) => p.projectId === update.projectId)
      ? prev.filter((p) => p.projectId !== update.projectId)
      : prev;
  }
  const index = prev.findIndex((p) => p.projectId === update.project.projectId);
  if (index < 0) return [...prev, update.project];
  const next = prev.slice();
  next[index] = update.project;
  return next;
}

export function observeProjects(
  api: RenApi,
  isCurrent: () => boolean,
  setProjects: Setter<RenProject[]>,
  onError?: () => void,
): ManagedSub {
  return subscribeScopedEvent(
    api,
    "project.update",
    (msg) => {
      if (!isCurrent() || msg.type !== "project.update") return;
      setProjects((prev) => applyProjectUpdate(prev, msg.payload));
    },
    onError,
  );
}

interface ProjectsHostDeps<C extends HostConnection> {
  hostId?: HostId | null;
  connection: () => C | null;
  projects: Accessor<RenProject[]>;
  setProjects: Setter<RenProject[]>;
  locations: Accessor<RenWorkspace[]>;
  threads: Accessor<RenAgent[]>;
  upsertLocation: (location: RenWorkspace) => void;
  refreshLocations: () => Promise<void>;
  refreshThreads: () => Promise<void>;
}

export function createProjectsHost<C extends HostConnection>(
  deps: ProjectsHostDeps<C>,
): ProjectsHost {
  const requireConnection = (): C => {
    const conn = deps.connection();
    if (!conn) throw new Error(i18n().t("errors.common.notConnected"));
    return conn;
  };

  const isCurrent = (conn: C) => deps.connection() === conn;

  const refreshProjects = (conn: C) =>
    void conn.api.projects
      .list()
      .then((res) => {
        if (isCurrent(conn)) deps.setProjects(res.projects);
      })
      .catch(() => {});

  const scopeLocation = (location: NewThreadLocation): NewThreadLocation => {
    if (!deps.hostId || location.kind === "workspace") return location;
    return { ...location, serverId: deps.hostId };
  };

  const adoptLocation = (conn: C, onboarded: OnboardedLocation): NewThreadLocation => {
    const { project, location } = onboarded;
    const scoped = scopeLocation(location);
    if (!isCurrent(conn)) return scoped;
    deps.setProjects((prev) => [project, ...prev.filter((p) => p.projectId !== project.projectId)]);
    void deps.refreshLocations();
    refreshProjects(conn);
    return scoped;
  };

  const addProject = async (path: string) => {
    const conn = requireConnection();
    return adoptLocation(conn, await addLocalProject(conn.daemon, path));
  };

  const cloneProject = async (request: CloneRequest) => {
    const conn = requireConnection();
    return adoptLocation(conn, await cloneGithubRepo(conn.daemon, request));
  };

  const createDirectory = async (request: NewDirectoryRequest) => {
    const conn = requireConnection();
    return adoptLocation(conn, await createDirectoryProject(conn.daemon, request));
  };

  const renameProject = async (projectId: string, customName: string | null) => {
    const conn = requireConnection();
    const res = await conn.daemon.renameProject(projectId, customName);
    if (!isCurrent(conn)) return;
    deps.setProjects((prev) =>
      prev.map((p) =>
        p.projectId === projectId
          ? {
              ...p,
              projectCustomName: res.customName,
              ...(res.customName ? { projectDisplayName: res.customName } : {}),
            }
          : p,
      ),
    );
    refreshProjects(conn);
    void deps.refreshLocations();
  };

  const setDefaultBaseBranch = async (projectId: string, branch: string) => {
    const conn = requireConnection();
    const { defaultBaseBranch } = await conn.daemon.setProjectDefaultBaseBranch(
      projectId,
      branch.trim() || null,
    );
    if (!isCurrent(conn)) return;
    deps.setProjects((prev) =>
      prev.map((p) =>
        p.projectId === projectId ? { ...p, projectDefaultBaseBranch: defaultBaseBranch } : p,
      ),
    );
  };

  const removeProject = async (projectId: string, options: { force?: boolean } = {}) => {
    const conn = requireConnection();
    await conn.daemon.removeProject(projectId, { force: options.force === true });
    if (!isCurrent(conn)) return;
    deps.setProjects((prev) => prev.filter((p) => p.projectId !== projectId));
    refreshProjects(conn);
    void deps.refreshThreads();
  };

  const readProjectConfig = async (rootPath: string): Promise<ProjectConfigResult> => {
    const res = await requireConnection().daemon.readProjectConfig(rootPath);
    return res.ok ? { ok: true, config: res.config, revision: res.revision } : res;
  };

  const writeProjectConfig = async (
    rootPath: string,
    config: ProjectConfig,
    expectedRevision: ProjectConfigRevision | null,
  ): Promise<ProjectConfigResult> => {
    const res = await requireConnection().daemon.writeProjectConfig({
      repoRoot: rootPath,
      config,
      expectedRevision,
    });
    return res.ok ? { ok: true, config: res.config, revision: res.revision } : res;
  };

  const setWorktreeBaseBranch = async (worktreeId: HostKeyInput, rawBaseRef: string) => {
    const requested = rawBaseRef.trim();
    if (!requested) throw new Error(i18n().t("locations.projects.error.baseBranchRequired"));
    const conn = requireConnection();
    const rawWorktreeId = rawIdFromKey(worktreeId);
    const { baseRef } = await conn.daemon.setWorkspaceBaseBranch({
      workspaceId: rawWorktreeId,
      baseRef: requested,
    });
    if (!isCurrent(conn)) return;
    const worktree = deps.locations().find((w) => w.id === rawWorktreeId);
    if (worktree) deps.upsertLocation({ ...worktree, baseBranch: baseRef ?? requested });
    void deps.refreshLocations();
  };

  const suggestBranches = async (cwd: string, query: string, exact = false): Promise<string[]> => {
    const res = await requireConnection().daemon.getBranchSuggestions({
      cwd,
      query,
      limit: SUGGESTION_LIMIT,
      ...(exact ? { refMode: "exact" as const } : {}),
    });
    if (res.error) throw new Error(res.error);
    return res.branches;
  };

  const suggestDirectories = async (query: string): Promise<string[]> => {
    const res = await requireConnection().daemon.getDirectorySuggestions({
      query,
      limit: SUGGESTION_LIMIT,
    });
    if (res.error) throw new Error(res.error);
    return res.directories;
  };

  const inspectPath = async (path: string) => requireConnection().daemon.inspectPath(path);

  const searchRepositories = async (query: string) => {
    const res = await requireConnection().daemon.searchGithubRepositories({
      query,
      limit: SUGGESTION_LIMIT,
    });
    if (res.error) throw new Error(res.error);
    return res.repositories;
  };

  return {
    projects: deps.projects,
    locations: deps.locations,
    threads: deps.threads,
    refreshProjects: () => {
      const conn = deps.connection();
      if (conn) refreshProjects(conn);
    },
    addProject,
    cloneProject,
    createDirectory,
    setWorktreeBaseBranch,
    suggestBranches,
    suggestDirectories,
    inspectPath,
    searchRepositories,
    renameProject,
    setDefaultBaseBranch,
    removeProject,
    readProjectConfig,
    writeProjectConfig,
  };
}
