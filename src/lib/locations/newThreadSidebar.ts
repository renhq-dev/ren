import type { RenWorkspace } from "@ren/client";
import {
  newThreadLocationKind,
  parseRepoRemote,
  describeCheckout,
  repoFields,
  type ThreadLocationInfo,
} from "./location";
import {
  isLocationValid,
  projectLocations,
  resolvePendingLocation,
  type NewThreadCatalog,
} from "./locationCatalog";
import type { NewWorktreeOptions } from "./worktreeOptions";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";

export function emptyDraftSidebarMessage(translator: Translator = i18n()): string {
  return translator.t("locations.draft.chooseToSeeDetails");
}

type DraftWorktreeBaseKind = "pr" | "branch";

export interface DraftWorktreeBase {
  kind: DraftWorktreeBaseKind;
  label: string;
  value: string;
}

export interface DraftSidebarInfo {
  location: ThreadLocationInfo;
  locationRecord: RenWorkspace | null;
  projectId: string | null;
  projectLabel: string;
  worktreeBase: DraftWorktreeBase | null;
}

export function draftWorktreeBase(
  options: NewWorktreeOptions | null,
  translator: Translator = i18n(),
): DraftWorktreeBase {
  if (options?.mode === "checkout-branch") {
    return { kind: "branch", label: translator.t("locations.draft.branch"), value: options.branch };
  }
  if (options?.mode === "checkout-pr") {
    return {
      kind: "pr",
      label: translator.t("locations.draft.pullRequest"),
      value: translator.t("locations.draft.prNumber", { number: String(options.prNumber) }),
    };
  }
  return {
    kind: "branch",
    label: translator.t("locations.draft.baseBranch"),
    value: options?.baseBranch || translator.t("locations.draft.defaultBranch"),
  };
}

function projectRemote(catalog: NewThreadCatalog, projectId: string | null) {
  if (!projectId) return null;
  for (const entry of projectLocations(catalog, projectId)) {
    const remote = parseRepoRemote(entry.location.gitRuntime?.remoteUrl);
    if (remote) return remote;
  }
  return null;
}

export function resolveDraftSidebarInfo(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  worktreeOptions: NewWorktreeOptions | null,
  translator: Translator = i18n(),
): DraftSidebarInfo | null {
  if (!location || !isLocationValid(location, catalog)) return null;
  const { projectId, projectLabel } = resolvePendingLocation(location, catalog);
  const locationRecord =
    location.kind === "workspace"
      ? (catalog.locationById.get(location.workspaceId)?.location ?? null)
      : null;
  const cwd = location.kind === "directory" ? location.directoryPath : "";
  const info = describeCheckout(cwd, locationRecord, translator);
  const draft = { location: info, locationRecord, projectId, projectLabel, worktreeBase: null };
  if (locationRecord) return draft;

  const project = projectId ? catalog.projectById.get(projectId) : undefined;
  const planned = location.kind === "worktree";
  return {
    ...draft,
    location: {
      ...info,
      ...(project
        ? {
            rootPath: project.rootPath,
            repoLabel: projectLabel,
            ...repoFields(projectRemote(catalog, projectId)),
          }
        : {}),
      kind: newThreadLocationKind(location, catalog),
      pathLabel: planned ? translator.t("locations.worktree.new") : info.pathLabel,
      isGit: Boolean(project?.isGit),
    },
    worktreeBase: planned ? draftWorktreeBase(worktreeOptions, translator) : null,
  };
}
