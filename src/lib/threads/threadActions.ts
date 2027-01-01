import { createEffect, createSignal, createMemo, type Accessor } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import { createArmConfirm } from "../interaction/confirm";
import { isRemoteHostKey, parseHostKey, toHostKey } from "../daemon/hostRef";
import { formatLocationLabel, type NewThreadCatalog } from "../locations/locationCatalog";
import type {
  DaemonConnState,
  RoutedRenDaemonClient,
  ForkBoundary,
  ForkContextAttachment,
  RewindMode,
} from "../daemon/daemon";
import type { FileAttachmentEntry } from "../composer/fileAttachments";
import { isForkTranscript, mergeQueueAttachments, type QueueAttachment } from "../composer/queue";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { TimelineCursor, TimelineItem, UserItem } from "../timeline/timeline";
import { truncateText } from "../timeFormat";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";

export function createThreadStop(
  getClient: Accessor<Pick<RoutedRenDaemonClient, "cancelAgent"> | null>,
  setError: (id: string, message: string | null) => void,
) {
  const [stoppingIds, setStoppingIds] = createSignal<ReadonlySet<string>>(new Set());
  const isStopping = (id: string) => stoppingIds().has(id);
  const setStopping = (id: string, stopping: boolean) =>
    setStoppingIds((ids) => {
      const next = new Set(ids);
      if (stopping) next.add(id);
      else next.delete(id);
      return next;
    });

  const stopThread = async (id: string) => {
    const client = getClient();
    if (!client || isStopping(id)) return;
    setStopping(id, true);
    setError(id, null);
    let stopError: string | null = null;
    try {
      await client.cancelAgent(id);
    } catch (err) {
      stopError = errorText(err, { fallback: i18n().t("composer.error.stopFailed") });
    } finally {
      if (stopError !== null) setError(id, stopError);
      setStopping(id, false);
    }
  };

  return { stopThread, isStopping };
}

export interface ThreadActionHandlers {
  rename: (threadId: string, name: string) => Promise<void>;
  togglePin: (threadId: string) => void;
  setUnread: (threadId: string, unread: boolean) => void;
  moveToFolder: (threadId: string, folderId: string | null) => void;
  createFolder: (name: string, moveThreadId?: string) => void;
  dismissFailed: (threadId: string) => void;
  isConnected: () => boolean;
  powerState: (threadId: string) => ThreadActionState | null;
  runPower: (threadId: string, action: ThreadAction) => Promise<boolean>;
  clearPowerError: (threadId: string, shown?: ThreadActionState) => void;
  registerPowerMenu: (threadId: string) => () => void;
}

export type { ForkBoundary, ForkContextAttachment, RewindMode };

export type ForkContextOptions = (ForkBoundary & { portable?: boolean }) | { portable?: boolean };

export type ThreadAction = "fork" | "reload" | "detach" | "archive";

interface ThreadActionState {
  pending: ThreadAction | null;
  error: string | null;
  failed?: ThreadAction;
}

export function emptyMessageLabel(): string {
  return i18n().t("threads.actions.messageWithAttachments");
}

const ACTION_FAILURE_KEYS = {
  fork: "threads.actions.failed.fork",
  reload: "threads.actions.failed.reload",
  detach: "threads.actions.failed.detach",
  archive: "threads.actions.failed.archive",
  rewind: "threads.actions.failed.rewind",
} as const;

const BACKGROUND_FAILURE_KEYS = {
  fork: "threads.actions.backgroundFailed.fork",
  reload: "threads.actions.backgroundFailed.reload",
  detach: "threads.actions.backgroundFailed.detach",
  archive: "threads.actions.backgroundFailed.archive",
} as const;

const STALE_REWIND_TARGET = "is not in the tracked conversation";

export function formatThreadActionError(action: ThreadAction | "rewind", err: unknown): string {
  const translator = i18n();
  if (action === "rewind" && err instanceof Error && err.message.includes(STALE_REWIND_TARGET)) {
    return translator.t("threads.actions.rewindUnavailable");
  }
  return errorText(err, { fallback: translator.t(ACTION_FAILURE_KEYS[action]) });
}

export function describeBackgroundActionError(
  action: ThreadAction,
  threadName: string,
  message: string,
): string {
  const translator = i18n();
  const headline = translator.t(BACKGROUND_FAILURE_KEYS[action], { name: threadName });
  return message === translator.t(ACTION_FAILURE_KEYS[action])
    ? headline
    : translator.t("threads.actions.backgroundFailedWithDetail", { headline, detail: message });
}

type InterruptingAction = "archive" | "reload";

export function createInterruptConfirm(options: {
  running: Accessor<boolean>;
  view: Accessor<string>;
  onConfirm: (action: InterruptingAction) => void;
}) {
  const confirm = createArmConfirm<InterruptingAction>({
    resetKey: () => (options.running() ? options.view() : null),
    onConfirm: options.onConfirm,
  });
  return {
    isArmed: (action: InterruptingAction) => confirm.isArmed(action),
    press: (action: InterruptingAction) => {
      if (options.running()) confirm.press(action);
      else options.onConfirm(action);
    },
    blur: confirm.blur,
  };
}

