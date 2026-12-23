import type { ThreadActionHandlers } from "../../components/thread/ThreadActions";
import type { createDaemonStore } from "../daemon/daemon";
import type { createNewThreadStore } from "./newThreadStore";
import {
  addSidebarFolder,
  moveAndUnpinThread,
  setThreadPinned,
  setThreadUnread,
} from "../sidebar/sidebar";
import type { createSidebarStore } from "../sidebar/sidebarStore";
import {
  landDetachedThread,
  type createThreadActionState,
  type ThreadAction,
} from "./threadActions";

type SidebarFlip = <T>(mutate: () => T) => T;

interface ThreadActionHandlersOptions {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "renameThread" | "clearThreadAttention" | "connState" | "detachThread" | "archiveThread"
  >;
  sidebar: Pick<
    ReturnType<typeof createSidebarStore>,
    "state" | "mutate" | "expandFolder" | "expandSection"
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
      sidebar.mutate((s) => landDetachedThread(s, threadId));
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
          sidebar.mutate((s) => setThreadPinned(s, threadId, false));
        }
      } else {
        sidebar.mutate((s) => moveAndUnpinThread(s, threadId, folderId));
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
        sidebar.mutate((s) => setThreadPinned(s, threadId, pinned));
        if (pinned) sidebar.expandSection("pinned");
        else if (folderId) sidebar.expandFolder(folderId);
        else sidebar.expandSection("inbox");
      }),
    setUnread: (threadId, unread) => {
      sidebar.mutate((s) => setThreadUnread(s, threadId, unread));
      if (!unread) void daemon.clearThreadAttention(threadId);
    },
    moveToFolder,
    createFolder: (name, moveThreadId) => {
      const run = () => {
        const folderId = crypto.randomUUID().slice(0, 8);
        const movingPending = Boolean(
          moveThreadId && newThread.pendingThreadIds().has(moveThreadId),
        );
        sidebar.mutate((s) => {
          const { state } = addSidebarFolder(s, name, folderId);
          return moveThreadId && !movingPending
            ? moveAndUnpinThread(state, moveThreadId, folderId)
            : state;
        });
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
    withSidebarFlip,
    registerSidebarFlip: (flip: SidebarFlip | null) => {
      sidebarFlip = flip;
    },
  };
}
