import { batch } from "solid-js";
import type { RenAgent } from "@ren/client";
import { errorText } from "../errorText";
import { hasPendingUploads, type FileDraft } from "../composer/fileAttachments";
import { imagePreviewRefs, outgoingAttachments } from "../composer/images";
import type { OptimisticStore } from "../composer/optimistic";
import type { QueueAttachment } from "../composer/queue";
import type { createDaemonStore } from "../daemon/daemon";
import {
  isRemoteHostKey,
  rawIdFromKey,
  toHostKey,
  type HostIdInput,
  type HostKeyInput,
  type RawIdInput,
} from "../daemon/hostRef";
import {
  formatHarnessLabel,
  type HarnessCatalogEntry,
  type ModelOption,
} from "../harnesses/models";
import { verifiedOptions } from "../harnesses/options";
import { i18n } from "../i18n/runtime";
import {
  resolveCreateLocation,
  resolvePendingLocation,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import { resolveDraftDetails } from "../locations/newThreadSidebar";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import type { SidebarStore } from "../sidebar/sidebarStore";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { parseUserFiles } from "../timeline/timeline";
import {
  resolvePendingCapabilities,
  type createPendingThreadsOverlay,
  type PendingThreadInput,
} from "./pendingThreads";
import { locationHostId, type DraftTargetIssue, type NewThreadDraft } from "./newThreadResolution";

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

export interface NewThreadSubmitDeps {
  daemon: Pick<ReturnType<typeof createDaemonStore>, "threads" | "connState" | "setSelectedId"> & {
    createThread: (options: CreateThreadOptions) => Promise<void>;
  };
  sidebar: Pick<SidebarStore, "state" | "recordNewThreadChoice" | "expandFolder" | "expandSection">;
  optimistic: OptimisticStore;
  pendingThreads: ReturnType<typeof createPendingThreadsOverlay>;
  primaryHostId: () => string | null;
  remoteHostId: (hostId: string | null) => string | null;
  activeHostId: () => string | null;
  draftHostOnline: () => boolean;
  shownDraft: () => NewThreadDraft;
  files: () => Omit<FileDraft, "error">;
  harnessEntry: () => HarnessCatalogEntry | null;
  activeModel: () => ModelOption | null;
  targetIssue: () => DraftTargetIssue | null;
  draftLocation: () => NewThreadLocation | null;
  worktreeOptions: () => NewWorktreeOptions | null;
  locationValid: () => boolean;
  reasoningId: () => string | null;
  permissionId: () => string | null;
  catalog: () => NewThreadCatalog;
  harnessCatalogFor: (hostId: string | null) => readonly HarnessCatalogEntry[];
  movedFolderId: () => string | null;
  canReusePendingIds: (
    draft: Pick<NewThreadDraft, "pendingAgentId" | "pendingHadImages" | "pendingHadAttachments">,
    imageCount?: number,
  ) => boolean;
  saveDraft: (draft: NewThreadDraft) => void;
  clearDraftIfFor: (threadId: string) => void;
  patchStoredDraftFor: (threadId: string, patch: Partial<NewThreadDraft>) => void;
  setError: (error: string | null) => void;
  resetDraft: () => void;
  setDraftOpen: (open: boolean) => void;
  onLaunch?: (() => void) | undefined;
}

export async function submitNewThreadDraft(deps: NewThreadSubmitDeps): Promise<void> {
  const { daemon, sidebar, optimistic, pendingThreads } = deps;
  if (daemon.connState() !== "connected" || !deps.draftHostOnline()) return;

  const currentShown = deps.shownDraft();
  const submitted = {
    ...currentShown,
    providerOptions: verifiedOptions(currentShown),
    carriesOptions: false,
  };
  const currentFiles = deps.files();
  const { images: attached, attachments } = currentFiles;
  const text = submitted.text.trim();
  if (hasPendingUploads(currentFiles)) return;
  if (!text && attached.length === 0 && attachments.length === 0) return;

  const entry = deps.harnessEntry();
  const model = deps.activeModel();
  const issue = deps.targetIssue();
  if (issue) {
    deps.setError(issue.message);
    return;
  }
  if (!entry || !model) {
    const translator = i18n();
    deps.setError(
      submitted.provider
        ? translator.t("threads.draft.harnessModelsLoading", {
            harness: formatHarnessLabel(submitted.provider),
          })
        : translator.t("threads.draft.modelsLoading"),
    );
    return;
  }

  const chosen = deps.draftLocation();
  const chosenOptions = deps.worktreeOptions();
  if (!chosen || !deps.locationValid()) {
    deps.setError(i18n().t("threads.draft.selectedLocationUnavailable"));
    return;
  }

  const harnessId = entry.provider;
  const pref = {
    modelId: model.id,
    thinkingOptionId: deps.reasoningId(),
    modeId: deps.permissionId(),
  };
  const targetHostId = deps.remoteHostId(locationHostId(chosen) ?? deps.activeHostId());
  const reuseIds = deps.canReusePendingIds(submitted, attached.length);
  const rawId =
    (reuseIds && submitted.pendingAgentId && rawIdFromKey(submitted.pendingAgentId)) ||
    crypto.randomUUID();
  const threadId = toHostKey(targetHostId, rawId, deps.primaryHostId());
  const clientMessageId = (reuseIds && submitted.pendingClientMessageId) || crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const currentCatalog = deps.catalog();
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
      deps.harnessCatalogFor(targetHostId),
    ),
    details: resolveDraftDetails(chosen, currentCatalog, chosenOptions),
  };
  const optimisticImages = imagePreviewRefs(attached);
  const optimisticFiles = parseUserFiles(attachments);
  const optimisticMessage = {
    id: clientMessageId,
    item: {
      key: `user:${clientMessageId}`,
      type: "user_message",
      messageId: clientMessageId,
      clientMessageId,
      timestamp: createdAt,
      text,
      ...(optimisticImages ? { images: optimisticImages } : {}),
      ...(optimisticFiles ? { files: optimisticFiles } : {}),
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
    deps.patchStoredDraftFor(threadId, { destination: target, createdWorkspaceId: locationId });
    pendingThreads.patchPending(threadId, { phase: "starting", input: { ...input, locationId } });
  };

  const finalize = () => {
    deps.clearDraftIfFor(threadId);
    batch(() => {
      optimistic.ackSend(threadId, clientMessageId);

      const isRemoteTarget =
        Boolean(targetHostId) ||
        (target.kind === "workspace" && isRemoteHostKey(target.workspaceId)) ||
        (target.kind !== "workspace" && Boolean(target.serverId));
      const finalFolderId = pendingThreads.pendingCreations()[threadId]?.folderId ?? null;
      const isPinned = sidebar.state().pinnedIds.includes(threadId);
      sidebar.recordNewThreadChoice({
        location: isRemoteTarget ? null : target,
        threadId,
        folderId: finalFolderId,
        harness: harnessId,
        pref,
      });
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

  deps.saveDraft({
    ...submitted,
    destination: chosen,
    pendingAgentId: threadId,
    pendingClientMessageId: clientMessageId,
    pendingHadImages: attached.length > 0,
    pendingHadAttachments: attachments.length > 0,
  });
  const startFolderId = deps.movedFolderId();
  deps.onLaunch?.();
  batch(() => {
    optimistic.startSend({ ...optimisticMessage, threadId });
    deps.resetDraft();
    deps.setDraftOpen(false);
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
