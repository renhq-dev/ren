import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { ReadyFiles } from "../composer/fileAttachments";
import { imagePreviewRefs, outgoingAttachments } from "../composer/images";
import { optimisticUserItem, type OptimisticStore } from "../composer/optimistic";
import type { QueueAttachment } from "../composer/queue";
import type { DaemonStore } from "../daemon/daemon";
import {
  asRawId,
  rawIdFromKey,
  toHostKey,
  type HostId,
  type HostIdInput,
  type HostKey,
  type RawIdInput,
} from "../daemon/hostRef";
import { verifiedOptions } from "../harnesses/options";
import { errorText } from "../errorText";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { i18n } from "../i18n/runtime";
import { resolvePendingLocation, type NewThreadCatalog } from "../locations/locationCatalog";
import { resolveDraftSidebarInfo } from "../locations/newThreadSidebar";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { SidebarStore } from "../sidebar/sidebarStore";
import { parseForkOrigin, parseUserFiles } from "../timeline/timeline";
import { canReusePendingSubmissionIds, clearIfPending, patchIfPending, save } from "./draftStorage";
import type { NewThreadDraft } from "./newThreadResolution";
import {
  type createPendingThreadsOverlay,
  resolvePendingCapabilities,
  workspaceMatchesHost,
  type PendingThreadInput,
} from "./pendingThreads";

export interface CreateThreadOptions {
  rawThreadId: RawIdInput;
  hostId?: HostIdInput;
  location: NewThreadLocation;
  worktreeOptions?: NewWorktreeOptions | null;
  harnessModel: string;
  permissionId?: string | null;
  thinkingOptionId?: string | null;
  systemPrompt?: string | null;
  options?: Record<string, unknown> | null;
  prompt?: string;
  clientMessageId: string;
  attachments?: QueueAttachment[];
  onLocationCreated: (locationId: HostKey) => void;
}

interface ThreadLaunch {
  hostId: HostId | null;
  text: string;
  draft: NewThreadDraft;
  harnessId: string;
  pref: { modelId: string; thinkingOptionId: string | null; modeId: string | null };
  files: ReadyFiles;
  chosen: NewThreadLocation;
  chosenOptions: NewWorktreeOptions | null;
  currentCatalog: NewThreadCatalog;
  harnesses: readonly HarnessCatalogEntry[];
  startFolderId: string | null;
}

interface LaunchServices {
  daemon: Pick<DaemonStore, "threads" | "setSelectedId"> & {
    createThread: (options: CreateThreadOptions) => Promise<void>;
  };
  sidebar: Pick<
    SidebarStore,
    "state" | "moveThreadToFolder" | "recordNewThreadChoice" | "expandFolder" | "expandSection"
  > &
    Partial<Pick<SidebarStore, "peer">>;
  optimistic: OptimisticStore;
  pendingThreads: ReturnType<typeof createPendingThreadsOverlay>;
  onLaunch: (() => void) | undefined;
  closeDraft: () => void;
}

