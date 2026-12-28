import { batch } from "solid-js";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { FileDraft } from "../composer/fileAttachments";
import { imagePreviewRefs, outgoingAttachments } from "../composer/images";
import { optimisticUserItem, type OptimisticStore } from "../composer/optimistic";
import type { QueueAttachment } from "../composer/queue";
import type { DaemonStore } from "../daemon/daemon";
import type {
  HostId,
  HostIdInput,
  HostKey,
  HostKeyInput,
  RawId,
  RawIdInput,
} from "../daemon/hostRef";
import { errorText } from "../errorText";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { i18n } from "../i18n/runtime";
import {
  resolveCreateLocation,
  resolvePendingLocation,
  type CreateLocationTarget,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import { resolveDraftDetails } from "../locations/newThreadSidebar";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { SidebarStore } from "../sidebar/sidebarStore";
import { parseForkOrigin, parseUserFiles } from "../timeline/timeline";
import { clearIfPending, patchIfPending, save } from "./draftStorage";
import type { NewThreadDraft } from "./newThreadResolution";
import {
  type createPendingThreadsOverlay,
  resolvePendingCapabilities,
  workspaceMatchesHost,
  type PendingThreadInput,
} from "./pendingThreads";

export interface CreateThreadOptions extends CreateLocationTarget {
  rawThreadId: RawIdInput;
  hostId?: HostIdInput;
  locationId?: HostKeyInput;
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
  threadId: HostKey;
  rawId: RawId;
  clientMessageId: string;
  text: string;
  submitted: NewThreadDraft;
  harnessId: string;
  pref: { modelId: string; thinkingOptionId: string | null; modeId: string | null };
  files: Pick<FileDraft, "images" | "attachments">;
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
    threadId,
    rawId,
    clientMessageId,
    text,
    submitted,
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
  const createdAt = new Date().toISOString();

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
    capabilities: resolvePendingCapabilities(harnessId, hostId, daemon.threads(), harnesses),
    details: resolveDraftDetails(chosen, currentCatalog, chosenOptions),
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
    patchIfPending(threadId, { destination: target, createdWorkspaceId: locationId });
    pendingThreads.patchPending(threadId, { phase: "starting", input: { ...input, locationId } });
  };

  const finalize = () => {
    clearIfPending(threadId);
    batch(() => {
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
      if (target.kind === "workspace" && !workspaceMatchesHost(target.workspaceId, hostId)) {
        throw new Error(i18n().t("threads.draft.selectedLocationUnavailable"));
      }
      await daemon.createThread({
        ...resolveCreateLocation(target, chosenOptions),
        ...(hostId ? { hostId } : {}),
        rawThreadId: rawId,
        harnessModel: `${harnessId}/${pref.modelId}`,
        thinkingOptionId: pref.thinkingOptionId,
        permissionId: pref.modeId,
        systemPrompt: submitted.systemPrompt,
        options: submitted.providerOptions,
        ...(text ? { prompt: text } : {}),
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

  save({
    ...submitted,
    hostId: submitted.hostId ?? hostId,
    provider: submitted.provider ?? harnessId,
    destination: chosen,
    pendingAgentId: threadId,
    pendingClientMessageId: clientMessageId,
    pendingHadImages: attached.length > 0,
    pendingHadAttachments: attachments.length > 0,
  });
  onLaunch?.();
  batch(() => {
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
  });
  await attempt();
}
