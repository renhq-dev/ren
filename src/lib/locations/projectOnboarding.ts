import {
  parseDirectoryPath,
  type CloneProtocol,
  type CloneRequest,
  type NewDirectoryRequest,
} from "../daemon/projectOnboarding";
import type { NewThreadCatalog } from "./locationCatalog";

export type { CloneProtocol, CloneRequest, NewDirectoryRequest };

interface GithubRepoRef {
  repo: string;
  protocol: CloneProtocol | null;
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
