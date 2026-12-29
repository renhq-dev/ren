import {
  OnboardingFieldError,
  parseDirectoryPath,
  type CloneProtocol,
  type CloneRequest,
  type NewDirectoryRequest,
} from "../daemon/projectOnboarding";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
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
  const path = (url?.[3] ?? trimmed).replace(/\.git$/, "");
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

export function describeDirectory(
  found: { isGit: boolean; branch: string | null },
  translator: Translator = i18n(),
): string {
  if (!found.isGit) return translator.t("locations.kind.directory");
  return found.branch
    ? translator.t("locations.onboarding.gitRepoOnBranch", { branch: found.branch })
    : translator.t("locations.onboarding.gitRepo");
}

export function parseCloneRequest(
  input: {
    repository: string;
    targetDirectory: string;
    protocol: CloneProtocol;
  },
  translator: Translator = i18n(),
): CloneRequest {
  if (!input.repository.trim()) {
    throw new OnboardingFieldError(
      "repository",
      translator.t("locations.onboarding.error.repoRequired"),
    );
  }
  const ref = parseGithubRepo(input.repository);
  if (!ref)
    throw new OnboardingFieldError(
      "repository",
      translator.t("locations.onboarding.error.repoInvalid"),
    );
  return {
    repo: ref.repo,
    targetDirectory: parseDirectoryPath(
      input.targetDirectory,
      translator.t("locations.onboarding.destinationDirectory"),
      translator,
      "targetDirectory",
    ),
    cloneProtocol: ref.protocol ?? input.protocol,
  };
}

export function parseNewDirectory(
  input: {
    directoryName: string;
    parentDirectory: string;
  },
  translator: Translator = i18n(),
): NewDirectoryRequest {
  const name = input.directoryName.trim();
  if (!name)
    throw new OnboardingFieldError(
      "directoryName",
      translator.t("locations.onboarding.error.nameRequired"),
    );
  if (name === "." || name === ".." || /[/\\\0]/.test(name)) {
    throw new OnboardingFieldError(
      "directoryName",
      translator.t("locations.onboarding.error.nameInvalid"),
    );
  }
  return {
    parentPath: parseDirectoryPath(
      input.parentDirectory,
      translator.t("locations.onboarding.parentDirectory"),
      translator,
      "parentDirectory",
    ),
    name,
  };
}

export function suggestCloneDirectory(catalog: NewThreadCatalog): string {
  for (const group of catalog.activeGroups) {
    const root = catalog.projectById.get(group.projectId)?.rootPath ?? "";
    const parent = root.slice(0, root.lastIndexOf("/"));
    if (group.isGit && parent) return parent;
  }
  return "";
}
