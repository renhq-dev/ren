import type { RenAgent, RenWorkspace } from "@ren/client";
import type { FileDraft } from "../composer/fileAttachments";
import {
  formatHarnessLabel,
  pickDefaultModel,
  resolveHarnessSwitchTarget,
  resolveModelReasoningOption,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { resolveProfileApplication, type Profile } from "../harnesses/profiles";
import { i18n } from "../i18n/runtime";
import { parseHostKey } from "../daemon/hostRef";
import { getLocationProjectId, type NewThreadCatalog } from "../locations/locationCatalog";
import { normalizeWorktreeOptions, type NewWorktreeOptions } from "../locations/worktreeOptions";
import {
  normalizeLocation,
  type NewThreadLocation,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { resolveForkLocation } from "./threadActions";

type DraftHarnessOrigin = "global" | "project" | "manual";

export interface NewThreadDraft {
  text: string;
  hostId?: string | null | undefined;
  destination: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  folderId: string | null;
  hasExplicitFolder: boolean;
  provider: string | null;
  modelId: string | null;
  thinkingOptionId: string | null;
  modeId: string | null;
  harnessOrigin?: DraftHarnessOrigin | undefined;
  profileId?: string | null | undefined;
  systemPrompt: string | null;
  systemPromptSource: string | null;
  providerOptions: Record<string, unknown> | null;
  carriesOptions: boolean;
  createdWorkspaceId: string | null;
  pendingAgentId: string | null;
  pendingClientMessageId: string | null;
  pendingHadImages: boolean;
  pendingHadAttachments: boolean;
}

export interface DraftTargetIssue {
  field: "location" | "harness";
  message: string;
  action: string;
}

export const NO_CHOICE = {
  provider: null,
  modelId: null,
  thinkingOptionId: null,
  modeId: null,
  harnessOrigin: undefined,
  profileId: null,
  providerOptions: null,
  carriesOptions: false,
  systemPrompt: null,
  systemPromptSource: null,
} satisfies Partial<NewThreadDraft>;

export const NO_FILES: Omit<FileDraft, "error"> = { images: [], attachments: [], uploads: [] };

export function parseNewThreadDraftRecord(parsed: Record<string, unknown>): NewThreadDraft {
  const pendingThreadId =
    typeof parsed.pendingAgentId === "string" && parsed.pendingAgentId
      ? parsed.pendingAgentId
      : null;
  const keepsFolder = Boolean(parsed.hasExplicitFolder);
  return {
    text: typeof parsed.text === "string" ? parsed.text : "",
    hostId: typeof parsed.hostId === "string" && parsed.hostId.trim() ? parsed.hostId.trim() : null,
    destination: normalizeLocation(parsed.destination),
    worktreeOptions: normalizeWorktreeOptions(parsed.worktreeOptions),
    folderId:
      keepsFolder && typeof parsed.folderId === "string" && parsed.folderId
        ? parsed.folderId
        : null,
    hasExplicitFolder: keepsFolder,
    provider: typeof parsed.provider === "string" && parsed.provider ? parsed.provider : null,
    modelId: typeof parsed.modelId === "string" && parsed.modelId ? parsed.modelId : null,
    thinkingOptionId:
      typeof parsed.thinkingOptionId === "string" && parsed.thinkingOptionId
        ? parsed.thinkingOptionId
        : null,
    modeId: typeof parsed.modeId === "string" && parsed.modeId ? parsed.modeId : null,
    ...(parsed.harnessOrigin === "global" ||
    parsed.harnessOrigin === "project" ||
    parsed.harnessOrigin === "manual"
      ? { harnessOrigin: parsed.harnessOrigin }
      : {}),
    ...(typeof parsed.profileId === "string" && parsed.profileId
      ? { profileId: parsed.profileId }
      : {}),
    systemPrompt:
      typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
        ? parsed.systemPrompt
        : null,
    systemPromptSource:
      typeof parsed.systemPromptSource === "string" && parsed.systemPromptSource.trim()
        ? parsed.systemPromptSource.trim()
        : null,
    providerOptions:
      parsed.providerOptions &&
      typeof parsed.providerOptions === "object" &&
      !Array.isArray(parsed.providerOptions)
        ? (parsed.providerOptions as Record<string, unknown>)
        : null,
    carriesOptions: Boolean(parsed.carriesOptions),
    createdWorkspaceId:
      typeof parsed.createdWorkspaceId === "string" && parsed.createdWorkspaceId
        ? parsed.createdWorkspaceId
        : null,
    pendingAgentId: pendingThreadId,
    pendingClientMessageId:
      typeof parsed.pendingClientMessageId === "string" && parsed.pendingClientMessageId
        ? parsed.pendingClientMessageId
        : null,
    pendingHadImages: Boolean(parsed.pendingHadImages),
    pendingHadAttachments: Boolean(parsed.pendingHadAttachments),
  };
}

export function locationHostId(location: NewThreadLocation | null | undefined): string | null {
  if (!location) return null;
  if (location.kind === "workspace") return parseHostKey(location.workspaceId).hostId;
  return location.serverId ?? null;
}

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
  provider: string | null;
  harnesses: readonly { provider: string }[];
  harnessesSettled: boolean;
}): DraftTargetIssue | null {
  const { location, provider: harnessId, harnesses } = input;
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
    !harnesses.some((h) => h.provider === harnessId)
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
    entries.length === 0 || entries.some((e) => e.provider === lastHarnessId);
  const harnessId = (savedHarnessAvailable && lastHarnessId) || entries[0]?.provider || null;
  const pref = harnessId ? harnessPrefs[harnessId] : undefined;
  const entry = entries.find((e) => e.provider === harnessId);
  return {
    provider: harnessId,
    modelId: savedModelId(entry, pref?.modelId),
    thinkingOptionId: pref?.thinkingOptionId ?? null,
    modeId: pref?.modeId ?? null,
    harnessOrigin: "global" as const,
    providerOptions: null,
    carriesOptions: false,
    systemPrompt: null,
    systemPromptSource: null,
  };
}

