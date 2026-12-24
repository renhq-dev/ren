import { batch, createEffect, createMemo, createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { browserStorage } from "../platform/browserStorage";
import { errorText } from "../errorText";
import { threadDisplayName } from "./threads";
import { verifiedOptions, type OptionValues } from "../harnesses/options";
import {
  isRemoteHostKey,
  parseHostKey,
  rawIdFromKey,
  hostIdFromKey,
  toHostKey,
} from "../daemon/hostRef";
import { hasPendingUploads, isUploadPending, type FileDraft } from "../composer/fileAttachments";
import { imagePreviewRefs, outgoingAttachments } from "../composer/images";
import {
  formatHarnessLabel,
  pickDefaultModel,
  resolveModelReasoningOption,
  resolveHarnessSwitchTarget,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import {
  buildNewThreadCatalog,
  getLocationProjectId,
  isLocationValid,
  resolveCreateLocation,
  resolveDefaultLocation,
} from "../locations/locationCatalog";
import { resolveDraftDetails } from "./newThreadSidebar";
import {
  createPendingThreadsOverlay,
  resolvePendingCapabilities,
  resolvePendingLocation,
  type PendingThreadInput,
} from "./pendingThreads";
import {
  normalizeWorktreeOptions,
  withDefaultBase,
  type NewWorktreeOptions,
} from "../locations/worktreeOptions";
import { NO_PROJECT_REASON, needsProjectCue, UNSET_PROJECT_REASON } from "./firstRun";
import type { OptimisticStore } from "../composer/optimistic";
import type { createDaemonStore } from "../daemon/daemon";
import { createHostScope, type HostScopeDaemon } from "../daemon/hostScope";
import { matchProfile, resolveProfileApplication, type Profile } from "../harnesses/profiles";
import { addSidebarFolder, moveThreadToFolder, recordNewThreadChoice } from "../sidebar/sidebar";
import { normalizeLocation, type NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { createSidebarStore } from "../sidebar/sidebarStore";
import {
  prepareForkAttachment,
  replaceForkAttachment,
  resolveForkLocation,
  resolveForkSourceTitle,
  type ForkContextAttachment,
} from "./threadActions";
import { parseUserFiles } from "../timeline/timeline";

type DraftHarnessOrigin = "global" | "project" | "manual";

interface NewThreadDraft {
  text: string;
  hostId?: string | null;
  destination: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  folderId: string | null;
  hasExplicitFolder: boolean;
  provider: string | null;
  modelId: string | null;
  thinkingOptionId: string | null;
  modeId: string | null;
  harnessOrigin?: DraftHarnessOrigin;
  profileId?: string | null;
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
  action: "Choose location" | "Choose harness";
}

export const NEW_THREAD_DRAFT_STORAGE_KEY = "ren.newThreadDraft.v1";

export function createEmptyNewThreadDraft(): NewThreadDraft {
  return {
    text: "",
    hostId: null,
    destination: null,
    worktreeOptions: null,
    folderId: null,
    hasExplicitFolder: false,
    provider: null,
    modelId: null,
    thinkingOptionId: null,
    modeId: null,
    systemPrompt: null,
    systemPromptSource: null,
    providerOptions: null,
    carriesOptions: false,
    createdWorkspaceId: null,
    pendingAgentId: null,
    pendingClientMessageId: null,
    pendingHadImages: false,
    pendingHadAttachments: false,
  };
}

export function hasMeaningfulNewThreadDraft(
  draft: Pick<NewThreadDraft, "text"> | null | undefined,
  attachedCount = 0,
): boolean {
  if (!draft && attachedCount === 0) return false;
  return Boolean(attachedCount > 0 || (draft?.text && draft.text.trim().length > 0));
}

function draftTargetIssue(input: {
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
    return {
      field: "location",
      message: `${label || "This location"} is no longer available. Choose another location.`,
      action: "Choose location",
    };
  }
  if (
    harnessId &&
    input.harnessesSettled &&
    harnesses.length > 0 &&
    !harnesses.some((h) => h.provider === harnessId)
  ) {
    return {
      field: "harness",
      message: `${formatHarnessLabel(harnessId)} is no longer available. Choose another harness.`,
      action: "Choose harness",
    };
  }
  return null;
}

export function loadNewThreadDraft(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): NewThreadDraft {
  const empty = createEmptyNewThreadDraft();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return empty;
    const pendingThreadId =
      typeof parsed.pendingAgentId === "string" && parsed.pendingAgentId
        ? parsed.pendingAgentId
        : null;
    const keepsFolder = Boolean(parsed.hasExplicitFolder);
    return {
      text: typeof parsed.text === "string" ? parsed.text : "",
      hostId:
        typeof parsed.hostId === "string" && parsed.hostId.trim() ? parsed.hostId.trim() : null,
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
  } catch {
    return empty;
  }
}

export function canReusePendingSubmissionIds(
  draft: Pick<NewThreadDraft, "pendingAgentId" | "pendingHadImages" | "pendingHadAttachments">,
  imageCount = 0,
): boolean {
  if (!draft.pendingAgentId) return false;
  return !draft.pendingHadAttachments && (!draft.pendingHadImages || imageCount > 0);
}

export function hasCreatedPendingThread(
  draft: Pick<NewThreadDraft, "pendingAgentId">,
  threads: readonly Pick<RenAgent, "id">[],
): boolean {
  const pendingId = draft.pendingAgentId;
  if (!pendingId) return false;
  return threads.some((a) => a.id === pendingId);
}

export function saveNewThreadDraft(
  draft: NewThreadDraft,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    if (
      !hasMeaningfulNewThreadDraft(draft) &&
      !draft.createdWorkspaceId &&
      !draft.pendingAgentId &&
      !draft.hasExplicitFolder
    ) {
      storage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
      return;
    }
    storage.setItem(NEW_THREAD_DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    return;
  }
}

function clearNewThreadDraft(storage: Pick<Storage, "removeItem"> | null = browserStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
  } catch {
    return;
  }
}

export function clearNewThreadDraftIfFor(
  threadId: string,
  storage: Pick<Storage, "getItem" | "removeItem"> | null = browserStorage(),
): void {
  if (!threadId) return;
  if (loadNewThreadDraft(storage).pendingAgentId !== threadId) return;
  clearNewThreadDraft(storage);
}

interface NewThreadStoreOptions {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    | "threads"
    | "locations"
    | "projects"
    | "profiles"
    | "connState"
    | "selectedId"
    | "setSelectedId"
    | "createThread"
    | "getClient"
    | "getClientForHost"
  > &
    HostScopeDaemon;
  sidebar: Pick<
    ReturnType<typeof createSidebarStore>,
    "state" | "mutate" | "expandFolder" | "expandSection"
  >;
  optimistic: OptimisticStore;
  harnessCatalog: () => readonly HarnessCatalogEntry[];
  harnessesSettled?: () => boolean;
  locationsSettled?: () => boolean;
  fallbackThreadId: () => string | null;
  draftPresented?: () => boolean;
  onLaunch?: () => void;
}

function locationHostId(location: NewThreadLocation | null | undefined): string | null {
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

const NO_CHOICE = {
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

const NO_FILES: Omit<FileDraft, "error"> = { images: [], attachments: [], uploads: [] };

export function createNewThreadStore(options: NewThreadStoreOptions) {
  const { daemon, sidebar, optimistic } = options;
  const primaryHostId = () => daemon.hostPool.primaryHost()?.serverId ?? null;
  const remoteHostId = (hostId: string | null) =>
    hostId && hostId !== primaryHostId() ? hostId : null;

  const [newThreadOpen, setDraftOpen] = createSignal(false);
  const draftShown = createMemo(() => newThreadOpen() || Boolean(options.draftPresented?.()));
  const [draft, setDraft] = createSignal<NewThreadDraft>(loadNewThreadDraft());
  const [sessionId, setSessionId] = createSignal(1);
  const [files, setFiles] = createSignal(NO_FILES);
  const [forkSource, setForkSource] = createSignal<string | null>(null);
  const forkSourceTitle = createMemo(() =>
    resolveForkSourceTitle(forkSource(), files().attachments),
  );
  const [error, setError] = createSignal<string | null>(null);
  const [focusKey, setFocusKey] = createSignal(0);
  const [locationRequest, setLocationRequest] = createSignal(0);

  const pendingThreads = createPendingThreadsOverlay({
    threads: daemon.threads,
    locations: daemon.locations,
    selectedId: daemon.selectedId,
    setSelectedId: daemon.setSelectedId,
    sidebarState: sidebar.state,
    mutateSidebar: sidebar.mutate,
    optimistic,
    fallbackThreadId: options.fallbackThreadId,
    clearDraftIfFor: clearNewThreadDraftIfFor,
  });

  const {
    visibleThreads,
    visibleLocations,
    effectiveSidebarState,
    creatingThreadIds,
    pendingThreadIds,
    selectedPending,
    sentThreadId,
    dismissFailed,
  } = pendingThreads;

  const primaryLocations = createMemo(() =>
    daemon.locations().filter((w) => !isRemoteHostKey(w.id)),
  );
  const primaryThreads = createMemo(() => daemon.threads().filter((a) => !isRemoteHostKey(a.id)));
  const primaryCatalog = createMemo(() =>
    buildNewThreadCatalog(daemon.projects(), primaryLocations(), primaryThreads()),
  );
  const activeHostId = createMemo(() =>
    remoteHostId(draft().hostId ?? locationHostId(draft().destination)),
  );
  const newThreadHostId = createMemo<string | null>(() => (draftShown() ? activeHostId() : null));
  const draftClient = createMemo(() => {
    const hostId = newThreadHostId();
    return hostId ? daemon.getClientForHost(hostId) : daemon.getClient();
  });
  const hostScope = createHostScope({
    daemon,
    hostId: newThreadHostId,
    client: draftClient,
    primaryCatalog: options.harnessCatalog,
  });

  const harnessCatalogFor = (hostId: string | null) =>
    hostId ? hostScope.remoteCatalog() : options.harnessCatalog();
  const harnessCatalog = () => harnessCatalogFor(activeHostId());
  const harnessesSettled = () =>
    activeHostId() ? hostScope.remoteCatalogLoaded() : (options.harnessesSettled?.() ?? true);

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
      locationsSettled: options.locationsSettled?.() ?? true,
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

  const resolveGlobalDraftHarness = () => {
    const entries = options.harnessCatalog();
    const { lastProvider: lastHarnessId, providerPrefs: harnessPrefs } = sidebar.state();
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
  };

  const resolveProjectDraftHarness = (
    hostId: string | null,
    location: NewThreadLocation | null,
  ) => {
    if (hostId) return null;
    const projectId = getLocationProjectId(location, primaryCatalog());
    const projectDefault = projectId ? sidebar.state().projectDefaults?.[projectId] : undefined;
    if (!projectDefault) return null;
    const entries = options.harnessCatalog();
    if (projectDefault.kind === "profile") {
      const profile = daemon.profiles.list().find((p) => p.id === projectDefault.profileId);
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
    const pref = sidebar.state().providerPrefs[entry.provider];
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
  };

  const awaitsChoice = () => !activeHostId() && !draft().harnessOrigin && !draft().provider;
  const shownDraft = createMemo<NewThreadDraft>(() =>
    awaitsChoice()
      ? {
          ...draft(),
          ...(resolveProjectDraftHarness(null, draftLocation()) ?? resolveGlobalDraftHarness()),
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
    return entry?.defaultModeId ?? permissions[0]?.id ?? null;
  });

  const attachedCount = () =>
    files().images.length + files().attachments.length + files().uploads.length;
  const hasContent = createMemo(() => hasMeaningfulNewThreadDraft(draft(), attachedCount()));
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

  const patchDraft = (patch: Partial<NewThreadDraft>) => {
    const next = { ...draft(), ...patch };
    setDraft(next);
    saveNewThreadDraft(next);
  };
  const editDraft = (patch: Partial<NewThreadDraft> = {}) =>
    patchDraft({
      ...patch,
      pendingAgentId: null,
      pendingClientMessageId: null,
      pendingHadImages: false,
      pendingHadAttachments: false,
    });
  const editChoice = (patch: Partial<NewThreadDraft>) => editDraft({ ...shownDraft(), ...patch });
  const patchAutomaticChoice = (patch: Partial<NewThreadDraft>) => {
    const next = { ...draft(), ...patch };
    setDraft(next);
    if (hasMeaningfulNewThreadDraft(next)) saveNewThreadDraft(next);
  };
  const setDraftFolder = (folderId: string | null) => {
    const next = { ...draft(), folderId, hasExplicitFolder: true };
    setDraft(next);
    if (folderId) sidebar.expandFolder(folderId);
    else sidebar.expandSection("inbox");
    const holdsSubmission =
      !hasContent() && !next.pendingAgentId && loadNewThreadDraft().pendingAgentId;
    if (!holdsSubmission) saveNewThreadDraft(next);
  };

  createEffect(() => {
    const createdLocationId = draft().createdWorkspaceId;
    if (createdLocationId && catalog().locationById.has(createdLocationId))
      patchDraft({ createdWorkspaceId: null });
  });

  const listedLocationIds = new Set<string>();
  createEffect(() => {
    for (const w of daemon.locations()) listedLocationIds.add(w.id);
    const pending = pendingThreads.pendingCreations();
    if (pendingThreads.pendingList().length === 0) return;
    const stored = loadNewThreadDraft();
    const { pendingAgentId: pendingThreadId, createdWorkspaceId: createdLocationId } = stored;
    if (!pendingThreadId || !createdLocationId) return;
    if (pending[pendingThreadId]?.input.locationId !== createdLocationId) return;
    if (listedLocationIds.has(createdLocationId)) {
      saveNewThreadDraft({ ...stored, createdWorkspaceId: null });
    }
  });

  const patchStoredDraftFor = (threadId: string, patch: Partial<NewThreadDraft>) => {
    const stored = loadNewThreadDraft();
    if (stored.pendingAgentId === threadId) saveNewThreadDraft({ ...stored, ...patch });
  };

  const hasConfiguredProjectDefault = (
    hostId: string | null,
    location: NewThreadLocation | null,
  ) => {
    if (hostId) return false;
    const projectId = getLocationProjectId(location, primaryCatalog());
    return Boolean(projectId && sidebar.state().projectDefaults?.[projectId]);
  };

  const resetDraft = () => {
    batch(() => {
      setSessionId((id) => id + 1);
      setDraft(createEmptyNewThreadDraft());
      setFiles(NO_FILES);
      setForkSource(null);
      setError(null);
    });
  };

  createEffect(() => {
    const threads = daemon.threads();
    const curDraft = draft();
    if (hasCreatedPendingThread(curDraft, threads)) {
      const createdId = curDraft.pendingAgentId!;
      const latest = loadNewThreadDraft();
      if (latest.pendingAgentId === createdId && latest.hasExplicitFolder) {
        sidebar.mutate((s) => moveThreadToFolder(s, createdId, latest.folderId));
      }
      clearNewThreadDraftIfFor(createdId);
      batch(() => {
        resetDraft();
        if (newThreadOpen()) {
          setDraftOpen(false);
          daemon.setSelectedId(createdId);
        }
      });
      return;
    }
    pendingThreads.reconcileFailedThreads();
  });

  createEffect(() => {
    if (!newThreadOpen() || forkSourceTitle()) return;
    const cur = draft();
    if (cur.harnessOrigin === "manual" || cur.pendingAgentId || cur.createdWorkspaceId) return;
    const entries = harnessCatalog();
    if (entries.length === 0) return;
    if (awaitsChoice()) {
      if (harnessesSettled()) patchAutomaticChoice(shownDraft());
      return;
    }
    const loc = draftLocation();
    const hostId = activeHostId();
    const projectSeed = resolveProjectDraftHarness(hostId, loc);
    if (projectSeed) {
      if (
        cur.harnessOrigin !== "project" ||
        cur.provider !== projectSeed.provider ||
        (cur.profileId ?? null) !== projectSeed.profileId
      ) {
        patchAutomaticChoice(NO_CHOICE);
      } else if (cur.modelId === null && projectSeed.modelId !== null) {
        const { modelId, thinkingOptionId, modeId } = projectSeed;
        patchAutomaticChoice({ modelId, thinkingOptionId, modeId });
      }
      return;
    }
    if (!harnessesSettled()) return;
    const currentUnavailable = Boolean(
      cur.provider && !entries.some((e) => e.provider === cur.provider),
    );
    if (
      cur.harnessOrigin === "project" ||
      (hasConfiguredProjectDefault(hostId, loc) && currentUnavailable)
    ) {
      patchAutomaticChoice(NO_CHOICE);
    }
  });

  const focusComposer = () => setFocusKey((k) => k + 1);

  const openDraft = (text = "", folderId?: string | null) => {
    batch(() => {
      const cur = draft();
      if (!hasContent() && !cur.createdWorkspaceId) {
        const keepsFolder = cur.hasExplicitFolder && !cur.pendingAgentId;
        if (cur.pendingAgentId) clearNewThreadDraftIfFor(cur.pendingAgentId);
        setSessionId((id) => id + 1);
        setDraft({
          ...createEmptyNewThreadDraft(),
          text,
          ...(keepsFolder ? { folderId: cur.folderId, hasExplicitFolder: true } : {}),
        });
        setError(null);
      }
      setDraftOpen(true);
      focusComposer();
      if (folderId !== undefined) setDraftFolder(folderId);
    });
  };

  const dropBlankFolder = () => {
    const cur = draft();
    if (!cur.hasExplicitFolder || cur.pendingAgentId || hasContent()) return;
    setDraft({ ...cur, folderId: null, hasExplicitFolder: false });
    const stored = loadNewThreadDraft();
    const storesOnlyFolder =
      stored.hasExplicitFolder &&
      stored.folderId === cur.folderId &&
      !stored.pendingAgentId &&
      !stored.createdWorkspaceId &&
      !hasMeaningfulNewThreadDraft(stored);
    if (storesOnlyFolder) clearNewThreadDraft();
  };

  const openInboxDraft = (text = "") =>
    batch(() => {
      if (!draft().createdWorkspaceId) dropBlankFolder();
      openDraft(text);
    });

  const closeDraft = () => {
    batch(() => {
      if (newThreadOpen()) dropBlankFolder();
      setDraftOpen(false);
    });
  };

  const createDraftFolder = (name: string) => {
    const id = crypto.randomUUID().slice(0, 8);
    sidebar.mutate((s) => addSidebarFolder(s, name, id).state);
    setDraftFolder(id);
  };

  const startForkDraft = (source: RenAgent, attachment: ForkContextAttachment) => {
    const sourceTitle = threadDisplayName(source);
    const forked = prepareForkAttachment(attachment, sourceTitle);
    const sourceHostId = hostIdFromKey(source.id);
    const sourceCatalog = catalogForHost(sourceHostId);
    batch(() => {
      if (sourceHostId !== activeHostId()) dropHostFiles();
      setForkSource(sourceTitle);
      setFiles((prev) => ({
        ...prev,
        attachments: replaceForkAttachment(prev.attachments, forked),
      }));
      setError(null);
      editDraft({
        harnessOrigin: "manual",
        hostId: sourceHostId,
        destination: resolveForkLocation(source, daemon.locations(), sourceCatalog),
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
      });
      setDraftOpen(true);
      focusComposer();
    });
  };

  const discardDraft = () => {
    clearNewThreadDraft();
    batch(() => {
      resetDraft();
      setDraftOpen(false);
    });
  };

  const handleStorageEvent = (e: Pick<StorageEvent, "key" | "newValue">) => {
    if (e.key !== NEW_THREAD_DRAFT_STORAGE_KEY) return;
    if (e.newValue === null && !newThreadOpen() && attachedCount() === 0) resetDraft();
  };

  const applyProfile = (profile: Profile) => {
    const resolved = resolveProfileApplication(profile, harnessCatalog());
    editDraft({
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
    });
  };

  const changeModel = (nextHarness: string | null, nextModelId: string) => {
    const entry = harnessEntry();
    const currentHarnessId = shownDraft().provider ?? entry?.provider ?? null;
    const resolvedHarness = nextHarness ?? currentHarnessId;
    const clearedProfile = {
      systemPrompt: null,
      systemPromptSource: null,
      harnessOrigin: "manual" as const,
    };
    if (!resolvedHarness || resolvedHarness === currentHarnessId) {
      const nextModel = entry?.models.find((m) => m.id === nextModelId) ?? null;
      editChoice({
        ...clearedProfile,
        carriesOptions: Boolean(shownDraft().providerOptions),
        modelId: nextModelId,
        thinkingOptionId: resolveModelReasoningOption(nextModel, reasoningId()),
      });
      return;
    }
    const nextEntry = harnessCatalog().find((g) => g.provider === resolvedHarness);
    if (!nextEntry) return;
    const target = resolveHarnessSwitchTarget({
      entry: nextEntry,
      modelId: nextModelId,
      savedPref: sidebar.state().providerPrefs[resolvedHarness],
      prevPermission: entry?.modes.find((m) => m.id === permissionId()) ?? null,
    });
    editChoice({
      ...clearedProfile,
      providerOptions: null,
      carriesOptions: false,
      provider: target.provider,
      modelId: target.modelId,
      thinkingOptionId: target.thinkingOptionId,
      modeId: target.permissionId,
    });
  };

  const submit = async () => {
    if (daemon.connState() !== "connected" || !draftHostOnline()) return;

    const submitted = {
      ...shownDraft(),
      providerOptions: verifiedOptions(shownDraft()),
      carriesOptions: false,
    };
    const { images: attached, attachments } = files();
    const text = submitted.text.trim();
    if (hasPendingUploads(files())) return;
    if (!text && attached.length === 0 && attachments.length === 0) return;

    const entry = harnessEntry();
    const model = activeModel();
    const issue = targetIssue();
    if (issue) {
      setError(issue.message);
      return;
    }
    if (!entry || !model) {
      const wanted = submitted.provider ? formatHarnessLabel(submitted.provider) : "Harness";
      setError(`${wanted} models are still loading.`);
      return;
    }

    const chosen = draftLocation();
    const chosenOptions = worktreeOptions();
    if (!chosen || !locationValid()) {
      setError("Selected location is no longer available. Choose a location.");
      return;
    }

    const harnessId = entry.provider;
    const pref = { modelId: model.id, thinkingOptionId: reasoningId(), modeId: permissionId() };
    const targetHostId = remoteHostId(locationHostId(chosen) ?? activeHostId());
    const reuseIds = canReusePendingSubmissionIds(submitted, attached.length);
    const rawId =
      (reuseIds && submitted.pendingAgentId && rawIdFromKey(submitted.pendingAgentId)) ||
      crypto.randomUUID();
    const threadId = targetHostId ? toHostKey(targetHostId, rawId, primaryHostId()) : rawId;
    const clientMessageId = (reuseIds && submitted.pendingClientMessageId) || crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const input: PendingThreadInput = {
      ...resolvePendingLocation(chosen, catalog()),
      modelId: pref.modelId,
      thinkingOptionId: pref.thinkingOptionId,
      permissionId: pref.modeId,
      providerOptions: submitted.providerOptions,
      threadId,
      harnessId,
      prompt: text,
      createdAt,
      capabilities: resolvePendingCapabilities(
        harnessId,
        targetHostId,
        daemon.threads(),
        harnessCatalogFor(targetHostId),
      ),
      details: resolveDraftDetails(chosen, catalog(), chosenOptions),
    };
    const optimisticMessage = {
      id: clientMessageId,
      item: {
        key: `user:${clientMessageId}`,
        type: "user_message",
        messageId: clientMessageId,
        clientMessageId,
        timestamp: createdAt,
        text,
        images: imagePreviewRefs(attached),
        files: parseUserFiles(attachments),
      },
      startWorking: true,
    };

    const { projectId } = input;
    let target = chosen;

    const onLocationCreated = (locationId: string) => {
      target = { kind: "workspace", workspaceId: locationId, projectId, label: chosen.label };
      patchStoredDraftFor(threadId, { destination: target, createdWorkspaceId: locationId });
      pendingThreads.patchPending(threadId, { phase: "starting", input: { ...input, locationId } });
    };

    const finalize = () => {
      clearNewThreadDraftIfFor(threadId);
      batch(() => {
        optimistic.ackSend(threadId, clientMessageId);

        const isRemoteTarget =
          Boolean(targetHostId) ||
          (target.kind === "workspace" && isRemoteHostKey(target.workspaceId)) ||
          (target.kind !== "workspace" && Boolean(target.serverId));
        const finalFolderId = pendingThreads.pendingCreations()[threadId].folderId;
        sidebar.mutate((s) =>
          recordNewThreadChoice(s, {
            location: isRemoteTarget ? null : target,
            threadId,
            folderId: finalFolderId,
            harness: harnessId,
            pref,
          }),
        );
        if (finalFolderId) sidebar.expandFolder(finalFolderId);

        pendingThreads.clearPending(threadId);
      });
    };

    const startingPhase = () => (target.kind === "worktree" ? "worktree" : "starting");
    const retry = () => {
      pendingThreads.patchPending(threadId, { phase: startingPhase(), error: null });
      void attempt();
    };

    const attempt = async () => {
      const attemptFolderId = pendingThreads.pendingCreations()[threadId].folderId;
      if (attemptFolderId) sidebar.expandFolder(attemptFolderId);
      else sidebar.expandSection("inbox");

      try {
        await daemon.createThread({
          ...resolveCreateLocation(target, chosenOptions),
          ...(targetHostId ? { hostId: targetHostId } : {}),
          rawThreadId: rawId,
          harnessModel: `${harnessId}/${model.id}`,
          thinkingOptionId: pref.thinkingOptionId,
          permissionId: pref.modeId,
          systemPrompt: submitted.systemPrompt,
          options: submitted.providerOptions,
          prompt: text || undefined,
          clientMessageId,
          attachments: outgoingAttachments(attached, attachments),
          onLocationCreated,
        });
      } catch (err) {
        if (!daemon.threads().some((a) => a.id === threadId)) {
          batch(() => {
            optimistic.clearStarting(threadId);
            pendingThreads.patchPending(threadId, {
              phase: "failed",
              error: errorText(err),
              onRetry: retry,
            });
          });
          return;
        }
      }
      finalize();
    };

    saveNewThreadDraft({
      ...submitted,
      destination: chosen,
      pendingAgentId: threadId,
      pendingClientMessageId: clientMessageId,
      pendingHadImages: attached.length > 0,
      pendingHadAttachments: attachments.length > 0,
    });
    const startFolderId = movedFolderId();
    options.onLaunch?.();
    batch(() => {
      optimistic.startSend({ ...optimisticMessage, threadId });
      resetDraft();
      setDraftOpen(false);
      daemon.setSelectedId(threadId);
      pendingThreads.register({
        threadId,
        clientMessageId,
        folderId: startFolderId,
        phase: startingPhase(),
        error: null,
        input,
      });
    });
    await attempt();
  };

  const needsProject = createMemo(
    () =>
      (options.locationsSettled?.() ?? true) &&
      draftHostOnline() &&
      needsProjectCue(catalog()) &&
      !locationValid(),
  );

  const needsLocation = createMemo(
    () =>
      (options.locationsSettled?.() ?? true) &&
      draftHostOnline() &&
      !needsProjectCue(catalog()) &&
      !draftLocation(),
  );
  const blockedReason = () => {
    if (needsProject()) return NO_PROJECT_REASON;
    return needsLocation() ? UNSET_PROJECT_REASON : null;
  };

  const composerDraftConfig = {
    get sessionId() {
      return sessionId();
    },
    get text() {
      return draft().text;
    },
    get images() {
      return files().images;
    },
    get attachments() {
      return files().attachments;
    },
    get uploads() {
      return files().uploads;
    },
    get error() {
      return error();
    },
    get issue() {
      return targetIssue();
    },
    get blockedReason() {
      return blockedReason();
    },
    get needsLocation() {
      return needsLocation();
    },
    get canSubmit() {
      return (
        draftHostOnline() &&
        locationValid() &&
        Boolean(harnessEntry() && activeModel()) &&
        hasContent() &&
        !hasPendingUploads(files())
      );
    },
    get provider() {
      return shownDraft().provider ?? harnessEntry()?.provider ?? null;
    },
    get modelId() {
      return shownDraft().modelId ?? activeModel()?.id ?? null;
    },
    get thinkingOptionId() {
      return reasoningId();
    },
    get permissionId() {
      return permissionId();
    },
    get providerOptions() {
      return shownDraft().providerOptions;
    },
    get carriesOptions() {
      return shownDraft().carriesOptions;
    },
    get cwd() {
      return locationCwd(draftLocation());
    },
    get systemPrompt() {
      return shownDraft().systemPrompt;
    },
    get systemPromptSource() {
      return shownDraft().systemPromptSource;
    },
    get matchedProfileId() {
      return matchedProfileId();
    },
    get focusKey() {
      return focusKey();
    },
    onTextChange: (text: string) => editDraft({ text }),
    onUpdateFiles: (updater: (draft: FileDraft) => FileDraft, forSessionId: number) => {
      if (forSessionId !== sessionId()) return;
      const next = updater({ ...files(), error: error() });
      const attachmentsChanged =
        next.attachments !== files().attachments || next.images !== files().images;
      batch(() => {
        setFiles({ images: next.images, attachments: next.attachments, uploads: next.uploads });
        setError(next.error);
        if (attachmentsChanged && draft().pendingAgentId) editDraft();
      });
    },
    isUploadPending: (uploadId: string) => isUploadPending(files(), uploadId),
    onClearSystemPrompt: () => editChoice({ systemPrompt: null, systemPromptSource: null }),
    onChooseLocation: () => setLocationRequest((n) => n + 1),
    onError: setError,
    onModelChange: changeModel,
    onApplyProfile: applyProfile,
    onReasoningChange: (nextId: string) => {
      editChoice({ thinkingOptionId: nextId, harnessOrigin: "manual" });
    },
    onPermissionsChange: (nextId: string) => {
      editChoice({ modeId: nextId, harnessOrigin: "manual" });
    },
    onOptionsChange: (nextOptions: OptionValues | null) => {
      editChoice({ providerOptions: nextOptions, carriesOptions: false, harnessOrigin: "manual" });
    },
    onSubmit: submit,
  };
  const composerDraft = createMemo(() => (draftShown() ? composerDraftConfig : null));

  const dropHostFiles = () => {
    setSessionId((id) => id + 1);
    setFiles((prev) => ({
      images: [],
      uploads: [],
      attachments: prev.attachments.filter((att) => att.type !== "uploaded_file"),
    }));
  };

  const selectHost = (nextHostId: string | null) => {
    const normalized = remoteHostId(nextHostId);
    if (normalized === activeHostId()) return;
    batch(() => {
      setError(null);
      dropHostFiles();
      editDraft({
        hostId: normalized,
        destination: null,
        worktreeOptions: null,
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
      });
    });
  };

  return {
    newThreadOpen,
    hasContent,
    catalog,
    needsProject,
    primaryCatalog,
    location: draftLocation,
    chosenLocation: () => draft().destination,
    locationUnavailable: () => targetIssue()?.field === "location",
    locationRequest,
    worktreeOptions,
    draftWorktreeOptions,
    defaultBaseBranch,
    composerDraft,
    visibleThreads,
    visibleLocations,
    effectiveSidebarState,
    creatingThreadIds,
    pendingThreadIds,
    selectedPending,
    pendingFor: (threadId: string | null) =>
      threadId ? (pendingThreads.pendingCreations()[threadId] ?? null) : null,
    openDraft,
    openInboxDraft,
    startForkDraft,
    forkSourceTitle,
    closeDraft,
    folderId: movedFolderId,
    setDraftFolder,
    createDraftFolder,
    discardDraft,
    focusComposer,
    selectHost,
    selectLocation: (
      location: NewThreadLocation,
      nextWorktreeOptions: NewWorktreeOptions | null = null,
    ) => {
      const nextHost = remoteHostId(locationHostId(location));
      const hostChanged = nextHost !== activeHostId();
      if (hostChanged) {
        batch(() => {
          dropHostFiles();
          editDraft({
            hostId: nextHost,
            destination: location,
            worktreeOptions: nextWorktreeOptions,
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
          });
        });
        return;
      }
      const baseCarries =
        draft().carriesOptions ||
        (Boolean(draft().providerOptions) &&
          locationCwd(location) !== locationCwd(draftLocation()));
      const curOrigin = draft().harnessOrigin;
      const choosesAgain =
        curOrigin !== "manual" &&
        (curOrigin === "project" || hasConfiguredProjectDefault(nextHost, location));
      editDraft({
        destination: location,
        worktreeOptions: nextWorktreeOptions,
        createdWorkspaceId: null,
        carriesOptions: baseCarries,
        ...(choosesAgain ? NO_CHOICE : {}),
      });
    },
    sentThreadId,
    newThreadHostId,
    hostScope,
    draftHostOnline,
    movePendingToFolder: (threadId: string, nextId: string | null) => {
      pendingThreads.patchPending(threadId, { folderId: nextId });
      patchStoredDraftFor(threadId, { folderId: nextId, hasExplicitFolder: true });
    },
    dismissFailed,
    handleStorageEvent,
  };
}
