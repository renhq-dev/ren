import type { RenProject } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  normalizeFsPath,
  projectNewThreadLocation,
  shortDisplayPath,
  type NewThreadCatalog,
} from "./locationCatalog";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";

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

interface GithubRepoRef {
  repo: string;
  protocol: CloneProtocol | null;
}

export interface OnboardedLocation {
  location: NewThreadLocation;
  project: RenProject;
}

const REPO_URL =
  /^(?:(https?:\/\/(?:www\.)?|)github\.com\/|(git@github\.com:|ssh:\/\/git@github\.com\/))(.+)$/i;
const REPO_PATH = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/;

export function parseGithubRepo(raw: string): GithubRepoRef | null {
  const trimmed = raw
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  const url = trimmed.match(REPO_URL);
  const path = (url ? url[3] : trimmed).replace(/\.git$/, "");
  const match = path.match(REPO_PATH);
  if (!match || match[2] === "." || match[2] === "..") return null;
  const protocol = url ? (url[2] ? "ssh" : "https") : null;
  return { repo: `${match[1]}/${match[2]}`, protocol };
}

export function parseDirectoryPath(raw: string, field = "Path"): string {
  const path = normalizeFsPath(raw);
  if (!path) throw new Error(`${field} is required.`);
  if (path !== "~" && !path.startsWith("/") && !path.startsWith("~/")) {
    throw new Error(`${field} must start with / or ~/.`);
  }
  return path;
}

export function typedDirectoryPath(raw: string): string | null {
  try {
    return parseDirectoryPath(raw);
  } catch {
    return null;
  }
}

export function describeDirectory(found: { isGit: boolean; branch: string | null }): string {
  if (!found.isGit) return "Directory";
  return found.branch ? `Git repository on ${found.branch}` : "Git repository";
}

export function parseCloneRequest(input: {
  repository: string;
  targetDirectory: string;
  protocol: CloneProtocol;
}): CloneRequest {
  if (!input.repository.trim()) throw new Error("Repository is required.");
  const ref = parseGithubRepo(input.repository);
  if (!ref) throw new Error("Enter a repository as owner/repo or a GitHub URL.");
  return {
    repo: ref.repo,
    targetDirectory: parseDirectoryPath(input.targetDirectory, "Directory"),
    cloneProtocol: ref.protocol ?? input.protocol,
  };
}

export function parseNewDirectory(input: {
  directoryName: string;
  parentDirectory: string;
}): NewDirectoryRequest {
  const name = input.directoryName.trim();
  if (!name) throw new Error("Name is required.");
  if (name === "." || name === ".." || /[/\\\0]/.test(name)) {
    throw new Error("Name must be one directory name, without slashes.");
  }
  return { parentPath: parseDirectoryPath(input.parentDirectory, "Directory"), name };
}

export function suggestCloneDirectory(catalog: NewThreadCatalog): string {
  for (const group of catalog.activeGroups) {
    const root = catalog.projectById.get(group.projectId)?.rootPath ?? "";
    const parent = root.slice(0, root.lastIndexOf("/"));
    if (group.isGit && parent) return parent;
  }
  return "";
}

function projectLocation(project: RenProject): OnboardedLocation {
  const { projectId, projectRootPath: rootPath, projectKind, projectDisplayName: label } = project;
  return {
    project,
    location: projectNewThreadLocation({
      projectId,
      label,
      rootPath,
      isGit: projectKind === "git",
    }),
  };
}

function rejection(
  payload: { error: string | null; errorCode?: string | null },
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