export function resolveProjectDraftHarness(
  hostId: string | null,
  location: NewThreadLocation | null,
  primaryCatalog: NewThreadCatalog,
  sidebarState: Pick<SidebarState, "projectDefaults" | "providerPrefs">,
  profiles: readonly Profile[],
  entries: readonly HarnessCatalogEntry[],
) {
  if (hostId) return null;
  const projectId = getLocationProjectId(location, primaryCatalog);
  const projectDefault = projectId ? sidebarState.projectDefaults?.[projectId] : undefined;
  if (!projectDefault) return null;
  if (projectDefault.kind === "profile") {
    const profile = profiles.find((p) => p.id === projectDefault.profileId);
    if (!profile) return null;
    if (entries.length > 0 && !entries.some((e) => e.provider === profile.provider)) return null;
    const resolved = resolveProfileApplication(profile, entries);
    return {
      provider: resolved.provider,
      modelId: resolved.modelId,
      thinkingOptionId: resolved.thinkingOptionId,
      modeId: resolved.permissionId,
      harnessOrigin: "project" as const,
      profileId: profile.id,
      providerOptions: resolved.options,
      carriesOptions: false,
      systemPrompt: resolved.systemPrompt,
      systemPromptSource: resolved.systemPrompt ? profile.name : null,
    };
  }
  const entry = entries.find((e) => e.provider === projectDefault.provider);
  if (!entry) return null;
  const pref = Object.hasOwn(sidebarState.providerPrefs, entry.provider)
    ? sidebarState.providerPrefs[entry.provider]
    : undefined;
  return {
    provider: entry.provider,
    modelId: savedModelId(entry, pref?.modelId),
    thinkingOptionId: pref?.thinkingOptionId ?? null,
    modeId: pref?.modeId ?? null,
    harnessOrigin: "project" as const,
    profileId: null,
    providerOptions: null,
    carriesOptions: false,
    systemPrompt: null,
    systemPromptSource: null,
  };
}