export function availableRewindModes(
  capabilities: Partial<RenAgent["capabilities"]> | null | undefined,
): RewindMode[] {
  const modes: RewindMode[] = [];
  const {
    supportsRewindConversation: supportsRewind,
    supportsRewindFiles,
    supportsRewindBoth,
  } = capabilities ?? {};
  if (supportsRewind) modes.push("conversation");
  if (supportsRewindFiles) modes.push("files");
  if (supportsRewindBoth) modes.push("both");
  return modes;
}

function confirmedCursor(item: TimelineItem): TimelineCursor | null {
  return item.epoch && typeof item.seqEnd === "number"
    ? { epoch: item.epoch, seq: item.seqEnd }
    : null;
}

export function canRewindTurn(item: TimelineItem, modes: readonly RewindMode[]): boolean {
  return (
    item.type === "user_message" &&
    Boolean(item.messageId?.trim()) &&
    confirmedCursor(item) !== null &&
    modes.length > 0
  );
}

export function rewindRevertsFiles(mode: RewindMode): boolean {
  return mode !== "conversation";
}

export function rewoundMessage(
  item: UserItem,
  mode: RewindMode,
): { text: string; attachments: QueueAttachment[] } | null {
  if (mode === "files") return null;
  return { text: item.text, attachments: item.attachments ?? [] };
}

export function rewindBlockedReason(
  connState: DaemonConnState,
  turnActive: boolean,
  loadFailed: boolean,
): string | null {
  if (connState !== "connected") return i18n().t("threads.actions.rewindBlocked.reconnect");
  if (loadFailed) return i18n().t("threads.actions.rewindBlocked.retryLoad");
  return turnActive ? i18n().t("threads.actions.rewindBlocked.stopTurn") : null;
}

export interface ForkLocation {
  worktree: boolean;
  host: string | null;
}

export function forkDetail(scope: "thread" | "turn", location?: ForkLocation) {
  const { t } = i18n();
  const copied = t(`threads.actions.forkDetail.${scope}`);
  if (location?.host) {
    return t(
      location.worktree
        ? "threads.actions.forkDetail.remoteWorktree"
        : "threads.actions.forkDetail.remoteDirectory",
      { scope: copied, host: truncateText(location.host, 48) },
    );
  }
  return t(
    location?.worktree
      ? "threads.actions.forkDetail.worktree"
      : "threads.actions.forkDetail.directory",
    { scope: copied },
  );
}

export function forkBlockedReason(connState: DaemonConnState, streaming: boolean): string | null {
  if (connState !== "connected") return i18n().t("threads.actions.forkBlocked.reconnect");
  return streaming ? i18n().t("threads.actions.forkBlocked.waitReply") : null;
}

export function resolveForkBoundary(item: TimelineItem): ForkBoundary | null {
  const cursor = confirmedCursor(item);
  if (!cursor) return null;
  const messageId =
    ("messageId" in item && item.messageId.trim()) ||
    (item.type === "user_message" && item.clientMessageId?.trim());
  return messageId ? { boundaryMessageId: messageId } : { boundaryCursor: cursor };
}

export function prepareForkAttachment(
  attachment: ForkContextAttachment,
  threadTitle: string,
  portableSourceId?: string | null,
): ForkContextAttachment {
  const source = attachment.forkSource;
  return {
    ...attachment,
    ...(source &&
      portableSourceId !== undefined && {
        forkSource: {
          ...source,
          agentId: portableSourceId ? toHostKey(portableSourceId, source.agentId) : "",
          title: source.title?.trim() || threadTitle,
        },
      }),
    title:
      attachment.title?.trim() || i18n().t("threads.actions.forkedFrom", { title: threadTitle }),
  };
}

export function replaceForkAttachment(
  attachments: readonly FileAttachmentEntry[],
  next: ForkContextAttachment,
): FileAttachmentEntry[] {
  return mergeQueueAttachments(
    attachments.filter((att) => !isForkTranscript(att)),
    [next],
  );
}

