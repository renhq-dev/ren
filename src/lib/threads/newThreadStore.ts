import { batch, createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { createOpenSnapshot } from "../interaction/stableOrder";
import type { NewThreadLocation, ProjectDefault } from "@ren/protocol/ren/sidebar";
import { browserStorage } from "../platform/browserStorage";
import { errorText } from "../errorText";
import { FORBIDDEN_RECORD_KEYS, isRecord, isSafeRecordKey } from "../records";
import { hasPendingUploads, isUploadPending, type FileDraft } from "../composer/fileAttachments";
import { NO_PROJECT_REASON, needsProjectCue, UNSET_PROJECT_REASON } from "../composer/firstRun";
import { imagePreviewRefs, outgoingAttachments } from "../composer/images";
import {
  hasPotentialWireMention,
  hydrateDraftFromWireText,
  serializeMentionsForWire,
  type DraftMentionBinding,
} from "../composer/mentions";
import type { OptimisticStore } from "../composer/optimistic";
import { isForkTranscript, type QueueAttachment } from "../composer/queue";
import type { DraftContent } from "../composer/composerDrafts";
import type { createDaemonStore } from "../daemon/daemon";
import {
  hostIdFromKey,
  isRemoteHostKey,
  parseHostKey,
  rawIdFromKey,
  toHostKey,
  type HostIdInput,
  type HostKeyInput,
  type RawIdInput,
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
import { i18n } from "../i18n/runtime";
import {
  buildNewThreadCatalog,
  getLocationProjectId,
  isLocationValid,
  locationHostId,
  resolveCreateLocation,
  resolveDefaultLocation,
  resolvePendingLocation,
} from "../locations/locationCatalog";
import { resolveDraftDetails } from "../locations/newThreadSidebar";
import { withDefaultBase, type NewWorktreeOptions } from "../locations/worktreeOptions";
import type { SidebarStore } from "../sidebar/sidebarStore";
import { parseForkOrigin, parseUserFiles } from "../timeline/timeline";
import {
  createPendingThreadsOverlay,
  resolvePendingCapabilities,
  type PendingThreadInput,
} from "./pendingThreads";
import {
  prepareForkAttachment,
  replaceForkAttachment,
  type ForkBoundary,
  type ForkContextAttachment,
  type ForkContextOptions,
} from "./threadActions";
import {
  draftTargetIssue,
  hasConfiguredProjectDefault,
  NO_CHOICE,
  NO_FILES,
  parseNewThreadDraftRecord,
  resolveForkDraftPatch,
  resolveGlobalDraftHarness,
  resolveHostSwitchPatch,
  resolveModelChangePatch,
  resolveProfileDraftPatch,
  resolveProjectDraftHarness,
  type NewThreadDraft,
} from "./newThreadResolution";

export type { DraftTargetIssue } from "./newThreadResolution";

export interface DraftProjectDefault {
  label: string;
  value: ProjectDefault | null;
  set: (value: ProjectDefault | null) => void;
}

export interface ForkSourceRef {
  threadId: string;
  hostId: string | null;
  boundary?: ForkBoundary | undefined;
}

const ForkStatus = { Idle: "idle", Refreshing: "refreshing", Error: "error" } as const;

interface ForkDraftState {
  sourceTitle: string;
  ref: ForkSourceRef;
  scopeHint: { turnNumber: number | null; totalTurns: number | null };
  refresh:
    | { status: typeof ForkStatus.Idle }
    | { status: typeof ForkStatus.Refreshing }
    | { status: typeof ForkStatus.Error; message: string };
}

export interface ForkDraftContext {
  sourceTitle: string;
  turnNumber: number | null;
  totalTurns: number | null;
  text: string | null;
  refreshing: boolean;
  error: string | null;
  portable: boolean;
}

export interface CreateThreadOptions {
  mode: "reuse" | "worktree" | "directory";
  rawThreadId: RawIdInput;
  hostId?: HostIdInput;
  locationId?: HostKeyInput;
  projectId?: string;
  directoryPath?: string;
  worktreeOptions?: NewWorktreeOptions | null;
  harnessModel: string;
  permissionId?: string | null;
  thinkingOptionId?: string | null;
  systemPrompt?: string | null;
  options?: Record<string, unknown> | null;
  prompt?: string;
  clientMessageId: string;
  attachments?: QueueAttachment[];
  onLocationCreated: (locationId: string) => void;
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
        if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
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
    | "connState"
    | "selectedId"
    | "setSelectedId"
    | "getClient"
    | "getClientForHost"
  > &
    HostScopeDaemon & {
      buildForkContext?: ReturnType<typeof createDaemonStore>["buildForkContext"];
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

export function createNewThreadStore(options: NewThreadStoreOptions) {
  const { daemon, sidebar, optimistic } = options;
  const primaryHostId = () => daemon.hostPool.primaryHost()?.serverId ?? null;
  const remoteHostId = (hostId: string | null) =>
    hostId && hostId !== primaryHostId() ? hostId : null;
  const hydrateContent = (wireText: string): DraftContent => {
    const hydrated = hydrateDraftFromWireText(wireText, untrack(daemon.threads));
    return { text: hydrated.text, mentions: hydrated.bindings };
  };

  const initialDraft = loadNewThreadDraft();
  const initialHydrated = hydrateContent(initialDraft.text);
  const [newThreadOpen, setDraftOpen] = createSignal(false);
  const [passiveFallback, setPassiveFallback] = createSignal(false);
  const draftShown = createMemo(() => newThreadOpen() || Boolean(options.draftPresented?.()));
  const [draft, setDraft] = createSignal<NewThreadDraft>(initialDraft);
  const [draftContent, setDraftContent] = createSignal<DraftContent>(initialHydrated);
  const [pendingWireHydration, setPendingWireHydration] = createSignal(
    hasPotentialWireMention(initialHydrated.text),
  );
  const [sessionId, setSessionId] = createSignal(1);
  const [editedSession, setEditedSession] = createSignal(0);
  const [files, setFiles] = createSignal(NO_FILES);
  const [forkDraft, setForkDraft] = createSignal<ForkDraftState | null>(null);
  let forkRefreshSeq = 0;

  const positiveTurn = (value: number | null | undefined): number | null =>
    typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

  const forkAttachment = createMemo<ForkContextAttachment | null>(() => {
    const att = files().attachments.find(isForkTranscript);
    return att?.type === "text" ? att : null;
  });
  const forkSourceTitle = createMemo(() => forkDraft()?.sourceTitle ?? null);
  const forkSourceRef = createMemo(() => forkDraft()?.ref ?? null);
  const forkPending = createMemo(() => {
    const fork = forkDraft();
    return (
      fork !== null && (fork.refresh.status === ForkStatus.Refreshing || forkAttachment() === null)
    );
  });
  const clearForkState = () => {
    forkRefreshSeq++;
    setForkDraft(null);
  };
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

  const primaryCatalog = createMemo(() =>
    buildNewThreadCatalog(
      daemon.projects(),
      daemon.primaryLocations(),
      daemon.primaryThreads(),
      undefined,
      options.locationsSettled?.() ?? true,
    ),
  );
  const catalogForHost = (hostId: string | null) => {
    if (!hostId) return primaryCatalog();
    const ctx = daemon.getHostContext(hostId);
    const hostLocations = daemon.locations().filter((w) => hostIdFromKey(w.id) === hostId);
    const hostThreads = daemon.threads().filter((a) => hostIdFromKey(a.id) === hostId);
    return buildNewThreadCatalog(
      ctx.projects,
      hostLocations,
      hostThreads,
      hostId,
      ctx.loaded ?? true,
    );
  };
  const attachedCount = () =>
    files().images.length + files().attachments.length + files().uploads.length;
  const hasContent = createMemo(
    () => hasMeaningfulNewThreadDraft(draft(), attachedCount()) || forkDraft() !== null,
  );
  const resolvePin = () => {
    if (!draftShown()) return null;
    const key = sidebar.state().defaultProjectId;
    if (!key) return null;
    const pin = parseHostKey(key);
    const { hostId, rawId } = pin;
    if (!hostId) return pin;
    if (!daemon.hostPool.onlinePeers().some((h) => h.serverId === hostId)) return null;
    const catalog = catalogForHost(hostId);
    if (!catalog.loaded) return undefined;
    return catalog.projectById.has(rawId) ? pin : null;
  };
  const settledSession = createMemo<number>((previous) => {
    const id = sessionId();
    if (previous === id) return id;
    if (!draftShown()) return 0;
    if (editedSession() === id || attachedCount()) return id;
    return daemon.hostPool.loaded() &&
      (sidebar.initialSettled?.() ?? true) &&
      resolvePin() !== undefined
      ? id
      : 0;
  }, 0);
  const defaultProject = createOpenSnapshot(
    () => resolvePin() ?? null,
    () => settledSession() === sessionId(),
    sessionId,
  );
  const activeHostId = createMemo(() => {
    const cur = draft();
    if (cur.destination) return remoteHostId(locationHostId(cur.destination));
    if (cur.hasExplicitHost || cur.hostId) return remoteHostId(cur.hostId ?? null);
    return defaultProject()?.hostId ?? null;
  });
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

  const catalog = createMemo(() => catalogForHost(activeHostId()));

  const draftSidebar = createMemo(() => {
    const hostId = activeHostId();
    if (!hostId) return sidebar;
    return daemon.getClientForHost(hostId) ? sidebar.peer?.(hostId) : null;
  });
  const locationDefaults = createOpenSnapshot(
    () => draftSidebar()?.state(),
    () => {
      const store = draftSidebar();
      return draftShown() && !!store && (store.initialSettled?.() ?? true);
    },
    () => [sessionId(), activeHostId() ?? ""].join("\0"),
  );
  const draftLocation = createMemo<NewThreadLocation | null>(() => {
    const destination = draft().destination;
    if (destination) return destination;
    const pin = defaultProject();
    return resolveDefaultLocation(catalog(), {
      ...(pin && pin.hostId === activeHostId() && { defaultProjectId: pin.rawId }),
      projectLocationDefaults: locationDefaults()?.projectLocationDefaults ?? {},
    });
  });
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
  const movedFolderId = createMemo(() => {
    const d = draft();
    if (!d.hasExplicitFolder) return null;
    return sidebar.state().folders.find((f) => f.id === d.folderId)?.id ?? null;
  });
  const locationCwd = (location: NewThreadLocation | null) =>
    (location && resolvePendingLocation(location, catalog()).rootPath) || ".";

  const autoChoice = createMemo<{
    scopeKey: string;
    settled: boolean;
    choice: Partial<NewThreadDraft>;
  } | null>((prev) => {
    const cur = draft();
    if (
      cur.harnessOrigin === "manual" ||
      cur.pendingAgentId ||
      cur.createdWorkspaceId ||
      forkSourceTitle() ||
      (activeHostId() && !draftShown())
    ) {
      return null;
    }
    const state = draftSidebar()?.state();
    if (!state) return null;
    const loc = draftLocation();
    const entries = harnessCatalog();
    const projectSeed = resolveProjectDraftHarness(
      loc,
      catalog(),
      state,
      hostScope.profiles(),
      entries,
    );
    const projectId = getLocationProjectId(loc, catalog()) ?? "";
    const hasProjectDef = hasConfiguredProjectDefault(loc, catalog(), state);
    const scopeKey = [sessionId(), activeHostId() ?? "", projectId, Number(hasProjectDef)].join(
      "\0",
    );
    if (projectSeed) {
      if (
        prev &&
        prev.settled &&
        prev.scopeKey === scopeKey &&
        prev.choice.harnessOrigin === "project" &&
        prev.choice.provider === projectSeed.provider &&
        (prev.choice.profileId ?? null) === (projectSeed.profileId ?? null)
      ) {
        if (prev.choice.modelId === null && projectSeed.modelId !== null) {
          const { modelId, thinkingOptionId, modeId } = projectSeed;
          return {
            ...prev,
            choice: { ...prev.choice, modelId, thinkingOptionId, modeId },
          };
        }
        return prev;
      }
      const settled =
        newThreadOpen() &&
        harnessesSettled() &&
        entries.length > 0 &&
        Boolean(projectSeed.provider);
      return { scopeKey, settled, choice: projectSeed };
    }
    if (
      (cur.provider || cur.harnessOrigin === "global") &&
      cur.harnessOrigin !== "project" &&
      !(
        hasProjectDef &&
        harnessesSettled() &&
        entries.length > 0 &&
        cur.provider !== null &&
        !entries.some((e) => e.provider === cur.provider)
      )
    ) {
      return null;
    }
    const prevUnavailable =
      Boolean(prev?.choice.provider) && !entries.some((e) => e.provider === prev?.choice.provider);
    if (
      prev &&
      prev.settled &&
      prev.scopeKey === scopeKey &&
      prev.choice.harnessOrigin === "global" &&
      prev.choice.provider &&
      !(hasProjectDef && prevUnavailable)
    ) {
      return prev;
    }
    const choice = resolveGlobalDraftHarness(entries, state);
    const settled =
      newThreadOpen() && harnessesSettled() && entries.length > 0 && Boolean(choice.provider);
    return { scopeKey, settled, choice };
  }, null);

  const shownDraft = createMemo<NewThreadDraft>(() => {
    const auto = autoChoice();
    return auto ? { ...draft(), ...auto.choice } : draft();
  });

  const targetIssue = createMemo(() => {
    const cur = draft();
    const auto = autoChoice();
    const issueProvider = cur.provider
      ? auto
        ? (auto.choice.provider ?? null)
        : cur.provider
      : auto?.settled
        ? (auto.choice.provider ?? null)
        : null;
    return draftTargetIssue({
      location: cur.destination,
      locationValid: locationValid(),
      locationsSettled: options.locationsSettled?.() ?? true,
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

  const forkContext = createMemo<ForkDraftContext | null>(() => {
    const fork = forkDraft();
    if (!fork) return null;
    const { sourceTitle, ref, scopeHint, refresh } = fork;
    const att = forkAttachment();
    return {
      sourceTitle,
      turnNumber: positiveTurn(att?.forkSource?.turnNumber) ?? scopeHint.turnNumber,
      totalTurns: positiveTurn(att?.forkSource?.totalTurns) ?? scopeHint.totalTurns,
      text: att?.text ?? null,
      refreshing: refresh.status === ForkStatus.Refreshing,
      error: refresh.status === ForkStatus.Error ? refresh.message : null,
      portable: activeHostId() !== ref.hostId,
    };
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
    const refresh = forkDraft()?.refresh;
    if (refresh?.status === ForkStatus.Refreshing) return i18n().t("composer.fork.updatingContext");
    if (refresh?.status === ForkStatus.Error && forkAttachment() === null) return refresh.message;
    if (needsProject()) return NO_PROJECT_REASON;
    return needsLocation() ? UNSET_PROJECT_REASON : null;
  };

  const patchDraft = (patch: Partial<NewThreadDraft>) => {
    const next = { ...draft(), ...patch };
    setDraft(next);
    saveNewThreadDraft(next);
  };
  const editDraft = (patch: Partial<NewThreadDraft> = {}) => {
    setEditedSession(sessionId());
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
    if (createdLocationId && catalog().locationById.has(createdLocationId))
      patchDraft({ createdWorkspaceId: null });
  });

  createEffect(() => {
    const locations = daemon.locations();
    const pending = pendingThreads.pendingCreations();
    if (pendingThreads.pendingList().length === 0) return;
    const stored = loadNewThreadDraft();
    const { pendingAgentId: pendingThreadId, createdWorkspaceId: createdLocationId } = stored;
    if (!pendingThreadId || !createdLocationId) return;
    if (pending[pendingThreadId]?.input.locationId !== createdLocationId) return;
    if (locations.some((w) => w.id === createdLocationId)) {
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
      setDraftContent({ text: "", mentions: [] });
      setPendingWireHydration(false);
      setFiles(NO_FILES);
      clearForkState();
      setError(null);
      setFocusKey(0);
      setPassiveFallback(false);
    });
  };

  createEffect(() => {
    if (!pendingWireHydration() || !draftShown()) return;
    const threads = daemon.threads();
    const wire = untrack(() => draft().text);
    const hydrated = hydrateDraftFromWireText(wire, threads);
    if (hydrated.text !== untrack(draftContent).text) {
      setDraftContent({ text: hydrated.text, mentions: hydrated.bindings });
    }
    if (!hasPotentialWireMention(hydrated.text)) {
      setPendingWireHydration(false);
    }
  });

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

  const focusComposer = () => setFocusKey((k) => (k > 0 ? k + 1 : 1));
  const blurComposer = () => setFocusKey((k) => (k < 0 ? k - 1 : -1));

  const openDraft = (text = "", folderId?: string | null, opts?: { focus?: boolean }) => {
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
      attachments: prev.attachments.filter(
        (att) => att.type !== "uploaded_file" && !isForkTranscript(att),
      ),
    }));
  };

  const installForkAttachment = (
    sourceTitle: string,
    ref: ForkSourceRef,
    attachment: ForkContextAttachment,
  ) => {
    const forked = prepareForkAttachment(attachment, sourceTitle);
    batch(() => {
      setForkDraft({
        sourceTitle,
        ref,
        scopeHint: {
          turnNumber: positiveTurn(forked.forkSource?.turnNumber),
          totalTurns: positiveTurn(forked.forkSource?.totalTurns),
        },
        refresh: { status: ForkStatus.Idle },
      });
      setFiles((prev) => ({
        ...prev,
        attachments: replaceForkAttachment(prev.attachments, forked),
      }));
    });
  };

  const refreshForkForHost = (nextHost: string | null) => {
    const fork = forkDraft();
    if (!fork) return;
    const seq = ++forkRefreshSeq;
    const fail = (message: string) => {
      batch(() => {
        setForkDraft({ ...fork, refresh: { status: ForkStatus.Error, message } });
        setError(message);
      });
    };
    const buildFork = daemon.buildForkContext;
    if (!buildFork) {
      fail(i18n().t("composer.fork.refreshError"));
      return;
    }
    setForkDraft({ ...fork, refresh: { status: ForkStatus.Refreshing } });
    const { ref, sourceTitle } = fork;
    const portable = nextHost !== ref.hostId;
    const requestOptions: ForkContextOptions = { ...ref.boundary, portable };
    void buildFork(ref.threadId, requestOptions).then(
      (attachment) => {
        if (seq !== forkRefreshSeq) return;
        installForkAttachment(sourceTitle, ref, attachment);
      },
      (err) => {
        if (seq !== forkRefreshSeq) return;
        fail(errorText(err, { fallback: i18n().t("composer.fork.refreshError") }));
      },
    );
  };

  const retryForkContext = () => {
    const fork = forkDraft();
    if (!fork || fork.refresh.status === ForkStatus.Refreshing) return;
    setError(null);
    refreshForkForHost(activeHostId());
  };

  const clearForkContext = () => {
    batch(() => {
      clearForkState();
      const prevFiles = files();
      const nextAttachments = prevFiles.attachments.filter((att) => !isForkTranscript(att));
      if (nextAttachments.length !== prevFiles.attachments.length) {
        setFiles({ ...prevFiles, attachments: nextAttachments });
      }
      setError(null);
      if (draft().pendingAgentId) editDraft();
      focusComposer();
    });
  };

  const startForkDraft = (
    source: RenAgent,
    attachment: ForkContextAttachment,
    boundary?: ForkBoundary,
  ) => {
    const sourceHostId = remoteHostId(hostIdFromKey(source.id));
    const sourceCatalog = catalogForHost(sourceHostId);
    const ref = {
      threadId: source.id,
      hostId: sourceHostId,
      ...(boundary ? { boundary } : {}),
    };
    batch(() => {
      forkRefreshSeq++;
      if (sourceHostId !== activeHostId()) dropHostFiles();
      installForkAttachment(threadDisplayName(source), ref, attachment);
      setError(null);
      editDraft(resolveForkDraftPatch(source, sourceHostId, daemon.locations(), sourceCatalog));
      setPassiveFallback(false);
      setDraftOpen(true);
      focusComposer();
    });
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

  const submit = async (): Promise<void> => {
    if (daemon.connState() !== "connected" || !draftHostOnline()) return;

    const currentShown = shownDraft();
    const submitted = {
      ...currentShown,
      providerOptions: verifiedOptions(currentShown),
      carriesOptions: false,
    };
    const currentFiles = files();
    const { images: attached, attachments } = currentFiles;
    const text = submitted.text.trim();
    if (hasPendingUploads(currentFiles) || forkPending()) return;
    if (!text && attached.length === 0 && attachments.length === 0) return;

    const entry = harnessEntry();
    const model = activeModel();
    const issue = targetIssue();
    if (issue) {
      setError(issue.message);
      return;
    }
    if (!entry || !model) {
      const translator = i18n();
      setError(
        submitted.provider
          ? translator.t("threads.draft.harnessModelsLoading", {
              harness: formatHarnessLabel(submitted.provider),
            })
          : translator.t("threads.draft.modelsLoading"),
      );
      return;
    }

    const chosen = draftLocation();
    const chosenOptions = worktreeOptions();
    if (!chosen || !locationValid()) {
      setError(i18n().t("threads.draft.selectedLocationUnavailable"));
      return;
    }

    const harnessId = entry.provider;
    const pref = {
      modelId: model.id,
      thinkingOptionId: reasoningId(),
      modeId: permissionId(),
    };
    const targetHostId = remoteHostId(locationHostId(chosen) ?? activeHostId());
    const reuseIds = canReusePendingSubmissionIds(submitted, attached.length, {
      hostId: targetHostId,
      destination: chosen,
      provider: harnessId,
    });
    const rawId =
      (reuseIds && submitted.pendingAgentId && rawIdFromKey(submitted.pendingAgentId)) ||
      crypto.randomUUID();
    const threadId = toHostKey(targetHostId, rawId, primaryHostId());
    const clientMessageId = (reuseIds && submitted.pendingClientMessageId) || crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const currentCatalog = catalog();
    const input: PendingThreadInput = {
      ...resolvePendingLocation(chosen, currentCatalog),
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
      details: resolveDraftDetails(chosen, currentCatalog, chosenOptions),
    };
    const optimisticImages = imagePreviewRefs(attached);
    const optimisticFiles = parseUserFiles(attachments);
    const optimisticForkOrigin = parseForkOrigin(attachments);
    const optimisticMessage = {
      id: clientMessageId,
      item: {
        key: `user:${clientMessageId}`,
        type: "user_message" as const,
        messageId: clientMessageId,
        clientMessageId,
        timestamp: createdAt,
        text,
        ...(optimisticImages ? { images: optimisticImages } : {}),
        ...(optimisticFiles ? { files: optimisticFiles } : {}),
        ...(optimisticForkOrigin ? { forkOrigin: optimisticForkOrigin } : {}),
      },
      startWorking: true,
    };

    const { projectId } = input;
    let target = chosen;

    const onLocationCreated = (locationId: string) => {
      target = {
        kind: "workspace",
        workspaceId: locationId,
        projectId,
        ...(chosen.label !== undefined ? { label: chosen.label } : {}),
      };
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
        const finalFolderId = pendingThreads.pendingCreations()[threadId]?.folderId ?? null;
        const isPinned = sidebar.state().pinnedIds.includes(threadId);
        if (isRemoteTarget) {
          if (finalFolderId) sidebar.moveThreadToFolder(threadId, finalFolderId);
          if (targetHostId) sidebar.peer?.(targetHostId)?.recordHarnessPref(harnessId, pref);
        } else {
          sidebar.recordNewThreadChoice({
            location: target,
            threadId,
            folderId: finalFolderId,
            harness: harnessId,
            pref,
          });
        }
        if (finalFolderId && !isPinned) sidebar.expandFolder(finalFolderId);
        pendingThreads.clearPending(threadId);
      });
    };

    const startingPhase = () => (target.kind === "worktree" ? "worktree" : "starting");
    const retry = () => {
      pendingThreads.patchPending(threadId, { phase: startingPhase(), error: null });
      void attempt();
    };

    const attempt = async () => {
      const attemptFolderId = pendingThreads.pendingCreations()[threadId]?.folderId ?? null;
      if (sidebar.state().pinnedIds.includes(threadId)) sidebar.expandSection("pinned");
      else if (attemptFolderId) sidebar.expandFolder(attemptFolderId);
      else sidebar.expandSection("inbox");

      try {
        const createAttachments = outgoingAttachments(attached, attachments);
        await daemon.createThread({
          ...resolveCreateLocation(target, chosenOptions),
          ...(targetHostId ? { hostId: targetHostId } : {}),
          rawThreadId: rawId,
          harnessModel: `${harnessId}/${model.id}`,
          thinkingOptionId: pref.thinkingOptionId,
          permissionId: pref.modeId,
          systemPrompt: submitted.systemPrompt,
          options: submitted.providerOptions,
          ...(text ? { prompt: text } : {}),
          clientMessageId,
          attachments: createAttachments,
          onLocationCreated,
        });
      } catch (err) {
        if (!daemon.threads().some((a: Pick<RenAgent, "id">) => a.id === threadId)) {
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
      hostId: submitted.hostId ?? targetHostId,
      provider: submitted.provider ?? harnessId,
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

  const draftProject = createMemo(() => {
    if (!locationValid()) return null;
    const id = getLocationProjectId(draftLocation(), catalog());
    return id ? catalog().projectById.get(id) : null;
  });
  const setDraftProjectDefault = (value: ProjectDefault | null) => {
    const project = draftProject();
    const store = draftSidebar();
    if (!project || !store) return;
    batch(() => {
      editChoice({ harnessOrigin: "manual" });
      store.setProjectDefault(project.projectId, value);
    });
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
      return (
        draftHostOnline() &&
        locationValid() &&
        Boolean(harnessEntry() && activeModel()) &&
        hasContent() &&
        !hasPendingUploads(files()) &&
        !forkPending()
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
    onTextChange: (text: string, mentions: DraftMentionBinding[] = []) => {
      batch(() => {
        setPendingWireHydration(false);
        setDraftContent({ text, mentions });
        editDraft({
          text: serializeMentionsForWire(text, mentions),
          hostId: activeHostId(),
          hasExplicitHost: true,
        });
      });
    },
    onUpdateFiles: (updater: (draft: FileDraft) => FileDraft, forSessionId: number) => {
      if (forSessionId !== sessionId()) return;
      const prevFiles = files();
      const next = updater({ ...prevFiles, error: error() });
      const attachmentsChanged =
        next.attachments !== prevFiles.attachments || next.images !== prevFiles.images;
      batch(() => {
        setFiles({
          images: next.images,
          attachments: next.attachments,
          uploads: next.uploads,
        });
        setError(next.error);
        if (attachmentsChanged && draft().pendingAgentId) editDraft();
      });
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
    nextHost: string | null,
    location: NewThreadLocation | null,
    nextWorktreeOptions: NewWorktreeOptions | null,
  ) => {
    batch(() => {
      setPassiveFallback(false);
      setError(null);
      dropHostFiles();
      editDraft(resolveHostSwitchPatch(nextHost, location, nextWorktreeOptions));
      refreshForkForHost(nextHost);
    });
  };

  const selectHost = (nextHostId: string | null) => {
    const nextHost = remoteHostId(nextHostId);
    if (nextHost !== activeHostId()) switchHost(nextHost, null, null);
    else editDraft({ hostId: nextHost, hasExplicitHost: true });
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
    forkSourceRef,
    forkContext,
    clearForkContext,
    retryForkContext,
    closeDraft,
    folderId: movedFolderId,
    folderName,
    clearDraftFolder,
    focusComposer,
    selectHost,
    selectLocation: (
      location: NewThreadLocation,
      nextWorktreeOptions: NewWorktreeOptions | null = null,
    ) => {
      const nextHost = remoteHostId(locationHostId(location));
      if (nextHost !== activeHostId()) {
        switchHost(nextHost, location, nextWorktreeOptions);
        return;
      }
      const baseCarries =
        draft().carriesOptions ||
        (Boolean(draft().providerOptions) &&
          locationCwd(location) !== locationCwd(draftLocation()));
      const curOrigin = shownDraft().harnessOrigin;
      const state = draftSidebar()?.state();
      const choosesAgain =
        curOrigin !== "manual" &&
        (curOrigin === "project" ||
          (state && hasConfiguredProjectDefault(location, catalog(), state)));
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