export async function launchThread(launch: ThreadLaunch, services: LaunchServices): Promise<void> {
  const {
    hostId,
    text,
    draft,
    harnessId,
    pref,
    files: { images: attached, attachments },
    chosen,
    chosenOptions,
    currentCatalog,
    harnesses,
    startFolderId,
  } = launch;
  const { daemon, sidebar, optimistic, pendingThreads, onLaunch, closeDraft } = services;
  const reuse = canReusePendingSubmissionIds(draft, attached.length, {
    hostId,
    location: chosen,
    provider: harnessId,
  });
  const rawId =
    reuse && draft.pendingAgentId
      ? rawIdFromKey(draft.pendingAgentId)
      : asRawId(crypto.randomUUID());
  const threadId = toHostKey(hostId, rawId);
  const clientMessageId = (reuse && draft.pendingClientMessageId) || crypto.randomUUID();
  const providerOptions = verifiedOptions(draft);
  const createdAt = new Date().toISOString();

  const input: PendingThreadInput = {
    ...resolvePendingLocation(chosen, currentCatalog),
    modelId: pref.modelId,
    thinkingOptionId: pref.thinkingOptionId,
    permissionId: pref.modeId,
    providerOptions,
    threadId,
    harnessId,
    prompt: text,
    createdAt,
    capabilities: resolvePendingCapabilities(harnessId, hostId, daemon.threads(), harnesses),
    sidebarInfo: resolveDraftSidebarInfo(chosen, currentCatalog, chosenOptions),
  };
  const optimisticMessage = {
    id: clientMessageId,
    item: optimisticUserItem({
      id: clientMessageId,
      timestamp: createdAt,
      text,
      images: imagePreviewRefs(attached),
      files: parseUserFiles(attachments),
      forkOrigin: parseForkOrigin(attachments),
    }),
    startWorking: true,
  };

  const { projectId } = input;
  let target = chosen;

  const onLocationCreated = (locationId: HostKey) => {
    if (!workspaceMatchesHost(locationId, hostId)) {
      throw new Error(i18n().t("threads.draft.selectedLocationUnavailable"));
    }
    target = {
      kind: "workspace",
      workspaceId: locationId,
      projectId,
      ...(chosen.label !== undefined ? { label: chosen.label } : {}),
    };
    patchIfPending(threadId, { location: target, createdWorkspaceId: locationId });
    pendingThreads.patchPending(threadId, {
      phase: "starting",
      error: null,
      input: { ...input, locationId },
    });
  };

  const finalize = () => {
    clearIfPending(threadId);
    optimistic.ackSend(threadId, clientMessageId);
    const finalFolderId = pendingThreads.pendingCreations()[threadId]?.folderId ?? null;
    const isPinned = sidebar.state().pinnedIds.includes(threadId);
    if (hostId) {
      if (finalFolderId) sidebar.moveThreadToFolder(threadId, finalFolderId);
      sidebar.peer?.(hostId)?.recordHarnessPref(harnessId, pref);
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
  };

  const startingPhase = () => (target.kind === "worktree" ? "worktree" : "starting");
  const retry = () => {
    pendingThreads.patchPending(threadId, { phase: startingPhase(), error: null });
    void attempt();
  };

  const attempt = async (
    attemptFolderId = pendingThreads.pendingCreations()[threadId]?.folderId ?? null,
  ) => {
    if (sidebar.state().pinnedIds.includes(threadId)) sidebar.expandSection("pinned");
    else if (attemptFolderId) sidebar.expandFolder(attemptFolderId);
    else sidebar.expandSection("inbox");

    try {
      if (target.kind === "workspace" && !workspaceMatchesHost(target.workspaceId, hostId)) {
        throw new Error(i18n().t("threads.draft.selectedLocationUnavailable"));
      }
      await daemon.createThread({
        location: target,
        worktreeOptions: chosenOptions,
        ...(hostId ? { hostId } : {}),
        rawThreadId: rawId,
        harnessModel: `${harnessId}/${pref.modelId}`,
        thinkingOptionId: pref.thinkingOptionId,
        permissionId: pref.modeId,
        systemPrompt: draft.systemPrompt,
        options: providerOptions,
        ...(text ? { prompt: text } : {}),
        clientMessageId,
        attachments: outgoingAttachments(attached, attachments),
        onLocationCreated,
      });
    } catch (err) {
      if (!daemon.threads().some((a) => a.id === threadId)) {
        optimistic.clearStarting(threadId);
        pendingThreads.patchPending(threadId, {
          phase: "failed",
          error: errorText(err),
          onRetry: retry,
        });
        return;
      }
    }
    finalize();
  };

  save({
    ...draft,
    providerOptions,
    carriesOptions: false,
    hostId: draft.hostId ?? hostId,
    provider: draft.provider ?? harnessId,
    location: chosen,
    pendingAgentId: threadId,
    pendingClientMessageId: clientMessageId,
    pendingHadImages: attached.length > 0,
    pendingHadAttachments: attachments.length > 0,
  });
  onLaunch?.();
  optimistic.startSend({ ...optimisticMessage, threadId });
  closeDraft();
  daemon.setSelectedId(threadId);
  pendingThreads.register({
    threadId,
    clientMessageId,
    folderId: startFolderId,
    phase: startingPhase(),
    error: null,
    input,
  });
  await attempt(startFolderId);
}
