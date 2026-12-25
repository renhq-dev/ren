import type { createDaemonStore } from "../daemon/daemon";
import type { HostKeyInput } from "../daemon/hostRef";
import type { createNewThreadStore } from "./newThreadStore";
import type { SidebarStore } from "../sidebar/sidebarStore";
import type { createThreadActionState, ThreadAction, ThreadActionHandlers } from "./threadActions";

type SidebarFlip = <T>(mutate: () => T) => T;

interface ThreadActionHandlersOptions {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "renameThread" | "connState" | "detachThread"
  > & {
    clearThreadAttention: (threadId: HostKeyInput) => Promise<void>;
    archiveThread: (threadId: HostKeyInput) => Promise<void>;
  };
  sidebar: Pick<
    SidebarStore,
    | "state"
    | "createFolder"
    | "moveAndUnpinThread"
    | "landDetachedThread"
    | "setThreadPinned"
    | "setThreadUnread"
    | "expandFolder"
    | "expandSection"
  >;
  newThread: Pick<
    ReturnType<typeof createNewThreadStore>,
    "pendingThreadIds" | "movePendingToFolder" | "dismissFailed" | "effectiveSidebarState"
  >;
  actionState: ReturnType<typeof createThreadActionState>;
  forkThread: (threadId: string) => Promise<void>;
  reloadThread: (threadId: string) => Promise<void>;
}

export function createThreadActionHandlers(options: ThreadActionHandlersOptions) {
  const { daemon, sidebar, newThread, actionState } = options;
  let sidebarFlip: SidebarFlip | null = null;
  const withSidebarFlip: SidebarFlip = (mutate) => (sidebarFlip ? sidebarFlip(mutate) : mutate());

  const powerTasks: Record<ThreadAction, (threadId: string) => Promise<void>> = {
    fork: options.forkThread,
    reload: options.reloadThread,
    detach: async (threadId) => {
      await daemon.detachThread(threadId);
      sidebar.landDetachedThread(threadId);
      sidebar.expandSection("inbox");
    },
    archive: async (threadId) => {
      if (newThread.pendingThreadIds().has(threadId)) newThread.dismissFailed(threadId);
      else await daemon.archiveThread(threadId);
    },
  };

  const moveToFolder = (threadId: string, folderId: string | null) =>
    withSidebarFlip(() => {
      if (newThread.pendingThreadIds().has(threadId)) {
        newThread.movePendingToFolder(threadId, folderId);
        if (sidebar.state().pinnedIds.includes(threadId)) {
          sidebar.setThreadPinned(threadId, false);
        }
      } else {
        sidebar.moveAndUnpinThread(threadId, folderId);
      }
      if (folderId) sidebar.expandFolder(folderId);
      else sidebar.expandSection("inbox");
    });

  const handlers: ThreadActionHandlers = {
    rename: (threadId, name) => daemon.renameThread(threadId, name),
    togglePin: (threadId) =>
      withSidebarFlip(() => {
        const { pinnedIds, agentFolders } = newThread.effectiveSidebarState();
        const pinned = !pinnedIds.includes(threadId);
        const folderId = agentFolders[threadId];
        sidebar.setThreadPinned(threadId, pinned);
        if (pinned) sidebar.expandSection("pinned");
        else if (folderId) sidebar.expandFolder(folderId);
        else sidebar.expandSection("inbox");
      }),
    setUnread: (threadId, unread) => {
      sidebar.setThreadUnread(threadId, unread);
      if (!unread) void daemon.clearThreadAttention(threadId);
    },
    moveToFolder,
    createFolder: (name, moveThreadId) => {
      const run = () => {
        const movingPending = Boolean(
          moveThreadId && newThread.pendingThreadIds().has(moveThreadId),
        );
        const folderId = sidebar.createFolder(name, {
          moveThreadId: moveThreadId && !movingPending ? moveThreadId : null,
        });
        if (!folderId) return;
        if (moveThreadId && movingPending) moveToFolder(moveThreadId, folderId);
        else sidebar.expandFolder(folderId);
      };
      if (moveThreadId) withSidebarFlip(run);
      else run();
    },
    dismissFailed: (threadId) => newThread.dismissFailed(threadId),
    isConnected: () => daemon.connState() === "connected",
    powerState: actionState.stateFor,
    runPower: (threadId, action) =>
      actionState.run(threadId, action, () => powerTasks[action](threadId)),
    clearPowerError: actionState.clearError,
    registerPowerMenu: actionState.registerMenu,
  };

  return {
    handlers,
    registerSidebarFlip: (flip: SidebarFlip | null) => {
      sidebarFlip = flip;
    },
  };
}
