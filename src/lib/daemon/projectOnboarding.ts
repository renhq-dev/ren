import type { RenProject } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatHomePath, normalizePosixPath } from "../links";

export type CloneRequest = Required<Parameters<DaemonClient["cloneGithubProject"]>[0]>;
export type CloneProtocol = CloneRequest["cloneProtocol"];
export type NewDirectoryRequest = Parameters<DaemonClient["createProjectDirectory"]>[0];

export interface OnboardedLocation {
  location: NewThreadLocation;
  project: RenProject;
}

export function parseDirectoryPath(
  raw: string,
  field?: string,
  translator: Translator = i18n(),
): string {
  const fieldLabel = field ?? translator.t("locations.onboarding.field.path");
  const path = normalizePosixPath(raw);
  if (!path)
    throw new Error(
      translator.t("locations.onboarding.error.fieldRequired", { field: fieldLabel }),
    );
  if (path !== "~" && !path.startsWith("/") && !path.startsWith("~/")) {
    throw new Error(translator.t("locations.onboarding.error.pathPrefix", { field: fieldLabel }));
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
  translator: Translator,
): Error {
  if (payload.errorCode === "directory_not_found") {
    return new Error(
      translator.t("locations.onboarding.error.noDirectoryAt", { path: shortDisplayPath(path) }),
    );
  }
  return new Error(payload.error || fallback);
}

export async function addLocalProject(
  daemon: Pick<DaemonClient, "addProject">,
  rawPath: string,
  translator: Translator = i18n(),
): Promise<OnboardedLocation> {
  const path = parseDirectoryPath(rawPath, undefined, translator);
  const res = await daemon.addProject(path);
  if (res.error || !res.project) {
    throw rejection(
      res,
      path,
      translator.t("locations.onboarding.error.addProjectFailed"),
      translator,
    );
  }
  return projectLocation(res.project);
}

export async function cloneGithubRepo(
  daemon: Pick<DaemonClient, "cloneGithubProject">,
  request: CloneRequest,
  translator: Translator = i18n(),
): Promise<OnboardedLocation> {
  const res = await daemon.cloneGithubProject(request);
  if (res.error || !res.project) {
    throw new Error(
      res.error || translator.t("locations.onboarding.error.cloneFailed", { repo: request.repo }),
    );
  }
  return projectLocation(res.project);
}

export async function createDirectoryProject(
  daemon: Pick<DaemonClient, "createProjectDirectory">,
  request: NewDirectoryRequest,
  translator: Translator = i18n(),
): Promise<OnboardedLocation> {
  const res = await daemon.createProjectDirectory(request);
  if (!res.error && res.project) return projectLocation(res.project);
  const target = shortDisplayPath(`${request.parentPath.replace(/\/+$/, "")}/${request.name}`);
  if (res.errorCode === "directory_exists") {
    throw new Error(translator.t("locations.onboarding.error.alreadyExists", { path: target }));
  }
  if (res.errorCode === "parent_directory_not_found") {
    throw new Error(
      translator.t("locations.onboarding.error.noDirectoryAt", {
        path: shortDisplayPath(request.parentPath),
      }),
    );
  }
  if (res.errorCode === "permission_denied") {
    throw new Error(translator.t("locations.onboarding.error.noPermission", { path: target }));
  }
  throw new Error(
    res.error || translator.t("locations.onboarding.error.createFailed", { path: target }),
  );
}
