import type { RenProject } from "@ren/client";
import { type DaemonClient, ProjectAddError } from "@ren/client/internal/daemon-client";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { normalizePosixPath, shortDisplayPath } from "../links";

export { ProjectAddError };

export type CloneRequest = Required<Parameters<DaemonClient["cloneGithubProject"]>[0]>;
export type CloneProtocol = CloneRequest["cloneProtocol"];
export type NewDirectoryRequest = Parameters<DaemonClient["createProjectDirectory"]>[0];

export type OnboardingErrorField =
  | "path"
  | "repository"
  | "targetDirectory"
  | "directoryName"
  | "parentDirectory";

export class OnboardingFieldError extends Error {
  readonly field: OnboardingErrorField;

  constructor(field: OnboardingErrorField, message: string, options?: ErrorOptions) {
    super(message, options);
    this.field = field;
  }
}

export interface OnboardedLocation {
  location: NewThreadLocation;
  project: RenProject;
}

export function parseDirectoryPath(
  raw: string,
  field?: string,
  translator: Translator = i18n(),
  fieldKey: OnboardingErrorField = "path",
): string {
  const fieldLabel = field ?? translator.t("locations.onboarding.field.path");
  const path = normalizePosixPath(raw);
  if (!path)
    throw new OnboardingFieldError(
      fieldKey,
      translator.t("locations.onboarding.error.fieldRequired", { field: fieldLabel }),
    );
  if (path !== "~" && !path.startsWith("/") && !path.startsWith("~/")) {
    throw new OnboardingFieldError(
      fieldKey,
      translator.t("locations.onboarding.error.pathPrefix", { field: fieldLabel }),
    );
  }
  return path;
}

function projectLocation(project: RenProject): OnboardedLocation {
  const { projectId, projectRootPath: rootPath, projectKind, projectDisplayName: label } = project;
  const location: NewThreadLocation =
    projectKind === "git"
      ? { kind: "worktree", projectId, label }
      : { kind: "directory", projectId, directoryPath: rootPath, label };
  return { project, location };
}

export async function addLocalProject(
  daemon: Pick<DaemonClient, "addProject">,
  rawPath: string,
  translator: Translator = i18n(),
): Promise<OnboardedLocation> {
  const path = parseDirectoryPath(rawPath, undefined, translator, "path");
  try {
    return projectLocation((await daemon.addProject(path)).project);
  } catch (error) {
    if (!(error instanceof ProjectAddError)) throw error;
    if (error.errorCode === "directory_not_found") {
      throw new OnboardingFieldError(
        "path",
        translator.t("locations.onboarding.error.noDirectoryAt", { path: shortDisplayPath(path) }),
        { cause: error },
      );
    }
    throw new OnboardingFieldError(
      "path",
      error.reason || translator.t("locations.onboarding.error.addProjectFailed"),
      { cause: error },
    );
  }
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
    throw new OnboardingFieldError(
      "directoryName",
      translator.t("locations.onboarding.error.alreadyExists", { path: target }),
    );
  }
  if (res.errorCode === "parent_directory_not_found") {
    throw new OnboardingFieldError(
      "parentDirectory",
      translator.t("locations.onboarding.error.noDirectoryAt", {
        path: shortDisplayPath(request.parentPath),
      }),
    );
  }
  if (res.errorCode === "permission_denied") {
    throw new OnboardingFieldError(
      "parentDirectory",
      translator.t("locations.onboarding.error.noPermission", { path: target }),
    );
  }
  throw new Error(
    res.error || translator.t("locations.onboarding.error.createFailed", { path: target }),
  );
}
