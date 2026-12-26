import { batch, createEffect, createMemo, createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { browserStorage } from "../platform/browserStorage";
import { isRecord } from "../records";
import { threadDisplayName } from "../daemon/threads";
import { hostIdFromKey, rawIdFromKey } from "../daemon/hostRef";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { createPendingThreadsOverlay } from "./pendingThreads";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { OptimisticStore } from "../composer/optimistic";
import type { createDaemonStore } from "../daemon/daemon";
import type { HostScopeDaemon } from "../harnesses/hostScope";
import type { Profile } from "../daemon/profileRecords";
import type { CreateThreadOptions } from "./newThreadSubmit";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { SidebarStore } from "../sidebar/sidebarStore";
import {
  prepareForkAttachment,
  replaceForkAttachment,
  resolveForkSourceTitle,
  type ForkContextAttachment,
} from "./threadActions";
import {
  hasConfiguredProjectDefault,
  locationHostId,
  NO_CHOICE,
  NO_FILES,
  parseNewThreadDraftRecord,
  resolveForkDraftPatch,
  resolveHostSwitchPatch,
  resolveModelChangePatch,
  resolveProfileDraftPatch,
  type NewThreadDraft,
} from "./newThreadResolution";
import { createNewThreadDerived } from "./newThreadDerived";
import { submitNewThreadDraft } from "./newThreadSubmit";
import { createNewThreadComposerDraftConfig } from "./newThreadComposerBridge";

export type { DraftTargetIssue } from "./newThreadResolution";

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

const FORBIDDEN_OPTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeRecordKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  return !FORBIDDEN_OPTION_KEYS.has(trimmed) && !(trimmed in Object.prototype);
}

function isSafePendingAgentId(id: string): boolean {
  return isSafeRecordKey(id) && isSafeRecordKey(rawIdFromKey(id));
}

function sanitizeProviderOptions(
  options: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!options) return null;
  const root: Record<string, unknown> = {};
  const stack: Array<{
    source: Record<string, unknown> | unknown[];
    target: Record<string, unknown> | unknown[];
  }> = [{ source: options, target: root }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) continue;
    const { source, target } = frame;
    if (Array.isArray(source) && Array.isArray(target)) {
      for (const item of source) {
        if (item === null || typeof item !== "object") {
          target.push(item);
        } else if (Array.isArray(item)) {
          const child: unknown[] = [];
          target.push(child);
          stack.push({ source: item, target: child });
        } else {
          const child: Record<string, unknown> = {};
          target.push(child);
          stack.push({ source: item as Record<string, unknown>, target: child });
        }
      }
      continue;
    }
    if (!Array.isArray(source) && !Array.isArray(target)) {
      for (const [key, entry] of Object.entries(source)) {
        if (FORBIDDEN_OPTION_KEYS.has(key)) continue;
        if (entry === null || typeof entry !== "object") {
          target[key] = entry;
        } else if (Array.isArray(entry)) {
          const child: unknown[] = [];
          target[key] = child;
          stack.push({ source: entry, target: child });
        } else {
          const child: Record<string, unknown> = {};
          target[key] = child;
          stack.push({ source: entry as Record<string, unknown>, target: child });
        }
      }
    }
  }
  return root;
}

function destinationWasTruncated(
  rawDestination: unknown,
  normalized: NewThreadLocation | null,
): boolean {
  if (!isRecord(rawDestination) || !normalized) return false;
  const check = (rawField: unknown, normalizedField: string | null | undefined) =>
    typeof rawField === "string" && rawField.trim() !== (normalizedField ?? "");
  if (normalized.kind === "directory") {
    return (
      check(rawDestination.directoryPath, normalized.directoryPath) ||
      check(rawDestination.projectId, normalized.projectId) ||
      check(rawDestination.serverId, normalized.serverId)
    );
  }
  if (normalized.kind === "workspace") {
    return (
      check(rawDestination.workspaceId, normalized.workspaceId) ||
      check(rawDestination.projectId, normalized.projectId)
    );
  }
  return (
    check(rawDestination.projectId, normalized.projectId) ||
    check(rawDestination.serverId, normalized.serverId)
  );
}

