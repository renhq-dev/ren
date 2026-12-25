import type { RenProject } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { formatHomePath, normalizePosixPath } from "../links";

export type CloneProtocol = "https" | "ssh";

export interface CloneRequest {
  repo: string;
  targetDirectory: string;
  cloneProtocol: CloneProtocol;
}

export interface NewDirectoryRequest {
  parentPath: string;
  name: string;
}

export interface OnboardedLocation {
  location: NewThreadLocation;
  project: RenProject;
}

export function parseDirectoryPath(raw: string, field = "Path"): string {
  const path = normalizePosixPath(raw);
  if (!path) throw new Error(`${field} is required.`);
  if (path !== "~" && !path.startsWith("/") && !path.startsWith("~/")) {
    throw new Error(`${field} must start with / or ~/.`);
  }
  return path;
}

function shortDisplayPath(rawPath: string): string {
  return formatHomePath(normalizePosixPath(rawPath));
}

function projectLocation(project: RenProject): OnboardedLocation {
  const { projectId, projectRootPath: rootPath, projectKind, projectDisplayName: label } = project;
  const location: NewThreadLocation =
    projectKind === "git"
      ? { kind: "worktree", projectId, label }
      : { kind: "directory", projectId, directoryPath: rootPath, label };
  return { project, location };
}

function rejection(
  payload: { error: string | null; errorCode?: string | null | undefined },
  path: string,
  fallback: string,
): Error {
  if (payload.errorCode === "directory_not_found") {
    return new Error(`No directory at ${shortDisplayPath(path)}.`);
  }
  return new Error(payload.error || fallback);
}

export async function addLocalProject(
  daemon: Pick<DaemonClient, "addProject">,
  rawPath: string,
): Promise<OnboardedLocation> {
  const path = parseDirectoryPath(rawPath);
  const res = await daemon.addProject(path);
  if (res.error || !res.project) throw rejection(res, path, "Couldn't add the project.");
  return projectLocation(res.project);
}

export async function cloneGithubRepo(
  daemon: Pick<DaemonClient, "cloneGithubProject">,
  request: CloneRequest,
): Promise<OnboardedLocation> {
  const res = await daemon.cloneGithubProject(request);
  if (res.error || !res.project) {
    throw new Error(res.error || `Couldn't clone ${request.repo}.`);
  }
  return projectLocation(res.project);
}

export async function createDirectoryProject(
  daemon: Pick<DaemonClient, "createProjectDirectory">,
  request: NewDirectoryRequest,
): Promise<OnboardedLocation> {
  const res = await daemon.createProjectDirectory(request);
  if (!res.error && res.project) return projectLocation(res.project);
  const target = shortDisplayPath(`${request.parentPath.replace(/\/+$/, "")}/${request.name}`);
  if (res.errorCode === "directory_exists") throw new Error(`${target} already exists.`);
  if (res.errorCode === "parent_directory_not_found") {
    throw new Error(`No directory at ${shortDisplayPath(request.parentPath)}.`);
  }
  if (res.errorCode === "permission_denied") throw new Error(`No permission to create ${target}.`);
  throw new Error(res.error || `Couldn't create ${target}.`);
}
