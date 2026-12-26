import type { RenWorkspace } from "@ren/client";
import {
  newThreadLocationKind,
  parseRepoRemote,
  resolveThreadLocation,
  type ThreadLocationInfo,
} from "./location";
import { isLocationValid, resolvePendingLocation, type NewThreadCatalog } from "./locationCatalog";
import type { NewWorktreeOptions } from "./worktreeOptions";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";

export function draftDetailsEmpty(translator: Translator = i18n()): string {
  return translator.t("locations.draft.chooseToSeeDetails");
}

type DraftWorktreeBaseKind = "pr" | "branch";

export interface DraftWorktreeBase {
  kind: DraftWorktreeBaseKind;
  label: string;
  value: string;
}

export interface DraftDetails {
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
  const group = projectId ? catalog.activeGroups.find((g) => g.projectId === projectId) : undefined;
  for (const entry of group?.locations ?? []) {
    const remote = parseRepoRemote(entry.location.gitRuntime?.remoteUrl);
    if (remote) return remote;
  }
  return null;
}

export function resolveDraftDetails(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  worktreeOptions: NewWorktreeOptions | null,
  translator: Translator = i18n(),
): DraftDetails | null {
  if (!location || !isLocationValid(location, catalog)) return null;
  const { projectId, projectLabel } = resolvePendingLocation(location, catalog);
  const existingLocation =
    location.kind === "workspace"
      ? (catalog.locationById.get(location.workspaceId)?.location ?? null)
      : null;

  if (existingLocation) {
    const info = resolveThreadLocation(
      { cwd: existingLocation.workspaceDirectory },
      existingLocation,
      translator,
    );
    return (
      info && {
        location: info,
        locationRecord: existingLocation,
        projectId,
        projectLabel,
        worktreeBase: null,
      }
    );
  }

  const remote = projectRemote(catalog, projectId);
  const project = projectId ? catalog.projectById.get(projectId) : undefined;
  const repo = {
    rootPath: project?.rootPath ?? "",
    repoLabel: projectLabel,
    repoSlug: remote?.slug ?? null,
    repoUrl: remote?.url ?? null,
    repoHost: remote?.host ?? null,
  };

  if (location.kind === "worktree") {
    return {
      location: {
        ...repo,
        branch: null,
        kind: "worktree",
        pathLabel: translator.t("locations.worktree.new"),
        isGit: true,
        isDirty: null,
        aheadCount: 0,
        behindCount: 0,
        diffStat: null,
        rawCwd: "",
      },
      locationRecord: null,
      projectId,
      projectLabel,
      worktreeBase: draftWorktreeBase(worktreeOptions, translator),
    };
  }

  const info = resolveThreadLocation(
    { cwd: location.kind === "directory" ? location.directoryPath : "" },
    null,
    translator,
  );
  if (!info) return null;
  return {
    location: {
      ...info,
      ...(project ? repo : {}),
      kind: newThreadLocationKind(location, catalog),
      isGit: Boolean(project?.isGit),
    },
    locationRecord: null,
    projectId,
    projectLabel,
    worktreeBase: null,
  };
}
