import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { createDraftFork, type ForkSourceRef } from "./draftFork";
import { createDraftLocation } from "./draftLocation";
import type { NewThreadLocation, ProjectDefault } from "@ren/protocol/ren/sidebar";
import * as draftStorage from "./draftStorage";
import { launchThread, type CreateThreadOptions } from "./threadLaunch";
import { hasPendingUploads, isUploadPending, type FileDraft } from "../composer/fileAttachments";
import { NO_PROJECT_REASON, UNSET_PROJECT_REASON } from "../composer/firstRun";
import {
  hasPotentialWireMention,
  hydrateDraftFromWireText,
  serializeMentionsForWire,
  type DraftMentionBinding,
} from "../composer/mentions";
import type { OptimisticStore } from "../composer/optimistic";
import { isForkTranscript } from "../composer/queue";
import { normalizeDraftHost, type DraftContent } from "../composer/composerDrafts";
import type { DaemonStore } from "../daemon/daemon";
import {
  hostIdFromKey,
  rawIdFromKey,
  toHostKey,
  asHostKey,
  asRawId,
  type HostId,
} from "../daemon/hostRef";
import type { Profile } from "../daemon/profileRecords";
import { threadDisplayName } from "../daemon/threads";
import { createHostScope, type HostScopeDaemon } from "../harnesses/hostScope";
import {
  formatHarnessLabel,
  pickDefaultModel,
  resolveModelReasoningOption,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { verifiedOptions, type OptionValues } from "../harnesses/options";
import { matchProfile } from "../harnesses/profiles";
import { joinResetKey } from "../interaction/stableOrder";
import { i18n } from "../i18n/runtime";
import { getLocationProjectId, locationHostId } from "../locations/locationCatalog";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { SidebarStore } from "../sidebar/sidebarStore";
import { createPendingThreadsOverlay, isPendingWorkspace } from "./pendingThreads";
import type { ForkBoundary, ForkContextAttachment } from "./threadActions";
import {
  draftTargetIssue,
  hasConfiguredProjectDefault,
  NO_CHOICE,
  NO_FILES,
  resolveForkDraftPatch,
  resolveGlobalDraftHarness,
  resolveHostSwitchPatch,
  resolveModelChangePatch,
  resolveProfileDraftPatch,
  resolveProjectDraftHarness,
  type NewThreadDraft,
} from "./newThreadResolution";

export type { CreateThreadOptions } from "./threadLaunch";
export type { ForkDraftContext } from "./draftFork";
export type { ForkSourceRef };
export type { DraftTargetIssue } from "./newThreadResolution";

export interface DraftProjectDefault {
  label: string;
  value: ProjectDefault | null;
  set: (value: ProjectDefault | null) => void;
}

export const {
  NEW_THREAD_DRAFT_STORAGE_KEY,
  canReusePendingSubmissionIds,
  clearIfPending: clearNewThreadDraftIfFor,
  createEmptyNewThreadDraft,
  hasCreatedPendingThread,
  hasMeaningfulNewThreadDraft,
  load: loadNewThreadDraft,
  save: saveNewThreadDraft,
} = draftStorage;

interface NewThreadStoreOptions {
  daemon: Pick<
    DaemonStore,
    | "threads"
    | "primaryThreads"
    | "locations"
    | "primaryLocations"
    | "connState"
    | "selectedId"
    | "setSelectedId"
    | "getRoutedClientForHost"
    | "getClientForHost"
    | "primaryHostId"
    | "remoteHostId"
  > &
    HostScopeDaemon & {
      buildForkContext?: DaemonStore["buildForkContext"];
      createThread: (options: CreateThreadOptions) => Promise<void>;
    };
  sidebar: Pick<
    SidebarStore,
    | "state"
    | "moveThreadToFolder"
    | "setThreadPinned"
    | "setThreadUnread"
    | "setProjectDefault"
    | "recordNewThreadChoice"
    | "expandFolder"
    | "expandSection"
  > & {
    initialSettled?: () => boolean;
    peer?: SidebarStore["peer"];
  };
  optimistic: OptimisticStore;
  harnessCatalog: () => readonly HarnessCatalogEntry[];
  harnessesSettled?: () => boolean;
  locationsSettled?: () => boolean;
  draftPresented?: () => boolean;
  onLaunch?: () => void;
}

export type NewThreadStore = StoreAccessors<ReturnType<typeof createNewThreadStore>>;

export function createNewThreadStore(options: NewThreadStoreOptions) {
  const { daemon, sidebar, optimistic } = options;
  const { primaryHostId, remoteHostId } = daemon;
  const hydrateContent = (wireText: string): DraftContent => {
    const hydrated = hydrateDraftFromWireText(wireText, untrack(daemon.threads), {
      primaryHostId: untrack(primaryHostId),
      sourceHostId: "",
    });
    return { text: hydrated.text, mentions: hydrated.bindings };
  };

  const initialDraft = loadNewThreadDraft();
  const initialHydrated = hydrateContent(initialDraft.text);
  const [newThreadOpen, setDraftOpen] = createSignal(false);
  const [passiveFallback, setPassiveFallback] = createSignal(false);
  const draftShown = createMemo(() => newThreadOpen() || Boolean(options.draftPresented?.()));
  const [draft, setDraft] = createSignal<NewThreadDraft>(initialDraft);
  const [draftContent, setDraftContent] = createSignal<DraftContent>(initialHydrated);
  createEffect(primaryHostId, (primary) => {
    if (primary) setDraftContent((current) => normalizeDraftHost(current, primary));
  });
  const [pendingWireHydration, setPendingWireHydration] = createSignal(
    hasPotentialWireMention(initialHydrated.text),
  );
  let latestSessionId = 1;
  let resetSessionId: number | null = null;
  const [sessionId, setSessionId] = createSignal(1);
  const bumpSessionId = () => {
    latestSessionId += 1;
    setSessionId(latestSessionId);
  };
  const [editedSession, setEditedSession] = createSignal(0);
  const [files, setFiles] = createSignal(NO_FILES);
  const [error, setError] = createSignal<string | null>(null);
  const [focusKey, setFocusKey] = createSignal(0);
  const [locationRequest, setLocationRequest] = createSignal<{
    seq: number;
    byKeyboard: boolean;
  } | null>(null);

  const pendingThreads = createPendingThreadsOverlay({
    threads: daemon.threads,
    locations: daemon.locations,
    selectedId: daemon.selectedId,
    setSelectedId: daemon.setSelectedId,
    sidebarState: sidebar.state,
    moveThreadToFolder: sidebar.moveThreadToFolder,
    setThreadPinned: sidebar.setThreadPinned,
    setThreadUnread: sidebar.setThreadUnread,
    optimistic,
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

  const attachedCount = () =>
    files().images.length + files().attachments.length + files().uploads.length;
  const {
    activeHostId,
    newThreadHostId,
    draftHostOnline,
    draftSidebar,
    catalog,
    catalogForHost,
    primaryCatalog,
    chosenLocation,
    draftLocation,
    defaultBaseBranch,
    draftWorktreeOptions,
    worktreeOptions,
    createdWorkspaceId,
    locationValid,
    locationCwd,
    needsProject,
    needsLocation,
    draftProject,
  } = createDraftLocation({
    daemon,
    sidebar,
    draft,
    draftShown,
    sessionId,
    editedSession,
    attachedCount,
    locationsSettled: options.locationsSettled,
  });
  const {
    forkSourceTitle,
    forkSourceRef,
    forkContext,
    forkPending,
    clearForkState,
    refreshForkForHost,
    retryForkContext,
    startFork,
    forkBlockedReason,
  } = createDraftFork({
    files,
    setFiles,
    setError,
    activeHostId,
    primaryHostId,
    buildForkContext: daemon.buildForkContext,
  });
  const hasContent = createMemo(
    () => hasMeaningfulNewThreadDraft(draft(), attachedCount()) || forkSourceRef() !== null,
  );
  const draftClient = createMemo(() => daemon.getRoutedClientForHost(newThreadHostId()));
  const hostScope = createHostScope({
    daemon,
    hostId: newThreadHostId,
    client: draftClient,
    primaryCatalog: options.harnessCatalog,
  });

  const harnessCatalog = () =>
    activeHostId() ? hostScope.remoteCatalog() : options.harnessCatalog();
  const harnessesSettled = () =>
    activeHostId() ? hostScope.remoteCatalogLoaded() : (options.harnessesSettled?.() ?? true);

  const movedFolderId = createMemo(() => {
    const d = draft();
    if (!d.hasExplicitFolder) return null;
    return sidebar.state().folders.find((f) => f.id === d.folderId)?.id ?? null;
  });
  const harnessOrigin = createMemo(() => draft().harnessOrigin);
  const pendingAgentId = createMemo(() => draft().pendingAgentId);
  const provider = createMemo(() => draft().provider);
  const autoChoice = createMemo<{
    scopeKey: string | null;
    choice: Partial<NewThreadDraft>;
  } | null>((prev = null) => {
    const origin = harnessOrigin();
    if (
      origin === "manual" ||
      pendingAgentId() ||
      createdWorkspaceId() ||
      forkSourceTitle() ||
      (activeHostId() && !draftShown())
    ) {
      return null;
    }
    const state = draftSidebar()?.state();
    if (!state) return null;
    const loc = draftLocation();
    const entries = harnessCatalog();
    const loaded = harnessesSettled() && entries.length > 0;
    const project = resolveProjectDraftHarness(
      loc,
      catalog(),
      state,
      hostScope.profiles(),
      entries.length || harnessesSettled() ? entries : null,
    );
    const projectId = getLocationProjectId(loc, catalog());
    const hasDefault = Boolean(projectId && state.projectDefaults?.[projectId]);
    const available = (id: string | null | undefined) => entries.some((e) => e.provider === id);
    const saved = provider();
    if (
      !project &&
      origin !== "project" &&
      (saved || origin === "global") &&
      !(hasDefault && loaded && saved && !available(saved))
    ) {
      return null;
    }

    const scopeKey = joinResetKey(sessionId(), activeHostId(), projectId, hasDefault);
    const pinned = prev?.scopeKey === scopeKey ? prev.choice : null;
    if (project) {
      if (
        pinned?.harnessOrigin === "project" &&
        pinned.provider === project.provider &&
        pinned.profileId === project.profileId
      ) {
        if (pinned.modelId !== null || project.modelId === null) return prev;
        const { modelId, thinkingOptionId, modeId } = project;
        return { scopeKey, choice: { ...pinned, modelId, thinkingOptionId, modeId } };
      }
    } else if (pinned?.harnessOrigin === "global" && (!hasDefault || available(pinned.provider))) {
      return prev;
    }
    const choice = project ?? resolveGlobalDraftHarness(entries, state);
    return { scopeKey: newThreadOpen() && loaded && choice.provider ? scopeKey : null, choice };
  });

  const shownDraft = createMemo<NewThreadDraft>(() => {
    const auto = autoChoice();
    return auto ? { ...draft(), ...auto.choice } : draft();
  });

  const targetIssue = createMemo(() => {
    const auto = autoChoice();
    const issueProvider =
      auto && (provider() || auto.scopeKey !== null) ? (auto.choice.provider ?? null) : provider();
    return draftTargetIssue({
      location: chosenLocation(),
      locationValid: locationValid(),
      locationsSettled: catalog().loaded === true,
      provider: issueProvider,
      harnesses: harnessCatalog(),
      harnessesSettled: harnessesSettled(),
    });
  });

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

  const blockedReason = () => {
    const forkReason = forkBlockedReason();
    if (forkReason) return forkReason;
    if (needsProject()) return NO_PROJECT_REASON;
    return needsLocation() ? UNSET_PROJECT_REASON : null;
  };

  const patchDraft = (patch: Partial<NewThreadDraft>) => {
    const next = setDraft((current) => ({ ...current, ...patch }));
    saveNewThreadDraft(next);
  };
  const editDraft = (patch: Partial<NewThreadDraft> = {}) => {
    resetSessionId = null;
    setEditedSession(latestSessionId);
    patchDraft({
      ...patch,
      pendingAgentId: null,
      pendingClientMessageId: null,
      pendingHadImages: false,
      pendingHadAttachments: false,
    });
  };
  const editChoice = (patch: Partial<NewThreadDraft>) => editDraft({ ...shownDraft(), ...patch });
  const persistFolderChange = (next: NewThreadDraft) => {
    const holdsSubmission =
      !hasContent() && !next.pendingAgentId && loadNewThreadDraft().pendingAgentId;
    if (!holdsSubmission) saveNewThreadDraft(next);
  };
  const clearDraftFolder = (cur = draft()) => {
    if (!cur.hasExplicitFolder && cur.folderId === null) return;
    const prevFolderId = cur.folderId;
    setDraft((current) => ({ ...current, folderId: null, hasExplicitFolder: false }));
    const stored = loadNewThreadDraft();
    if (stored.hasExplicitFolder && stored.folderId === prevFolderId) {
      saveNewThreadDraft({ ...stored, folderId: null, hasExplicitFolder: false });
    }
  };
  const setDraftFolder = (folderId: string | null) => {
    if (folderId === null) {
      clearDraftFolder();
      return;
    }
    const next = setDraft((current) => ({ ...current, folderId, hasExplicitFolder: true }));
    persistFolderChange(next);
  };

  createEffect(
    () => {
      const cur = draft();
      return (sidebar.initialSettled?.() ?? true) &&
        cur.hasExplicitFolder &&
        cur.folderId &&
        !sidebar.state().folders.some((f) => f.id === cur.folderId)
        ? cur
        : null;
    },
    (clear) => {
      if (clear) clearDraftFolder(clear);
    },
  );

  createEffect(
    () => {
      const createdLocationId = draft().createdWorkspaceId;
      return createdLocationId && catalog().loaded && catalog().locationById.has(createdLocationId);
    },
    (ready) => {
      if (ready) patchDraft({ createdWorkspaceId: null });
    },
  );

  createEffect(
    () => {
      const locations = daemon.locations();
      const pending = pendingThreads.pendingCreations();
      if (pendingThreads.pendingList().length === 0) return undefined;
      return { locations, pending };
    },
    (context) => {
      if (!context) return;
      const { locations, pending } = context;
      const stored = loadNewThreadDraft();
      const { pendingAgentId: pendingThreadId, createdWorkspaceId: createdLocationId } = stored;
      if (!pendingThreadId || !createdLocationId) return;
      if (pending[pendingThreadId]?.input.locationId !== createdLocationId) return;
      if (locations.some((w) => w.id === createdLocationId)) {
        saveNewThreadDraft({ ...stored, createdWorkspaceId: null });
      }
    },
  );

  const resetDraft = () => {
    bumpSessionId();
    setDraft(createEmptyNewThreadDraft());
    setDraftContent({ text: "", mentions: [] });
    setPendingWireHydration(false);
    setFiles(NO_FILES);
    clearForkState();
    setError(null);
    setFocusKey(0);
    setPassiveFallback(false);
  };

  createEffect(
    () => {
      if (!pendingWireHydration() || !draftShown()) return undefined;
      const threads = daemon.threads();
      const wire = untrack(() => draft().text);
      return hydrateDraftFromWireText(wire, threads, {
        primaryHostId: primaryHostId(),
        sourceHostId: "",
      });
    },
    (hydrated) => {
      if (!hydrated) return;
      if (hydrated.text !== untrack(draftContent).text) {
        setDraftContent({ text: hydrated.text, mentions: hydrated.bindings });
      }
      if (!hasPotentialWireMention(hydrated.text)) {
        setPendingWireHydration(false);
      }
    },
  );

  createEffect(
    () => {
      const threads = daemon.threads();
      const curDraft = draft();
      const createdId = curDraft.pendingAgentId;
      return {
        createdId: createdId && hasCreatedPendingThread(curDraft, threads) ? createdId : null,
        open: newThreadOpen(),
        pending: pendingThreads.pendingList(),
        threads,
      };
    },
    ({ createdId, open, pending, threads }) => {
      if (createdId) {
        const latest = loadNewThreadDraft();
        if (latest.pendingAgentId === createdId && latest.hasExplicitFolder) {
          sidebar.moveThreadToFolder(createdId, latest.folderId);
        }
        clearNewThreadDraftIfFor(createdId);
        resetDraft();
        if (open) {
          setDraftOpen(false);
          daemon.setSelectedId(createdId);
        }
        return;
      }
      pendingThreads.reconcileFailedThreads(threads, pending);
    },
  );

  const focusComposer = () => setFocusKey((k) => (k > 0 ? k + 1 : 1));
  const blurComposer = () => setFocusKey((k) => (k < 0 ? k - 1 : -1));

  const openDraft = (text = "", folderId?: string | null, opts?: { focus?: boolean }) => {
    const cur = draft();
    if (!hasContent() && !cur.createdWorkspaceId) {
      const keepsFolder = folderId === undefined && cur.hasExplicitFolder && !cur.pendingAgentId;
      if (cur.pendingAgentId) clearNewThreadDraftIfFor(cur.pendingAgentId);
      bumpSessionId();
      resetSessionId = latestSessionId;
      setDraft({
        ...createEmptyNewThreadDraft(),
        text,
        ...(keepsFolder ? { folderId: cur.folderId, hasExplicitFolder: true } : {}),
      });
      const hydrated = hydrateContent(text);
      setDraftContent(hydrated);
      setPendingWireHydration(hasPotentialWireMention(hydrated.text));
      clearForkState();
      setError(null);
    }
    const passive = opts?.focus === false;
    setPassiveFallback(passive);
    setDraftOpen(true);
    if (passive) blurComposer();
    else focusComposer();
    if (folderId !== undefined) setDraftFolder(folderId);
  };

  const dropBlankFolder = () => {
    const cur = draft();
    if (!cur.hasExplicitFolder || cur.pendingAgentId || hasContent()) return;
    setDraft((current) => ({ ...current, folderId: null, hasExplicitFolder: false }));
    const stored = loadNewThreadDraft();
    const storesOnlyFolder =
      stored.hasExplicitFolder &&
      stored.folderId === cur.folderId &&
      !stored.pendingAgentId &&
      !stored.createdWorkspaceId &&
      !hasMeaningfulNewThreadDraft(stored);
    if (storesOnlyFolder) draftStorage.clearNewThreadDraft();
  };

  const openInboxDraft = (text = "", opts?: { focus?: boolean }) => {
    const resetFolder = !hasContent() && !draft().createdWorkspaceId;
    if (resetFolder) dropBlankFolder();
    openDraft(text, resetFolder ? null : undefined, opts);
  };

  const closeDraft = () => {
    if (newThreadOpen()) dropBlankFolder();
    setPassiveFallback(false);
    setFocusKey(0);
    setDraftOpen(false);
  };

  const dropHostFiles = () => {
    bumpSessionId();
    setFiles((prev) => ({
      images: [],
      uploads: [],
      attachments: prev.attachments.filter(
        (att) => att.type !== "uploaded_file" && !isForkTranscript(att),
      ),
    }));
  };

  const clearForkContext = () => {
    clearForkState();
    const prevFiles = files();
    const nextAttachments = prevFiles.attachments.filter((att) => !isForkTranscript(att));
    if (nextAttachments.length !== prevFiles.attachments.length) {
      setFiles({ ...prevFiles, attachments: nextAttachments });
    }
    setError(null);
    if (draft().pendingAgentId) editDraft();
    focusComposer();
  };

  const startForkDraft = (
    source: RenAgent,
    attachment: ForkContextAttachment,
    boundary?: ForkBoundary,
  ) => {
    const sourceHostId = remoteHostId(hostIdFromKey(source.id));
    const sourceCatalog = catalogForHost(sourceHostId);
    const ref: ForkSourceRef = {
      threadId: asHostKey(source.id),
      hostId: sourceHostId,
      ...(boundary ? { boundary } : {}),
    };
    if (sourceHostId !== activeHostId()) dropHostFiles();
    startFork(threadDisplayName(source), ref, attachment);
    setError(null);
    editDraft(resolveForkDraftPatch(source, sourceHostId, daemon.locations(), sourceCatalog));
    setPassiveFallback(false);
    setDraftOpen(true);
    focusComposer();
  };

  const handleStorageEvent = (e: Pick<StorageEvent, "key" | "newValue">) => {
    if (e.key !== NEW_THREAD_DRAFT_STORAGE_KEY) return;
    if (e.newValue === null && !newThreadOpen() && attachedCount() === 0) resetDraft();
  };

  const applyProfile = (profile: Profile) => {
    editDraft(resolveProfileDraftPatch(profile, harnessCatalog()));
  };

  const changeModel = (nextHarness: string | null, nextModelId: string) => {
    const patch = resolveModelChangePatch({
      nextHarness,
      nextModelId,
      shownDraft: shownDraft(),
      entry: harnessEntry(),
      harnessCatalog: harnessCatalog(),
      providerPrefs: draftSidebar()?.state().providerPrefs ?? {},
      reasoningId: reasoningId(),
      permissionId: permissionId(),
    });
    if (patch) editChoice(patch);
  };

  const submission = createMemo(() => {
    if (!draftHostOnline() || !hasContent() || hasPendingUploads(files()) || forkPending()) {
      return null;
    }
    if (!catalog().loaded && !locationValid()) return null;
    const issue = targetIssue();
    if (issue) return issue.message;
    const entry = harnessEntry();
    const model = activeModel();
    if (!entry || !model) {
      const harness = shownDraft().provider;
      const translator = i18n();
      return harness
        ? translator.t("threads.draft.harnessModelsLoading", {
            harness: formatHarnessLabel(harness),
          })
        : translator.t("threads.draft.modelsLoading");
    }
    const chosen = draftLocation();
    if (!chosen || !locationValid()) {
      return i18n().t("threads.draft.selectedLocationUnavailable");
    }
    return { entry, model, chosen };
  });

  const submit = async (): Promise<void> => {
    const ready = submission();
    if (!ready) return;
    if (typeof ready === "string") {
      setError(ready);
      return;
    }
    const { entry, model, chosen } = ready;
    const chosenOptions = worktreeOptions();
    const currentShown = shownDraft();
    const submitted = {
      ...currentShown,
      providerOptions: verifiedOptions(currentShown),
      carriesOptions: false,
    };
    const attached = files();
    const content = draftContent();
    const text = serializeMentionsForWire(content.text, content.mentions).trim();
    const harnessId = entry.provider;
    const pref = {
      modelId: model.id,
      thinkingOptionId: reasoningId(),
      modeId: permissionId(),
    };
    const hostId = activeHostId();
    const reuseIds = canReusePendingSubmissionIds(submitted, attached.images.length, {
      hostId,
      location: chosen,
      provider: harnessId,
    });
    const rawId =
      (reuseIds && submitted.pendingAgentId && rawIdFromKey(submitted.pendingAgentId)) ||
      asRawId(crypto.randomUUID());
    const threadId = toHostKey(hostId, rawId);
    const clientMessageId = (reuseIds && submitted.pendingClientMessageId) || crypto.randomUUID();
    await launchThread(
      {
        hostId,
        threadId,
        rawId,
        clientMessageId,
        text,
        submitted,
        harnessId,
        pref,
        files: attached,
        chosen,
        chosenOptions,
        currentCatalog: catalog(),
        harnesses: harnessCatalog(),
        startFolderId: movedFolderId(),
      },
      {
        daemon,
        sidebar,
        optimistic,
        pendingThreads,
        onLaunch: options.onLaunch,
        closeDraft: () => {
          resetDraft();
          setDraftOpen(false);
        },
      },
    );
  };

  const setDraftProjectDefault = (value: ProjectDefault | null) => {
    const project = draftProject();
    const store = draftSidebar();
    if (!project || !store) return;
    editChoice({ harnessOrigin: "manual" });
    store.setProjectDefault(project.projectId, value);
  };
  const draftProjectDefault = createMemo<DraftProjectDefault | null>(() => {
    const project = draftProject();
    const store = draftSidebar();
    if (!project || !store) return null;
    return {
      label: project.label,
      value: store.state().projectDefaults?.[project.projectId] ?? null,
      set: setDraftProjectDefault,
    };
  });
  const composerDraftConfig = {
    get projectDefault() {
      return draftProjectDefault();
    },
    get sessionId() {
      return sessionId();
    },
    get text() {
      return draftContent().text;
    },
    get mentions() {
      return draftContent().mentions;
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
    get hasForkContext() {
      return forkContext() !== null;
    },
    get needsLocation() {
      return needsLocation();
    },
    get canSubmit() {
      const ready = submission();
      return ready !== null && typeof ready !== "string";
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
    onTextChange: (text: string, mentions: DraftMentionBinding[] = []) => {
      setPendingWireHydration(false);
      setDraftContent({ text, mentions });
      editDraft({
        text: serializeMentionsForWire(text, mentions, primaryHostId()),
        hostId: activeHostId(),
        hasExplicitHost: true,
      });
    },
    onUpdateFiles: (updater: (draft: FileDraft) => FileDraft, forSessionId: number) => {
      if (forSessionId !== sessionId()) return;
      const previous = files();
      let nextError = error();
      const updated = setFiles((prevFiles) => {
        const next = updater({ ...prevFiles, error: nextError });

        nextError = next.error;
        return { images: next.images, attachments: next.attachments, uploads: next.uploads };
      });
      setError(nextError);
      if (
        (updated.attachments !== previous.attachments || updated.images !== previous.images) &&
        draft().pendingAgentId
      )
        editDraft();
    },
    isUploadPending: (uploadId: string) => isUploadPending(files(), uploadId),
    onClearSystemPrompt: () =>
      editChoice({ systemPrompt: null, systemPromptSource: null, harnessOrigin: "manual" }),
    onChooseLocation: (byKeyboard = false) =>
      setLocationRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, byKeyboard })),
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
      editChoice({
        providerOptions: nextOptions,
        carriesOptions: false,
        harnessOrigin: "manual",
      });
    },
    onSubmit: submit,
  };
  const composerDraft = createMemo(() => (draftShown() ? composerDraftConfig : null));

  const switchHost = (
    nextHost: HostId | null,
    location: NewThreadLocation | null,
    nextWorktreeOptions: NewWorktreeOptions | null,
  ) => {
    setPassiveFallback(false);
    setError(null);
    dropHostFiles();
    editDraft(resolveHostSwitchPatch(nextHost, location, nextWorktreeOptions));
    refreshForkForHost(nextHost);
  };

  const selectHost = (nextHostId: HostId | null) => {
    const nextHost = remoteHostId(nextHostId);
    if (nextHost !== activeHostId()) switchHost(nextHost, null, null);
    else editDraft({ hostId: nextHost, hasExplicitHost: true });
  };

  const applyLocation = (
    location: NewThreadLocation,
    nextWorktreeOptions: NewWorktreeOptions | null = null,
  ) => {
    if (location.kind === "workspace" && isPendingWorkspace(location.workspaceId)) return;
    const fromFreshDraft = resetSessionId === latestSessionId && sessionId() !== latestSessionId;
    const nextHost = remoteHostId(locationHostId(location));
    const currentHost = fromFreshDraft ? null : activeHostId();
    if (nextHost !== currentHost) {
      switchHost(nextHost, location, nextWorktreeOptions);
      return;
    }
    const baseCarries = fromFreshDraft
      ? false
      : draft().carriesOptions ||
        (Boolean(draft().providerOptions) &&
          locationCwd(location) !== locationCwd(draftLocation()));
    const curOrigin = fromFreshDraft ? null : shownDraft().harnessOrigin;
    const state = fromFreshDraft ? sidebar.state() : draftSidebar()?.state();
    const activeCatalog = fromFreshDraft ? primaryCatalog() : catalog();
    const choosesAgain =
      curOrigin !== "manual" &&
      (curOrigin === "project" ||
        (state && hasConfiguredProjectDefault(location, activeCatalog, state)));
    setPassiveFallback(false);
    editDraft({
      destination: location,
      worktreeOptions: nextWorktreeOptions,
      createdWorkspaceId: null,
      carriesOptions: baseCarries,
      ...(choosesAgain ? NO_CHOICE : {}),
    });
  };

  const folderName = createMemo(() => {
    const id = movedFolderId();
    return id ? (sidebar.state().folders.find((f) => f.id === id)?.name ?? null) : null;
  });

  return {
    newThreadOpen,
    passiveFallback,
    hasContent,
    catalog,
    needsProject,
    primaryCatalog,
    catalogForHost,
    location: draftLocation,
    chosenLocation,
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
    forkSourceRef,
    forkContext,
    clearForkContext,
    retryForkContext,
    closeDraft,
    folderId: movedFolderId,
    folderName,
    clearDraftFolder: () => clearDraftFolder(),
    focusComposer,
    selectHost,
    selectLocation: (
      location: NewThreadLocation,
      nextWorktreeOptions: NewWorktreeOptions | null = null,
    ) => applyLocation(location, nextWorktreeOptions),
    sentThreadId,
    newThreadHostId,
    hostScope,
    draftHostOnline,
    movePendingToFolder: (threadId: string, nextId: string | null) => {
      pendingThreads.patchPending(threadId, { folderId: nextId });
      draftStorage.patchIfPending(threadId, { folderId: nextId, hasExplicitFolder: true });
    },
    dismissFailed,
    handleStorageEvent,
  };
}