function sameLocationIdentity(a: NewThreadLocation | null, b: NewThreadLocation | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "workspace" && b.kind === "workspace") {
    return a.workspaceId === b.workspaceId && (a.projectId ?? null) === (b.projectId ?? null);
  }
  if (a.kind === "worktree" && b.kind === "worktree") {
    return a.projectId === b.projectId && (a.serverId ?? null) === (b.serverId ?? null);
  }
  if (a.kind === "directory" && b.kind === "directory") {
    return (
      a.directoryPath === b.directoryPath &&
      (a.projectId ?? null) === (b.projectId ?? null) &&
      (a.serverId ?? null) === (b.serverId ?? null)
    );
  }
  return false;
}

export interface PendingSubmissionReuseTarget {
  hostId?: string | null;
  destination?: NewThreadLocation | null;
  cwd?: string | null;
  provider?: string | null;
}

export function loadNewThreadDraft(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): NewThreadDraft {
  const empty = createEmptyNewThreadDraft();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return empty;
    const draft = parseNewThreadDraftRecord(parsed);
    const dropPending =
      (draft.pendingAgentId !== null && !isSafePendingAgentId(draft.pendingAgentId)) ||
      destinationWasTruncated(parsed.destination, draft.destination);
    return {
      ...draft,
      providerOptions: sanitizeProviderOptions(draft.providerOptions),
      ...(dropPending ? { pendingAgentId: null, pendingClientMessageId: null } : {}),
    };
  } catch {
    return empty;
  }
}

export function canReusePendingSubmissionIds(
  draft: Pick<NewThreadDraft, "pendingAgentId" | "pendingHadImages" | "pendingHadAttachments"> &
    Partial<Pick<NewThreadDraft, "hostId" | "destination" | "provider">>,
  imageCount = 0,
  target?: PendingSubmissionReuseTarget,
): boolean {
  if (!draft.pendingAgentId || !isSafePendingAgentId(draft.pendingAgentId)) return false;
  if (draft.pendingHadAttachments || (draft.pendingHadImages && imageCount <= 0)) return false;

  const pendingHost: string | null = hostIdFromKey(draft.pendingAgentId);
  const hasDraftHostContext = draft.hostId !== undefined || draft.destination !== undefined;
  let effectiveDraftHost: string | null = pendingHost;
  if (hasDraftHostContext) {
    const draftHost = draft.hostId ?? null;
    const destHost = locationHostId(draft.destination);
    if (draft.destination) {
      if (draftHost !== null && draftHost !== destHost) return false;
      effectiveDraftHost = destHost;
    } else {
      effectiveDraftHost = draftHost;
    }
    if (pendingHost !== effectiveDraftHost) return false;
  }

  if (target) {
    if (target.hostId !== undefined) {
      const targetHost = target.hostId ?? null;
      if (targetHost !== pendingHost || targetHost !== effectiveDraftHost) return false;
    }
    if (
      target.destination !== undefined &&
      !sameLocationIdentity(draft.destination ?? null, target.destination ?? null)
    ) {
      return false;
    }
    if (target.cwd !== undefined) {
      if (
        draft.destination?.kind !== "directory" ||
        draft.destination.directoryPath !== target.cwd
      ) {
        return false;
      }
    }
    if (target.provider !== undefined && (draft.provider ?? null) !== (target.provider ?? null)) {
      return false;
    }
  }

  return true;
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
    | "primaryThreads"
    | "locations"
    | "primaryLocations"
    | "projects"
    | "profiles"
    | "connState"
    | "selectedId"
    | "setSelectedId"
    | "getClient"
    | "getClientForHost"
  > &
    HostScopeDaemon & {
      createThread: (options: CreateThreadOptions) => Promise<void>;
    };
  sidebar: Pick<
    SidebarStore,
    | "state"
    | "moveThreadToFolder"
    | "setThreadPinned"
    | "setThreadUnread"
    | "recordNewThreadChoice"
    | "expandFolder"
    | "expandSection"
  > & {
    initialSettled?: () => boolean;
  };
  optimistic: OptimisticStore;
  harnessCatalog: () => readonly HarnessCatalogEntry[];
  harnessesSettled?: () => boolean;
  locationsSettled?: () => boolean;
  draftPresented?: () => boolean;
  onLaunch?: () => void;
}

