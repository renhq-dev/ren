import type { DraftTargetIssue } from "../composer/composerController";
import type { Thread, Location } from "../daemon/domain";
import {
  formatHarnessLabel,
  pickDefaultModel,
  resolveHarnessSwitchTarget,
  resolveModelReasoningOption,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { resolveProfileApplication, type Profile } from "../harnesses/profiles";
import { i18n } from "../i18n/runtime";
import { getLocationProjectId, type NewThreadCatalog } from "../locations/locationCatalog";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { NewThreadLocation, SidebarState } from "@ren/protocol/ren/sidebar";
import { resolveForkLocation } from "./threadActions";

type DraftHarnessOrigin = "global" | "project" | "manual";

export interface NewThreadDraft {
  text: string;
  hostId: string | null;
  hasExplicitHost?: boolean;
  location: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  folderId: string | null;
  hasExplicitFolder: boolean;
  harnessId: string | null;
  modelId: string | null;
  reasoningId: string | null;
  permissionId: string | null;
  harnessOrigin?: DraftHarnessOrigin | undefined;
  profileId?: string | null | undefined;
  instructions: string | null;
  instructionsSource: string | null;
  harnessOptions: Record<string, unknown> | null;
  carriesOptions: boolean;
  createdLocationId: string | null;
  pendingThreadId: string | null;
  pendingClientMessageId: string | null;
  pendingHadImages: boolean;
  pendingHadAttachments: boolean;
}

export const NO_CHOICE = {
  harnessId: null,
  modelId: null,
  reasoningId: null,
  permissionId: null,
  harnessOrigin: undefined,
  profileId: null,
  harnessOptions: null,
  carriesOptions: false,
  instructions: null,
  instructionsSource: null,
} satisfies Partial<NewThreadDraft>;

function savedModelId(
  entry: HarnessCatalogEntry | undefined,
  saved: string | null | undefined,
): string | null {
  if (!entry) return saved ?? null;
  if (saved && entry.models.some((model) => model.id === saved)) return saved;
  return pickDefaultModel(entry.models)?.id ?? null;
}

export function draftTargetIssue(input: {
  location: NewThreadLocation | null;
  locationValid: boolean;
  locationsSettled: boolean;
  retryProjects: (() => void) | undefined;
  harnessId: string | null;
  harnesses: readonly { harnessId: string }[];
  harnessesSettled: boolean;
}): DraftTargetIssue | null {
  const { location, harnessId, harnesses } = input;
  if (input.retryProjects && !input.locationValid) {
    const translator = i18n();
    return {
      field: "projects",
      message: translator.t("threads.draft.projectsLoadFailed"),
      action: translator.t("ui.actions.retry"),
      retry: input.retryProjects,
    };
  }
  if (location && input.locationsSettled && !input.locationValid) {
    const label = location.label?.trim();
    const translator = i18n();
    return {
      field: "location",
      message: label
        ? translator.t("threads.draft.locationUnavailableNamed", { location: label })
        : translator.t("threads.draft.locationUnavailable"),
      action: translator.t("threads.draft.chooseLocation"),
    };
  }
  if (
    harnessId &&
    input.harnessesSettled &&
    harnesses.length > 0 &&
    !harnesses.some((h) => h.harnessId === harnessId)
  ) {
    const translator = i18n();
    return {
      field: "harness",
      message: translator.t("threads.draft.harnessUnavailable", {
        harness: formatHarnessLabel(harnessId),
      }),
      action: translator.t("threads.draft.chooseHarness"),
    };
  }
  return null;
}

export function resolveGlobalDraftHarness(
  entries: readonly HarnessCatalogEntry[],
  sidebarState: Pick<SidebarState, "lastProvider" | "providerPrefs">,
) {
  const { lastProvider: lastHarnessId, providerPrefs: harnessPrefs } = sidebarState;
  const savedHarnessAvailable =
    entries.length === 0 || entries.some((e) => e.harnessId === lastHarnessId);
  const harnessId = (savedHarnessAvailable && lastHarnessId) || entries[0]?.harnessId || null;
  const pref = harnessId ? harnessPrefs[harnessId] : undefined;
  const entry = entries.find((e) => e.harnessId === harnessId);
  return {
    harnessId,
    modelId: savedModelId(entry, pref?.modelId),
    reasoningId: pref?.thinkingOptionId ?? null,
    permissionId: pref?.modeId ?? null,
    harnessOrigin: "global" as const,
    harnessOptions: null,
    carriesOptions: false,
    instructions: null,
    instructionsSource: null,
  };
}

export function resolveProjectDraftHarness(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  sidebarState: Pick<SidebarState, "projectDefaults">,
  profiles: readonly Profile[],
  entries: readonly HarnessCatalogEntry[] | null,
) {
  const projectId = getLocationProjectId(location, catalog);
  const projectDefault = projectId ? sidebarState.projectDefaults?.[projectId] : undefined;
  if (!projectDefault) return null;
  const profile = profiles.find((p) => p.id === projectDefault.profileId);
  if (!profile) return null;
  if (entries && !entries.some((e) => e.harnessId === profile.harnessId)) return null;
  const resolved = resolveProfileApplication(profile, entries ?? []);
  return {
    harnessId: resolved.harnessId,
    modelId: resolved.modelId,
    reasoningId: resolved.reasoningId,
    permissionId: resolved.permissionId,
    harnessOrigin: "project" as const,
    profileId: profile.id,
    harnessOptions: resolved.options,
    carriesOptions: false,
    instructions: resolved.instructions,
    instructionsSource: resolved.instructions ? profile.name : null,
  };
}

export function hasConfiguredProjectDefault(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
  sidebarState: Pick<SidebarState, "projectDefaults">,
): boolean {
  const projectId = getLocationProjectId(location, catalog);
  return Boolean(projectId && sidebarState.projectDefaults?.[projectId]);
}

export function resolveProfileDraftPatch(
  profile: Profile,
  entries: readonly HarnessCatalogEntry[],
): Partial<NewThreadDraft> {
  const resolved = resolveProfileApplication(profile, entries);
  return {
    harnessId: resolved.harnessId,
    modelId: resolved.modelId,
    reasoningId: resolved.reasoningId,
    permissionId: resolved.permissionId,
    harnessOrigin: "manual",
    profileId: profile.id,
    harnessOptions: resolved.options,
    carriesOptions: false,
    instructions: resolved.instructions,
    instructionsSource: resolved.instructions ? profile.name : null,
  };
}

export function resolveModelChangePatch(input: {
  nextHarness: string | null;
  nextModelId: string;
  shownDraft: NewThreadDraft;
  entry: HarnessCatalogEntry | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  providerPrefs: SidebarState["providerPrefs"];
  reasoningId: string | null;
  permissionId: string | null;
}): Partial<NewThreadDraft> | null {
  const { entry, shownDraft, nextHarness, nextModelId } = input;
  const currentHarnessId = shownDraft.harnessId ?? entry?.harnessId ?? null;
  const resolvedHarness = nextHarness ?? currentHarnessId;
  const clearedProfile = {
    instructions: null,
    instructionsSource: null,
    harnessOrigin: "manual" as const,
  };
  if (!resolvedHarness || resolvedHarness === currentHarnessId) {
    const nextModel = entry?.models.find((m) => m.id === nextModelId) ?? null;
    return {
      ...clearedProfile,
      carriesOptions: Boolean(shownDraft.harnessOptions),
      modelId: nextModelId,
      reasoningId: resolveModelReasoningOption(nextModel, input.reasoningId),
    };
  }
  const nextEntry = input.harnessCatalog.find((g) => g.harnessId === resolvedHarness);
  if (!nextEntry) return null;
  const target = resolveHarnessSwitchTarget({
    entry: nextEntry,
    modelId: nextModelId,
    savedPref: input.providerPrefs[resolvedHarness],
    prevPermission: entry?.permissions.find((m) => m.id === input.permissionId) ?? null,
  });
  return {
    ...clearedProfile,
    harnessOptions: null,
    carriesOptions: false,
    harnessId: target.harnessId,
    modelId: target.modelId,
    reasoningId: target.reasoningId,
    permissionId: target.permissionId,
  };
}

export function resolveHostSwitchPatch(
  hostId: string | null,
  location: NewThreadLocation | null,
  worktreeOptions: NewWorktreeOptions | null,
): Partial<NewThreadDraft> {
  return {
    hostId,
    hasExplicitHost: true,
    location,
    worktreeOptions,
    createdLocationId: null,
    ...NO_CHOICE,
    harnessOrigin: hostId ? undefined : "global",
  };
}

export function resolveForkDraftPatch(
  source: Thread,
  sourceHostId: string | null,
  locations: readonly Location[],
  sourceCatalog: NewThreadCatalog,
): Partial<NewThreadDraft> {
  return {
    harnessOrigin: "manual",
    hostId: sourceHostId,
    hasExplicitHost: true,
    location: resolveForkLocation(source, locations, sourceCatalog),
    worktreeOptions: null,
    folderId: null,
    hasExplicitFolder: false,
    harnessId: source.provider,
    modelId: source.model ?? null,
    reasoningId: source.thinkingOptionId ?? null,
    permissionId: source.currentModeId ?? null,
    instructions: null,
    instructionsSource: null,
    harnessOptions: null,
    carriesOptions: false,
    createdLocationId: null,
  };
}
