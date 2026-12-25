import { createMemo } from "solid-js";
import type { FileDraft } from "../composer/fileAttachments";
import type { createDaemonStore } from "../daemon/daemon";
import { hostIdFromKey, isRemoteHostKey } from "../daemon/hostRef";
import { createHostScope, type HostScopeDaemon } from "../daemon/hostScope";
import {
  pickDefaultModel,
  resolveModelReasoningOption,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { matchProfile } from "../harnesses/profiles";
import {
  buildNewThreadCatalog,
  isLocationValid,
  resolveDefaultLocation,
} from "../locations/locationCatalog";
import { withDefaultBase } from "../locations/worktreeOptions";
import type { createSidebarStore } from "../sidebar/sidebarStore";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { NO_PROJECT_REASON, needsProjectCue, UNSET_PROJECT_REASON } from "./firstRun";
import { resolvePendingLocation } from "./pendingThreads";
import {
  draftTargetIssue,
  locationHostId,
  resolveGlobalDraftHarness,
  resolveProjectDraftHarness,
  type NewThreadDraft,
} from "./newThreadResolution";

interface NewThreadDerivedDeps {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    | "threads"
    | "locations"
    | "projects"
    | "profiles"
    | "connState"
    | "getClient"
    | "getClientForHost"
  > &
    HostScopeDaemon;
  sidebar: Pick<ReturnType<typeof createSidebarStore>, "state">;
  draft: () => NewThreadDraft;
  draftShown: () => boolean;
  files: () => Omit<FileDraft, "error">;
  primaryHarnessCatalog: () => readonly HarnessCatalogEntry[];
  harnessesSettled?: () => boolean;
  locationsSettled?: () => boolean;
  remoteHostId: (hostId: string | null) => string | null;
  hasMeaningfulDraft: (
    draft: Pick<NewThreadDraft, "text"> | null | undefined,
    attachedCount?: number,
  ) => boolean;
}

export function createNewThreadDerived(deps: NewThreadDerivedDeps) {
  const { daemon, sidebar, draft } = deps;

  const primaryLocations = createMemo(() =>
    daemon.locations().filter((w) => !isRemoteHostKey(w.id)),
  );
  const primaryThreads = createMemo(() => daemon.threads().filter((a) => !isRemoteHostKey(a.id)));
  const primaryCatalog = createMemo(() =>
    buildNewThreadCatalog(daemon.projects(), primaryLocations(), primaryThreads()),
  );
  const activeHostId = createMemo(() =>
    deps.remoteHostId(draft().hostId ?? locationHostId(draft().destination)),
  );
  const newThreadHostId = createMemo<string | null>(() =>
    deps.draftShown() ? activeHostId() : null,
  );
  const draftClient = createMemo(() => {
    const hostId = newThreadHostId();
    return hostId ? daemon.getClientForHost(hostId) : daemon.getClient();
  });
  const hostScope = createHostScope({
    daemon,
    hostId: newThreadHostId,
    client: draftClient,
    primaryCatalog: deps.primaryHarnessCatalog,
  });

  const harnessCatalogFor = (hostId: string | null) =>
    hostId ? hostScope.remoteCatalog() : deps.primaryHarnessCatalog();
  const harnessCatalog = () => harnessCatalogFor(activeHostId());
  const harnessesSettled = () =>
    activeHostId() ? hostScope.remoteCatalogLoaded() : (deps.harnessesSettled?.() ?? true);

  const catalogForHost = (hostId: string | null) => {
    if (!hostId) return primaryCatalog();
    const hostLocations = daemon.locations().filter((w) => hostIdFromKey(w.id) === hostId);
    const hostThreads = daemon.threads().filter((a) => hostIdFromKey(a.id) === hostId);
    return buildNewThreadCatalog(
      daemon.getHostContext(hostId).projects,
      hostLocations,
      hostThreads,
      hostId,
    );
  };
  const catalog = createMemo(() => catalogForHost(activeHostId()));

  const draftLocation = createMemo<NewThreadLocation | null>(
    () => draft().destination ?? resolveDefaultLocation(catalog()),
  );
  const defaultBaseBranch = (projectId: string) =>
    catalog().projectById.get(projectId)?.defaultBaseBranch ?? null;
  const draftWorktreeOptions = createMemo(() =>
    draftLocation()?.kind === "worktree" ? draft().worktreeOptions : null,
  );
  const worktreeOptions = createMemo(() => {
    const location = draftLocation();
    if (location?.kind !== "worktree") return null;
    return withDefaultBase(
      draft().worktreeOptions,
      defaultBaseBranch(location.projectId) ?? undefined,
    );
  });
  const draftHostOnline = createMemo(() => {
    if (daemon.connState() !== "connected") return false;
    const hostId = activeHostId();
    return !hostId || daemon.getClientForHost(hostId) !== null;
  });
  const locationValid = createMemo(() => {
    const location = draftLocation();
    if (isLocationValid(location, catalog())) return true;
    if (location?.kind === "workspace" && location.workspaceId === draft().createdWorkspaceId) {
      return true;
    }
    return (
      location?.kind === "workspace" &&
      isRemoteHostKey(location.workspaceId) &&
      daemon.locations().some((w) => w.id === location.workspaceId)
    );
  });
  const targetIssue = createMemo(() =>
    draftTargetIssue({
      location: draft().destination,
      locationValid: locationValid(),
      locationsSettled: deps.locationsSettled?.() ?? true,
      provider: draft().provider,
      harnesses: harnessCatalog(),
      harnessesSettled: harnessesSettled(),
    }),
  );
  const movedFolderId = createMemo(() => {
    const d = draft();
    if (!d.hasExplicitFolder) return null;
    return sidebar.state().folders.find((f) => f.id === d.folderId)?.id ?? null;
  });
  const locationCwd = (location: NewThreadLocation | null) =>
    (location && resolvePendingLocation(location, catalog()).rootPath) || ".";

  const resolveProjectSeed = (hostId: string | null, location: NewThreadLocation | null) =>
    resolveProjectDraftHarness(
      hostId,
      location,
      primaryCatalog(),
      sidebar.state(),
      daemon.profiles.list(),
      deps.primaryHarnessCatalog(),
    );

  const awaitsChoice = () => !activeHostId() && !draft().harnessOrigin && !draft().provider;
  const shownDraft = createMemo<NewThreadDraft>(() =>
    awaitsChoice()
      ? {
          ...draft(),
          ...(resolveProjectSeed(null, draftLocation()) ??
            resolveGlobalDraftHarness(deps.primaryHarnessCatalog(), sidebar.state())),
        }
      : draft(),
  );

  const harnessEntry = createMemo(() => {
    const groups = harnessCatalog();
    const harnessId = shownDraft().provider;
    return (harnessId ? groups.find((g) => g.provider === harnessId) : groups[0]) ?? null;
  });
  const activeModel = createMemo(() => {
    const entry = harnessEntry();
    if (!entry) return null;
    const id = shownDraft().modelId;
    return id ? (entry.models.find((m) => m.id === id) ?? null) : pickDefaultModel(entry.models);
  });
  const reasoningId = createMemo(() =>
    resolveModelReasoningOption(activeModel(), shownDraft().thinkingOptionId),
  );
  const permissionId = createMemo(() => {
    const entry = harnessEntry();
    const permissions = entry?.modes ?? [];
    if (permissions.length === 0) return null;
    const saved = shownDraft().modeId;
    if (saved && permissions.some((m) => m.id === saved)) return saved;
    return entry?.defaultModeId ?? permissions.at(0)?.id ?? null;
  });

  const attachedCount = () =>
    deps.files().images.length + deps.files().attachments.length + deps.files().uploads.length;
  const hasContent = createMemo(() => deps.hasMeaningfulDraft(draft(), attachedCount()));
  const matchedProfileId = createMemo<string | null>(() => {
    const d = shownDraft();
    return (
      matchProfile(hostScope.profiles(), {
        provider: d.provider ?? harnessEntry()?.provider ?? null,
        modelId: d.modelId ?? activeModel()?.id ?? null,
        thinkingOptionId: reasoningId(),
        permissionId: permissionId(),
        options: d.providerOptions,
        systemPrompt: d.systemPrompt,
        checkSystemPrompt: true,
        preferredId: d.profileId,
      })?.id ?? null
    );
  });

  const needsProject = createMemo(
    () =>
      (deps.locationsSettled?.() ?? true) &&
      draftHostOnline() &&
      needsProjectCue(catalog()) &&
      !locationValid(),
  );

  const needsLocation = createMemo(
    () =>
      (deps.locationsSettled?.() ?? true) &&
      draftHostOnline() &&
      !needsProjectCue(catalog()) &&
      !draftLocation(),
  );
  const blockedReason = () => {
    if (needsProject()) return NO_PROJECT_REASON;
    return needsLocation() ? UNSET_PROJECT_REASON : null;
  };

  return {
    primaryCatalog,
    activeHostId,
    newThreadHostId,
    hostScope,
    harnessCatalogFor,
    harnessCatalog,
    harnessesSettled,
    catalogForHost,
    catalog,
    draftLocation,
    defaultBaseBranch,
    draftWorktreeOptions,
    worktreeOptions,
    draftHostOnline,
    locationValid,
    targetIssue,
    movedFolderId,
    locationCwd,
    resolveProjectSeed,
    awaitsChoice,
    shownDraft,
    harnessEntry,
    activeModel,
    reasoningId,
    permissionId,
    attachedCount,
    hasContent,
    matchedProfileId,
    needsProject,
    needsLocation,
    blockedReason,
  };
}
