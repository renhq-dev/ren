import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { deriveProvisionalAgentTitle } from "@ren/protocol/agent-title-limits";
import {
  hostIdFromKey,
  parseHostKey,
  rawIdFromKey,
  toHostKey,
  type HostId,
  type HostKeyInput,
} from "../daemon/hostRef";
import { resolveParentHarness } from "../harnesses/models";
import { i18n } from "../i18n/runtime";
import type { OptimisticStore } from "../composer/optimistic";
import type { SidebarState } from "../sidebar/sidebar";
import type { PendingLocationInfo } from "../locations/locationCatalog";
import type { DraftDetails } from "../locations/newThreadSidebar";

export interface PendingThreadInput extends PendingLocationInfo {
  threadId: string;
  harnessId: string;
  modelId: string;
  thinkingOptionId: string | null;
  permissionId: string | null;
  providerOptions?: Record<string, unknown> | null;
  prompt: string;
  createdAt: string;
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

type CreationPhase =
  | { phase: "worktree" | "starting"; error: null; onRetry?: never }
  | { phase: "failed"; error: string; onRetry: () => void };

type PendingThreadCreation = CreationPhase & {
  threadId: string;
  clientMessageId: string;
  folderId: string | null;
  input: PendingThreadInput;
};

export function derivePendingThreadTitle(prompt: string): string {
  return deriveProvisionalAgentTitle(prompt) ?? i18n().t("threads.pending.newThread");
}

const PREVIEW_PREFIX = "pending-ws-";

export function isPendingWorkspace(id: HostKeyInput): boolean {
  return rawIdFromKey(id).startsWith(PREVIEW_PREFIX);
}

export function workspaceMatchesHost(workspaceId: HostKeyInput, hostId: HostId | null): boolean {
  return !isPendingWorkspace(workspaceId) && hostIdFromKey(workspaceId) === hostId;
}

export function buildPendingThreadPreview(
  input: PendingThreadInput,
  phase: CreationPhase["phase"],
): {
  thread: RenAgent;
  placeholderLocation: RenWorkspace;
} {
  const { hostId, rawId } = parseHostKey(input.threadId);
  const effectiveLocationId =
    input.locationId ?? toHostKey(hostId, PREVIEW_PREFIX + encodeURIComponent(rawId));

  const failed = phase === "failed";
  const placeholderLocation: RenWorkspace = {
    id: effectiveLocationId,
    projectId: input.projectId ?? "",
    projectDisplayName: input.projectLabel,
    projectRootPath: input.rootPath,
    projectKind: input.isGit ? "git" : "directory",
    workspaceKind: input.workspaceKind,
    name: input.projectLabel,
    branch: null,
    workspaceDirectory: input.rootPath,
    archivingAt: null,
    activityAt: null,
    statusEnteredAt: null,
    status: failed ? "failed" : "running",
  };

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
    status: failed ? "error" : "initializing",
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
  clearDraftIfFor: (threadId: string) => void;
}

export function createPendingThreadsOverlay(options: PendingThreadsOverlayOptions) {
  const [pendingCreations, setPendingCreations] = createSignal<
    Partial<Record<string, PendingThreadCreation>>
  >({});
  const [sentThreadId, setSentThreadId] = createSignal<string | null>(null);

  createEffect(options.selectedId, (id) => {
    setSentThreadId((current) => (current === id ? current : null));
  });

  const pendingList = createMemo(() =>
    Object.values(pendingCreations()).filter(
      (entry): entry is PendingThreadCreation => entry !== undefined,
    ),
  );
  const pendingPreviews = createMemo(() =>
    pendingList().map(({ input, phase }) => buildPendingThreadPreview(input, phase)),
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
    for (const { threadId, folderId } of pendingList()) {
      if ((base.agentFolders[threadId] ?? null) === folderId) continue;
      folders ??= { ...base.agentFolders };
      if (folderId) folders[threadId] = folderId;
      else delete folders[threadId];
    }
    return folders ? { ...base, agentFolders: folders } : base;
  });

  let prevSent: { id: string; folderId: string | null } | null = null;
  createEffect(
    () => {
      const id = sentThreadId();
      return { id, state: id ? effectiveSidebarState() : null };
    },
    ({ id, state }) => {
      if (!id || !state) {
        prevSent = null;
        return;
      }
      const folderId = state.folders.find((f) => f.id === state.agentFolders[id])?.id ?? null;
      const moved =
        state.pinnedIds.includes(id) || (prevSent?.id === id && prevSent.folderId !== folderId);
      if (moved) {
        prevSent = null;
        setSentThreadId(null);
        return;
      }
      prevSent = { id, folderId };
    },
  );

  const pendingFor = (id: string | null) => (id ? (pendingCreations()[id] ?? null) : null);
  const selectedPending = createMemo(() => pendingFor(options.selectedId()));

  const register = (entry: PendingThreadCreation) => {
    setPendingCreations((prev) => ({ ...prev, [entry.threadId]: entry }));
    setSentThreadId(entry.threadId);
  };

  const patchPending = (
    threadId: string,
    patch: { folderId: string | null } | (CreationPhase & { input?: PendingThreadInput }),
  ) =>
    setPendingCreations((prev) => {
      const cur = prev[threadId];
      if (!cur) return prev;
      const { clientMessageId, folderId, input } = cur;
      const next =
        "folderId" in patch
          ? { ...cur, ...patch }
          : { threadId, clientMessageId, folderId, input, ...patch };
      return { ...prev, [threadId]: next };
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
    if (sidebar.pinnedIds.includes(threadId)) options.setThreadPinned(threadId, false);
    if (sidebar.unreadIds.includes(threadId)) options.setThreadUnread(threadId, false);
    clearPending(threadId);
    if (options.selectedId() === threadId) {
      options.setSelectedId(null);
    }
  };

  const reconcileFailedThreads = (threads = options.threads(), pending = pendingList()) => {
    for (const p of pending) {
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
    pendingFor,
    sentThreadId,
    register,
    patchPending,
    clearPending,
    dismissFailed,
    reconcileFailedThreads,
  };
}