export function createNewThreadStore(options: NewThreadStoreOptions) {
  const { daemon, sidebar, optimistic } = options;
  const primaryHostId = () => daemon.hostPool.primaryHost()?.serverId ?? null;
  const remoteHostId = (hostId: string | null) =>
    hostId && hostId !== primaryHostId() ? hostId : null;

  const [newThreadOpen, setDraftOpen] = createSignal(false);
  const [passiveFallback, setPassiveFallback] = createSignal(false);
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

  const derived = createNewThreadDerived({
    daemon,
    sidebar,
    draft,
    draftShown,
    files,
    primaryHarnessCatalog: options.harnessCatalog,
    harnessesSettled: options.harnessesSettled,
    locationsSettled: options.locationsSettled,
    remoteHostId,
    hasMeaningfulDraft: hasMeaningfulNewThreadDraft,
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
  const editChoice = (patch: Partial<NewThreadDraft>) =>
    editDraft({ ...derived.shownDraft(), ...patch });
  const patchAutomaticChoice = (patch: Partial<NewThreadDraft>) => {
    const next = { ...draft(), ...patch };
    setDraft(next);
    if (hasMeaningfulNewThreadDraft(next)) saveNewThreadDraft(next);
  };
  const persistFolderChange = (next: NewThreadDraft) => {
    const holdsSubmission =
      !derived.hasContent() && !next.pendingAgentId && loadNewThreadDraft().pendingAgentId;
    if (!holdsSubmission) saveNewThreadDraft(next);
  };
  const clearDraftFolder = () => {
    const cur = draft();
    if (!cur.hasExplicitFolder && cur.folderId === null) return;
    const prevFolderId = cur.folderId;
    setDraft({ ...cur, folderId: null, hasExplicitFolder: false });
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
    const next = { ...draft(), folderId, hasExplicitFolder: true };
    setDraft(next);
    persistFolderChange(next);
  };

  createEffect(() => {
    if (!(sidebar.initialSettled?.() ?? true)) return;
    const cur = draft();
    if (!cur.hasExplicitFolder || !cur.folderId) return;
    if (sidebar.state().folders.some((f) => f.id === cur.folderId)) return;
    clearDraftFolder();
  });

  createEffect(() => {
    const createdLocationId = draft().createdWorkspaceId;
    if (createdLocationId && derived.catalog().locationById.has(createdLocationId))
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

  const resetDraft = () => {
    batch(() => {
      setSessionId((id) => id + 1);
      setDraft(createEmptyNewThreadDraft());
      setFiles(NO_FILES);
      setForkSource(null);
      setError(null);
      setFocusKey(0);
      setPassiveFallback(false);
    });
  };

  createEffect(() => {
    const threads = daemon.threads();
    const curDraft = draft();
    const createdId = curDraft.pendingAgentId;
    if (createdId && hasCreatedPendingThread(curDraft, threads)) {
      const latest = loadNewThreadDraft();
      if (latest.pendingAgentId === createdId && latest.hasExplicitFolder) {
        sidebar.moveThreadToFolder(createdId, latest.folderId);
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
    const entries = derived.harnessCatalog();
    if (entries.length === 0) return;
    if (derived.awaitsChoice()) {
      if (derived.harnessesSettled()) patchAutomaticChoice(derived.shownDraft());
      return;
    }
    const loc = derived.draftLocation();
    const hostId = derived.activeHostId();
    const projectSeed = derived.resolveProjectSeed(hostId, loc);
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
    if (!derived.harnessesSettled()) return;
    const currentUnavailable = Boolean(
      cur.provider && !entries.some((e) => e.provider === cur.provider),
    );
    if (
      cur.harnessOrigin === "project" ||
      (hasConfiguredProjectDefault(hostId, loc, derived.primaryCatalog(), sidebar.state()) &&
        currentUnavailable)
    ) {
      patchAutomaticChoice(NO_CHOICE);
    }
  });

  const focusComposer = () => setFocusKey((k) => (k > 0 ? k + 1 : 1));
  const blurComposer = () => setFocusKey((k) => (k < 0 ? k - 1 : -1));

  const openDraft = (text = "", folderId?: string | null, opts?: { focus?: boolean }) => {
    batch(() => {
      const cur = draft();
      if (!derived.hasContent() && !cur.createdWorkspaceId) {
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
      const passive = opts?.focus === false;
      setPassiveFallback(passive);
      setDraftOpen(true);
      if (passive) blurComposer();
      else focusComposer();
      if (folderId !== undefined) setDraftFolder(folderId);
    });
  };

  const dropBlankFolder = () => {
    const cur = draft();
    if (!cur.hasExplicitFolder || cur.pendingAgentId || derived.hasContent()) return;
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

  const openInboxDraft = (text = "", opts?: { focus?: boolean }) =>
    batch(() => {
      if (!draft().createdWorkspaceId) dropBlankFolder();
      openDraft(text, undefined, opts);
    });

  const closeDraft = () => {
    batch(() => {
      if (newThreadOpen()) dropBlankFolder();
      setPassiveFallback(false);
      setFocusKey(0);
      setDraftOpen(false);
    });
  };

  const dropHostFiles = () => {
    setSessionId((id) => id + 1);
    setFiles((prev) => ({
      images: [],
      uploads: [],
      attachments: prev.attachments.filter((att) => att.type !== "uploaded_file"),
    }));
  };

  const startForkDraft = (source: RenAgent, attachment: ForkContextAttachment) => {
    const sourceTitle = threadDisplayName(source);
    const forked = prepareForkAttachment(attachment, sourceTitle);
    const sourceHostId = hostIdFromKey(source.id);
    const sourceCatalog = derived.catalogForHost(sourceHostId);
    batch(() => {
      if (sourceHostId !== derived.activeHostId()) dropHostFiles();
      setForkSource(sourceTitle);
      setFiles((prev) => ({
        ...prev,
        attachments: replaceForkAttachment(prev.attachments, forked),
      }));
      setError(null);
      editDraft(resolveForkDraftPatch(source, sourceHostId, daemon.locations(), sourceCatalog));
      setPassiveFallback(false);
      setDraftOpen(true);
      focusComposer();
    });
  };

  const handleStorageEvent = (e: Pick<StorageEvent, "key" | "newValue">) => {
    if (e.key !== NEW_THREAD_DRAFT_STORAGE_KEY) return;
    if (e.newValue === null && !newThreadOpen() && derived.attachedCount() === 0) resetDraft();
  };

  const applyProfile = (profile: Profile) => {
    editDraft(resolveProfileDraftPatch(profile, derived.harnessCatalog()));
  };

  const changeModel = (nextHarness: string | null, nextModelId: string) => {
    const patch = resolveModelChangePatch({
      nextHarness,
      nextModelId,
      shownDraft: derived.shownDraft(),
      entry: derived.harnessEntry(),
      harnessCatalog: derived.harnessCatalog(),
      providerPrefs: sidebar.state().providerPrefs,
      reasoningId: derived.reasoningId(),
      permissionId: derived.permissionId(),
    });
    if (patch) editChoice(patch);
  };

  const submit = () =>
    submitNewThreadDraft({
      daemon,
      sidebar,
      optimistic,
      pendingThreads,
      primaryHostId,
      remoteHostId,
      activeHostId: derived.activeHostId,
      draftHostOnline: derived.draftHostOnline,
      shownDraft: derived.shownDraft,
      files,
      harnessEntry: derived.harnessEntry,
      activeModel: derived.activeModel,
      targetIssue: derived.targetIssue,
      draftLocation: derived.draftLocation,
      worktreeOptions: derived.worktreeOptions,
      locationValid: derived.locationValid,
      reasoningId: derived.reasoningId,
      permissionId: derived.permissionId,
      catalog: derived.catalog,
      harnessCatalogFor: derived.harnessCatalogFor,
      movedFolderId: derived.movedFolderId,
      canReusePendingIds: (submittedDraft, imageCount) =>
        canReusePendingSubmissionIds(submittedDraft, imageCount, {
          hostId: remoteHostId(locationHostId(derived.draftLocation()) ?? derived.activeHostId()),
          destination: derived.draftLocation(),
          provider: derived.harnessEntry()?.provider ?? null,
        }),
      saveDraft: (next) =>
        saveNewThreadDraft({
          ...next,
          hostId:
            next.hostId ?? remoteHostId(locationHostId(next.destination) ?? derived.activeHostId()),
          provider: next.provider ?? derived.harnessEntry()?.provider ?? null,
        }),
      clearDraftIfFor: clearNewThreadDraftIfFor,
      patchStoredDraftFor,
      setError,
      resetDraft,
      setDraftOpen,
      onLaunch: options.onLaunch,
    });

  const composerDraftConfig = createNewThreadComposerDraftConfig({
    sessionId,
    draft,
    shownDraft: derived.shownDraft,
    files,
    setFiles,
    error,
    setError,
    targetIssue: derived.targetIssue,
    blockedReason: derived.blockedReason,
    needsLocation: derived.needsLocation,
    draftHostOnline: derived.draftHostOnline,
    locationValid: derived.locationValid,
    harnessEntry: derived.harnessEntry,
    activeModel: derived.activeModel,
    hasContent: derived.hasContent,
    reasoningId: derived.reasoningId,
    permissionId: derived.permissionId,
    draftLocation: derived.draftLocation,
    locationCwd: derived.locationCwd,
    matchedProfileId: derived.matchedProfileId,
    focusKey,
    editDraft,
    editChoice,
    requestLocation: (byKeyboard) =>
      setLocationRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, byKeyboard })),
    changeModel,
    applyProfile,
    submit,
  });
  const composerDraft = createMemo(() => (draftShown() ? composerDraftConfig : null));

  const selectHost = (nextHostId: string | null) => {
    const normalized = remoteHostId(nextHostId);
    if (normalized === derived.activeHostId()) return;
    batch(() => {
      setPassiveFallback(false);
      setError(null);
      dropHostFiles();
      editDraft(resolveHostSwitchPatch(normalized, null, null));
    });
  };

  const folderName = createMemo(() => {
    const id = derived.movedFolderId();
    return id ? (sidebar.state().folders.find((f) => f.id === id)?.name ?? null) : null;
  });

  return {
    newThreadOpen,
    passiveFallback,
    hasContent: derived.hasContent,
    catalog: derived.catalog,
    needsProject: derived.needsProject,
    primaryCatalog: derived.primaryCatalog,
    location: derived.draftLocation,
    chosenLocation: () => draft().destination,
    locationUnavailable: () => derived.targetIssue()?.field === "location",
    locationRequest,
    worktreeOptions: derived.worktreeOptions,
    draftWorktreeOptions: derived.draftWorktreeOptions,
    defaultBaseBranch: derived.defaultBaseBranch,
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
    folderId: derived.movedFolderId,
    folderName,
    clearDraftFolder,
    focusComposer,
    selectHost,
    selectLocation: (
      location: NewThreadLocation,
      nextWorktreeOptions: NewWorktreeOptions | null = null,
    ) => {
      const nextHost = remoteHostId(locationHostId(location));
      const hostChanged = nextHost !== derived.activeHostId();
      if (hostChanged) {
        batch(() => {
          setPassiveFallback(false);
          dropHostFiles();
          editDraft(resolveHostSwitchPatch(nextHost, location, nextWorktreeOptions));
        });
        return;
      }
      const baseCarries =
        draft().carriesOptions ||
        (Boolean(draft().providerOptions) &&
          derived.locationCwd(location) !== derived.locationCwd(derived.draftLocation()));
      const curOrigin = draft().harnessOrigin;
      const choosesAgain =
        curOrigin !== "manual" &&
        (curOrigin === "project" ||
          hasConfiguredProjectDefault(
            nextHost,
            location,
            derived.primaryCatalog(),
            sidebar.state(),
          ));
      batch(() => {
        setPassiveFallback(false);
        editDraft({
          destination: location,
          worktreeOptions: nextWorktreeOptions,
          createdWorkspaceId: null,
          carriesOptions: baseCarries,
          ...(choosesAgain ? NO_CHOICE : {}),
        });
      });
    },
    sentThreadId,
    newThreadHostId: derived.newThreadHostId,
    hostScope: derived.hostScope,
    draftHostOnline: derived.draftHostOnline,
    movePendingToFolder: (threadId: string, nextId: string | null) => {
      pendingThreads.patchPending(threadId, { folderId: nextId });
      patchStoredDraftFor(threadId, { folderId: nextId, hasExplicitFolder: true });
    },
    dismissFailed,
    handleStorageEvent,
  };
}