export function hasConfiguredProjectDefault(
  hostId: string | null,
  location: NewThreadLocation | null,
  primaryCatalog: NewThreadCatalog,
  sidebarState: Pick<SidebarState, "projectDefaults">,
): boolean {
  if (hostId) return false;
  const projectId = getLocationProjectId(location, primaryCatalog);
  return Boolean(projectId && sidebarState.projectDefaults?.[projectId]);
}

export function resolveProfileDraftPatch(
  profile: Profile,
  entries: readonly HarnessCatalogEntry[],
): Partial<NewThreadDraft> {
  const resolved = resolveProfileApplication(profile, entries);
  return {
    provider: resolved.provider,
    modelId: resolved.modelId,
    thinkingOptionId: resolved.thinkingOptionId,
    modeId: resolved.permissionId,
    harnessOrigin: "manual",
    profileId: profile.id,
    providerOptions: resolved.options,
    carriesOptions: false,
    systemPrompt: resolved.systemPrompt,
    systemPromptSource: resolved.systemPrompt ? profile.name : null,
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
  const currentHarnessId = shownDraft.provider ?? entry?.provider ?? null;
  const resolvedHarness = nextHarness ?? currentHarnessId;
  const clearedProfile = {
    systemPrompt: null,
    systemPromptSource: null,
    harnessOrigin: "manual" as const,
  };
  if (!resolvedHarness || resolvedHarness === currentHarnessId) {
    const nextModel = entry?.models.find((m) => m.id === nextModelId) ?? null;
    return {
      ...clearedProfile,
      carriesOptions: Boolean(shownDraft.providerOptions),
      modelId: nextModelId,
      thinkingOptionId: resolveModelReasoningOption(nextModel, input.reasoningId),
    };
  }
  const nextEntry = input.harnessCatalog.find((g) => g.provider === resolvedHarness);
  if (!nextEntry) return null;
  const target = resolveHarnessSwitchTarget({
    entry: nextEntry,
    modelId: nextModelId,
    savedPref: input.providerPrefs[resolvedHarness],
    prevPermission: entry?.modes.find((m) => m.id === input.permissionId) ?? null,
  });
  return {
    ...clearedProfile,
    providerOptions: null,
    carriesOptions: false,
    provider: target.provider,
    modelId: target.modelId,
    thinkingOptionId: target.thinkingOptionId,
    modeId: target.permissionId,
  };
}

export function resolveHostSwitchPatch(
  hostId: string | null,
  destination: NewThreadLocation | null,
  worktreeOptions: NewWorktreeOptions | null,
): Partial<NewThreadDraft> {
  return {
    hostId,
    destination,
    worktreeOptions,
    createdWorkspaceId: null,
    provider: null,
    modelId: null,
    thinkingOptionId: null,
    modeId: null,
    harnessOrigin: "global",
    providerOptions: null,
    carriesOptions: false,
    systemPrompt: null,
    systemPromptSource: null,
  };
}

export function resolveForkDraftPatch(
  source: RenAgent,
  sourceHostId: string | null,
  locations: readonly RenWorkspace[],
  sourceCatalog: NewThreadCatalog,
): Partial<NewThreadDraft> {
  return {
    harnessOrigin: "manual",
    hostId: sourceHostId,
    destination: resolveForkLocation(source, locations, sourceCatalog),
    worktreeOptions: null,
    folderId: null,
    hasExplicitFolder: false,
    provider: source.provider,
    modelId: source.model ?? null,
    thinkingOptionId: source.thinkingOptionId ?? null,
    modeId: source.currentModeId ?? null,
    systemPrompt: null,
    systemPromptSource: null,
    providerOptions: null,
    carriesOptions: false,
    createdWorkspaceId: null,
  };
}
