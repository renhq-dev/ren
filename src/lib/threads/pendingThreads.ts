import { batch, createEffect, createMemo, createSignal, on, type Accessor } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { deriveProvisionalAgentTitle } from "@ren/protocol/agent-title-limits";
import { hostIdFromKey } from "../daemon/hostRef";
import { resolveParentHarness } from "../harnesses/models";
import {
  formatLocationLabel,
  getLocationProjectId,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import type { OptimisticStore } from "../composer/optimistic";
import type { SidebarState } from "../sidebar/sidebar";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { DraftDetails } from "./newThreadSidebar";

export interface PendingThreadInput {
  threadId: string;
  locationId: string | null;
  projectId: string | null;
  projectLabel: string;
  rootPath: string;
  isGit: boolean;
  workspaceKind: "worktree" | "directory";
  harnessId: string;
  modelId: string;
  thinkingOptionId: string | null;
  permissionId: string | null;
  providerOptions?: Record<string, unknown> | null;
  prompt: string;
  createdAt: string;
  status?: "initializing" | "error";
  capabilities?: Partial<RenAgent["capabilities"]> | null;
  details?: DraftDetails | null;
}

const DEFAULT_REWIND_HARNESSES = new Set(["claude", "codex", "opencode", "pi", "omp"]);

export function resolvePendingCapabilities(
  harnessId: string,
  hostId: string | null,
  threads: readonly Pick<RenAgent, "id" | "provider" | "capabilities">[],
  harnesses: readonly { provider: string; parentProvider?: string | null }[] = [],
): Partial<RenAgent["capabilities"]> {
  const exact = threads.find((t) => hostIdFromKey(t.id) === hostId && t.provider === harnessId);
  if (exact?.capabilities) return exact.capabilities;
  const parentByProvider = new Map<string, string>();
  for (const entry of harnesses) {
    if (entry.parentProvider) parentByProvider.set(entry.provider, entry.parentProvider);
  }
  const parentOf = (provider: string) =>
    (
      parentByProvider.get(provider) ??
      (hostId ? undefined : resolveParentHarness(provider)) ??
      provider
    )
      .trim()
      .toLowerCase();
  const parent = parentOf(harnessId);
  const sibling = threads.find(
    (t) => hostIdFromKey(t.id) === hostId && parentOf(t.provider) === parent,
  );
  if (sibling?.capabilities) return sibling.capabilities;
  return DEFAULT_REWIND_HARNESSES.has(parent) ? { supportsRewindConversation: true } : {};
}

interface PendingThreadCreation {
  threadId: string;
  clientMessageId: string;
  folderId: string | null;
  phase: "worktree" | "starting" | "failed";
  error: string | null;
  input: PendingThreadInput;
  onRetry?: () => void;
}

export function derivePendingThreadTitle(prompt: string): string {
  return deriveProvisionalAgentTitle(prompt) ?? "New thread";
}

export function resolvePendingLocation(
  location: NewThreadLocation,
  catalog: NewThreadCatalog,
): Pick<
  PendingThreadInput,
  "locationId" | "projectId" | "projectLabel" | "rootPath" | "isGit" | "workspaceKind"
> {
  const projectId = getLocationProjectId(location, catalog);
  const entry =
    location.kind === "workspace" ? catalog.locationById.get(location.workspaceId) : undefined;
  const proj = projectId ? catalog.projectById.get(projectId) : undefined;
  return {
    locationId: location.kind === "workspace" ? location.workspaceId : null,
    projectId,
    projectLabel: entry?.projectLabel || proj?.label || formatLocationLabel(location, catalog),
    rootPath:
      entry?.location.workspaceDirectory ||
      (location.kind === "directory" ? location.directoryPath : "") ||
      proj?.rootPath ||
      "",
    isGit: entry ? entry.isWorktree || entry.location.projectKind === "git" : Boolean(proj?.isGit),
    workspaceKind: location.kind === "worktree" || entry?.isWorktree ? "worktree" : "directory",
  };
}

export function buildPendingThreadPreview(input: PendingThreadInput): {
  thread: RenAgent;
  placeholderLocation: RenWorkspace;
} {
  const effectiveLocationId = input.locationId ?? `pending-ws:${input.threadId}`;

  const placeholderLocation = {
    id: effectiveLocationId,
    projectId: input.projectId ?? "",
    projectDisplayName: input.projectLabel,
    projectRootPath: input.rootPath,
    projectKind: input.isGit ? "git" : "directory",
    workspaceKind: input.workspaceKind,
    name: input.projectLabel,
    branch: null,
    workspaceDirectory: input.rootPath,
  } as RenWorkspace;

  const capabilities: RenAgent["capabilities"] = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: true,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  if (input.capabilities) {
    for (const [key, value] of Object.entries(input.capabilities)) {
      if (typeof value === "boolean") capabilities[key] = value;
    }
  }

  const thread: RenAgent = {
    id: input.threadId,
    provider: input.harnessId,
    cwd: input.rootPath,
    workspaceId: effectiveLocationId,
    model: input.modelId,
    thinkingOptionId: input.thinkingOptionId,
    currentModeId: input.permissionId,
    options: input.providerOptions ?? {},
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    lastUserMessageAt: input.createdAt,
    status: input.status ?? "initializing",
    capabilities,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    labels: {},
    title: derivePendingThreadTitle(input.prompt),
  };

  return { thread, placeholderLocation };
}

interface PendingThreadsOverlayOptions {
  threads: Accessor<readonly RenAgent[]>;
  locations: Accessor<readonly RenWorkspace[]>;
  selectedId: Accessor<string | null>;
  setSelectedId: (id: string | null) => void;
  sidebarState: Accessor<SidebarState>;
  moveThreadToFolder: (threadId: string, folderId: string | null) => void;
  setThreadPinned: (threadId: string, pinned: boolean) => void;
  setThreadUnread: (threadId: string, unread: boolean) => void;
  optimistic: OptimisticStore;
  fallbackThreadId: Accessor<string | null>;
  clearDraftIfFor: (threadId: string) => void;
}

export function createPendingThreadsOverlay(options: PendingThreadsOverlayOptions) {
  const [pendingCreations, setPendingCreations] = createSignal<
    Partial<Record<string, PendingThreadCreation>>
  >({});
  const [sentThreadId, setSentThreadId] = createSignal<string | null>(null);

  createEffect(
    on(options.selectedId, (id) => {
      if (id !== sentThreadId()) setSentThreadId(null);
    }),
  );

  const pendingList = createMemo(() =>
    Object.values(pendingCreations()).filter(
      (entry): entry is PendingThreadCreation => entry !== undefined,
    ),
  );
  const pendingPreviews = createMemo(() =>
    pendingList().map((p) =>
      buildPendingThreadPreview({
        ...p.input,
        status: p.phase === "failed" ? "error" : "initializing",
      }),
    ),
  );
  const creatingThreadIds = createMemo(
    () =>
      new Set(
        pendingList()
          .filter((p) => p.phase !== "failed")
          .map((p) => p.threadId),
      ),
  );
  const pendingThreadIds = createMemo(() => new Set(pendingList().map((p) => p.threadId)));
  const visibleThreads = createMemo<readonly RenAgent[]>(() => {
    const real = options.threads();
    const previews = pendingPreviews();
    if (previews.length === 0) return real;
    const pendingIds = pendingThreadIds();
    return [...previews.map((p) => p.thread), ...real.filter((a) => !pendingIds.has(a.id))];
  });
  const visibleLocations = createMemo(() => {
    const real = options.locations();
    const previews = pendingPreviews();
    if (previews.length === 0) return real;
    const realIds = new Set(real.map((w) => w.id));
    const extras: RenWorkspace[] = [];
    for (const p of previews) {
      if (!realIds.has(p.placeholderLocation.id)) {
        realIds.add(p.placeholderLocation.id);
        extras.push(p.placeholderLocation);
      }
    }
    return extras.length > 0 ? [...extras, ...real] : real;
  });
  const effectiveSidebarState = createMemo(() => {
    const base = options.sidebarState();
    let folders: Record<string, string> | null = null;
    for (const p of pendingList()) {
      if (p.folderId) {
        if (base.agentFolders[p.threadId] !== p.folderId) {
          if (!folders) folders = { ...base.agentFolders };
          folders[p.threadId] = p.folderId;
        }
      } else if (base.agentFolders[p.threadId]) {
        if (!folders) folders = { ...base.agentFolders };
        delete folders[p.threadId];
      }
    }
    return folders ? { ...base, agentFolders: folders } : base;
  });

  let prevSent: { id: string; folderId: string | null } | null = null;
  createEffect(() => {
    const id = sentThreadId();
    if (!id) {
      prevSent = null;
      return;
    }
    const state = effectiveSidebarState();
    const folderId = state.folders.find((f) => f.id === state.agentFolders[id])?.id ?? null;
    const moved =
      state.pinnedIds.includes(id) || (prevSent?.id === id && prevSent.folderId !== folderId);
    if (moved) {
      prevSent = null;
      setSentThreadId(null);
      return;
    }
    prevSent = { id, folderId };
  });

  const selectedPending = createMemo(() => {
    const id = options.selectedId();
    return id ? (pendingCreations()[id] ?? null) : null;
  });

  const register = (entry: PendingThreadCreation) => {
    setPendingCreations((prev) => ({ ...prev, [entry.threadId]: entry }));
    setSentThreadId(entry.threadId);
  };

  const patchPending = (threadId: string, patch: Partial<PendingThreadCreation>) =>
    setPendingCreations((prev) => {
      const cur = prev[threadId];
      return cur ? { ...prev, [threadId]: { ...cur, ...patch } } : prev;
    });

  const clearPending = (threadId: string) =>
    setPendingCreations((prev) => {
      if (!prev[threadId]) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });

  const dismissFailed = (threadId: string) => {
    const entry = pendingCreations()[threadId];
    if (entry?.phase !== "failed") return;
    options.clearDraftIfFor(threadId);
    options.optimistic.rejectSend(threadId, entry.clientMessageId);
    const sidebar = options.sidebarState();
    batch(() => {
      if (sidebar.pinnedIds.includes(threadId)) options.setThreadPinned(threadId, false);
      if (sidebar.unreadIds.includes(threadId)) options.setThreadUnread(threadId, false);
      clearPending(threadId);
      if (options.selectedId() === threadId) {
        options.setSelectedId(options.fallbackThreadId());
      }
    });
  };

  const reconcileFailedThreads = () => {
    const threads = options.threads();
    for (const p of pendingList()) {
      if (!threads.some((a) => a.id === p.threadId)) continue;
      options.clearDraftIfFor(p.threadId);
      if (p.phase === "failed") {
        options.optimistic.ackSend(p.threadId, p.clientMessageId);
        options.moveThreadToFolder(p.threadId, p.folderId);
        clearPending(p.threadId);
      }
    }
  };

  return {
    pendingCreations,
    pendingList,
    creatingThreadIds,
    pendingThreadIds,
    visibleThreads,
    visibleLocations,
    effectiveSidebarState,
    selectedPending,
    sentThreadId,
    register,
    patchPending,
    clearPending,
    dismissFailed,
    reconcileFailedThreads,
  };
}