export function resolveForkLocation(
  source: Pick<RenAgent, "cwd" | "workspaceId"> & { id?: string },
  locations: readonly RenWorkspace[],
  catalog: NewThreadCatalog,
): NewThreadLocation | null {
  const listed = source.workspaceId ? catalog.locationById.get(source.workspaceId) : undefined;
  if (listed) {
    const location = {
      kind: "workspace",
      workspaceId: listed.location.id,
      projectId: listed.projectId,
    } as const;
    return { ...location, label: formatLocationLabel(location, catalog) };
  }
  if (source.workspaceId && isRemoteHostKey(source.workspaceId)) {
    const remoteLocation = locations.find((w) => w.id === source.workspaceId);
    const label =
      remoteLocation?.workspaceDirectory.split("/").filter(Boolean).at(-1) ||
      source.cwd.trim().split("/").filter(Boolean).at(-1) ||
      i18n().t("threads.actions.remoteLocation");
    return {
      kind: "workspace",
      workspaceId: source.workspaceId,
      ...(remoteLocation?.projectId !== undefined ? { projectId: remoteLocation.projectId } : {}),
      label,
    };
  }
  const directoryPath = source.cwd.trim();
  if (!directoryPath) return null;
  const projectId = locations.find((w) => w.id === source.workspaceId)?.projectId;
  const remoteHostId =
    (source.id ? parseHostKey(source.id).hostId : null) ??
    (source.workspaceId ? parseHostKey(source.workspaceId).hostId : null);
  return {
    kind: "directory",
    ...(projectId !== undefined ? { projectId } : {}),
    directoryPath,
    ...(remoteHostId ? { serverId: remoteHostId } : {}),
  };
}

export function canDetachThread(
  thread: { labels?: RenAgent["labels"] },
  isCreating = false,
): boolean {
  return Boolean(thread.labels?.[PARENT_AGENT_ID_LABEL]) && !isCreating;
}

export function createThreadRefresh(options: {
  refreshThread: (threadId: string) => Promise<{ historyDiverged: boolean }>;
  setDiverged: (threadId: string, diverged: boolean) => void;
  refreshTimeline: (threadId: string) => void;
}) {
  return {
    reload: async (threadId: string) => {
      const { historyDiverged } = await options.refreshThread(threadId);
      options.setDiverged(threadId, historyDiverged);
      options.refreshTimeline(threadId);
    },
    restartOnCredential: async (threadId: string) => {
      await options.refreshThread(threadId);
      options.refreshTimeline(threadId);
    },
  };
}

export function createThreadActionState(
  options: {
    onBackgroundError?: (threadId: string, action: ThreadAction, message: string) => void;
  } = {},
) {
  let currentStates: Readonly<Partial<Record<string, ThreadActionState>>> = {};
  const [states, publishStates] = createSignal(currentStates);
  const menus = new Map<string, number>();
  const patch = (threadId: string, state: ThreadActionState | null) => {
    const next = { ...currentStates };
    if (state) next[threadId] = state;
    else delete next[threadId];
    currentStates = next;
    publishStates(next);
  };

  return {
    stateFor: (threadId: string): ThreadActionState | null => states()[threadId] ?? null,
    run: async (
      threadId: string,
      action: ThreadAction,
      task: () => Promise<void>,
    ): Promise<boolean> => {
      if (currentStates[threadId]?.pending) return false;
      patch(threadId, { pending: action, error: null });
      try {
        await task();
        patch(threadId, null);
        return true;
      } catch (err) {
        const error = formatThreadActionError(action, err);
        if (menus.has(threadId)) {
          patch(threadId, { pending: null, error, failed: action });
        } else {
          patch(threadId, null);
          options.onBackgroundError?.(threadId, action, error);
        }
        return false;
      }
    },
    registerMenu: (threadId: string) => {
      menus.set(threadId, (menus.get(threadId) ?? 0) + 1);
      return () => {
        const left = (menus.get(threadId) ?? 1) - 1;
        if (left > 0) {
          menus.set(threadId, left);
          return;
        }
        menus.delete(threadId);
        const unseen = currentStates[threadId];
        if (!unseen?.error || !unseen.failed) return;
        patch(threadId, null);
        options.onBackgroundError?.(threadId, unseen.failed, unseen.error);
      };
    },
    clearError: (threadId: string, shown?: ThreadActionState) => {
      const current = currentStates[threadId];
      if (current?.error && (!shown || current === shown)) patch(threadId, null);
    },
  };
}

export function bindPowerMenuLifecycle(options: {
  threadId: Accessor<string>;
  disabled: Accessor<boolean>;
  isVisible: Accessor<boolean>;
  actions: () => Pick<ThreadActionHandlers, "registerPowerMenu" | "powerState" | "clearPowerError">;
}): void {
  const menu = createMemo(() =>
    options.disabled()
      ? null
      : {
          id: options.threadId(),
          actions: options.actions(),
          shownError: null as ThreadActionState | null,
        },
  );
  createEffect(menu, (current) => {
    if (!current) return undefined;
    const { actions, id } = current;
    const unregister = actions.registerPowerMenu(id);
    return () => {
      if (current.shownError) actions.clearPowerError(id, current.shownError);
      unregister();
    };
  });
  createEffect(
    () => {
      const current = menu();
      if (!current || !options.isVisible()) return null;
      return { current, state: current.actions.powerState(current.id) };
    },
    (entry) => {
      if (entry?.state?.error) entry.current.shownError = entry.state;
    },
  );
}
