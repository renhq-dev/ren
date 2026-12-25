import { batch, createEffect, createMemo, on, untrack } from "solid-js";
import type { createNewThreadStore } from "./newThreadStore";
import type { createDaemonStore } from "../daemon/daemon";
import { isRemoteHostKey, parseHostKey } from "../daemon/hostRef";
import { parentReturnTarget } from "./returnTarget";
import { createThreadRouter, parseThreadIdFromSearch, readThreadRoute } from "./router";
import { findAdjacentThreadId, findNextAttentionThreadId } from "../interaction/shortcuts";
import {
  applyFocusLock,
  buildSidebarSections,
  getSidebarAncestorIds,
  indexSidebarNodes,
  readParentThreadId,
  type LockedFocusTier,
  type SidebarNode,
} from "../sidebar/sidebar";
import type { createSidebarStore } from "../sidebar/sidebarStore";
import type { ForkBoundary } from "./threadActions";
import { statusRank, threadDisplayName } from "./threads";

type DaemonStore = ReturnType<typeof createDaemonStore>;
type SidebarStore = ReturnType<typeof createSidebarStore>;
type NewThreadStore = ReturnType<typeof createNewThreadStore>;

export interface ThreadNavigationOptions {
  daemon: Pick<
    DaemonStore,
    "selectedId" | "setSelectedId" | "initialLoaded" | "threads" | "buildForkContext" | "hostPool"
  >;
  sidebar: Pick<
    SidebarStore,
    "initialSettled" | "expandFolder" | "expandSection" | "collapsedFolders" | "collapsedSections"
  >;
  newThread: Pick<
    NewThreadStore,
    | "visibleThreads"
    | "visibleLocations"
    | "effectiveSidebarState"
    | "sentThreadId"
    | "newThreadOpen"
    | "closeDraft"
    | "openDraft"
    | "openInboxDraft"
    | "focusComposer"
    | "folderId"
    | "startForkDraft"
    | "selectLocation"
  >;
  workingThreadIds: () => ReadonlySet<string>;
  waitingThreadIds?: () => ReadonlySet<string>;
  hasBooted: () => boolean;
  markThreadRead: (threadId: string) => void;
  closeMobileLeftSidebar: () => void;
  refreshCatalog: () => void;
}

export type ThreadNavigation = ReturnType<typeof createThreadNavigation>;

export function createThreadNavigation(options: ThreadNavigationOptions) {
  const { daemon, sidebar, newThread } = options;

  const isSelectable = (id: string) =>
    newThread.visibleThreads().some((a) => !a.archivedAt && a.id === id);
  const routeThreadId = () => (newThread.newThreadOpen() ? null : daemon.selectedId());

  const sidebarSections = createMemo(() =>
    buildSidebarSections(
      newThread.visibleThreads(),
      newThread.visibleLocations(),
      newThread.effectiveSidebarState(),
      {
        workingThreadIds: options.workingThreadIds(),
        waitingThreadIds: options.waitingThreadIds?.(),
        leadThreadId: newThread.sentThreadId(),
        primaryHostId: daemon.hostPool.primaryHost()?.serverId ?? null,
      },
    ),
  );
  const sidebarNodeMap = createMemo(() => indexSidebarNodes(sidebarSections()));
  const fallbackThreadId = () => null;

  const isRemotePeerPending = (id: string | null | undefined) => {
    if (!id || !isRemoteHostKey(id)) return false;
    const hostId = parseHostKey(id).hostId;
    return Boolean(hostId && daemon.hostPool.isPeerPending(hostId));
  };

  const isRemotePeerRetained = (id: string | null | undefined) => {
    if (!id || !isRemoteHostKey(id)) return false;
    const hostId = parseHostKey(id).hostId;
    return Boolean(hostId && daemon.hostPool.isPeerOfflineOrPending(hostId));
  };

  const canSelect = (id: string) => isSelectable(id) || isRemotePeerRetained(id);

  let trackedParent: { threadId: string; parentId: string | null } | null = null;
  createEffect(() => {
    const id = daemon.selectedId();
    if (!id) {
      trackedParent = null;
      return;
    }
    const node = sidebarNodeMap().get(id);
    if (node) trackedParent = { threadId: id, parentId: node.parentId };
  });

  const resolveParentId = (id: string): string | null => {
    const liveParent = sidebarNodeMap().get(id)?.parentId;
    if (liveParent) return liveParent;
    if (trackedParent?.threadId === id) return trackedParent.parentId;
    const thread = daemon.threads().find((a) => a.id === id);
    if (!thread) return null;
    const loc = thread.workspaceId
      ? (newThread.visibleLocations().find((w) => w.id === thread.workspaceId) ?? null)
      : null;
    return readParentThreadId(thread, loc, daemon.hostPool.primaryHost()?.serverId ?? null);
  };

  const initialRouteThreadId = readThreadRoute(
    window.location.search,
    window.history.state,
  ).threadId;

  const reconcileSelectedId = (currentId: string | null) => {
    if (!currentId) return null;
    if (canSelect(currentId)) return currentId;
    const parentId = resolveParentId(currentId);
    if (parentId && canSelect(parentId)) return parentId;
    return null;
  };

  const slotOf = (id: string) => {
    if (!sidebarNodeMap().has(id)) return null;
    const rootId = getSidebarAncestorIds(sidebarNodeMap(), id).at(-1) ?? id;
    const holdsRoot = (nodes: readonly SidebarNode[]) => nodes.some((n) => n.thread.id === rootId);
    const { pinned, folders } = sidebarSections();
    const isPinned = holdsRoot(pinned);
    return {
      section: isPinned ? ("pinned" as const) : ("inbox" as const),
      folderId: isPinned ? null : (folders.find((g) => holdsRoot(g.nodes))?.folder.id ?? null),
    };
  };

  const expandFolderInOpenSection = (folderId: string) => {
    if (!untrack(sidebar.collapsedSections).folders) sidebar.expandFolder(folderId);
  };

  const restoredThreadId = daemon.selectedId();
  let awaitingReveal: string | null = null;
  const revealSelected = () => {
    const id = daemon.selectedId();
    const slot = id && id === awaitingReveal ? slotOf(id) : null;
    if (!slot) return;
    awaitingReveal = null;
    if (slot.folderId) sidebar.expandFolder(slot.folderId);
    else sidebar.expandSection(slot.section);
  };

  const showThread = (id: string) => {
    const opensLink =
      id !== restoredThreadId && id === parseThreadIdFromSearch(window.location.search);
    awaitingReveal = options.hasBooted() || opensLink ? id : null;
    batch(() => {
      newThread.closeDraft();
      daemon.setSelectedId(id);
    });
    revealSelected();
    if (options.hasBooted()) options.markThreadRead(id);
  };

  const showDraft = (open: () => void = newThread.openDraft, opts?: { focus?: boolean }) => {
    const focus = opts?.focus ?? true;
    options.refreshCatalog();
    awaitingReveal = null;
    open();
    if (focus) options.closeMobileLeftSidebar();
  };

  const showPassiveDraft = (clearSelection = false) =>
    batch(() => {
      if (clearSelection) daemon.setSelectedId(null);
      showDraft(() => newThread.openDraft("", undefined, { focus: false }), { focus: false });
    });

  const router = createThreadRouter({
    ready: () =>
      daemon.initialLoaded() &&
      sidebar.initialSettled() &&
      !isRemotePeerPending(initialRouteThreadId),
    currentThreadId: routeThreadId,
    isSelectable: canSelect,
    fallbackId: () => {
      const id = daemon.selectedId();
      return id && canSelect(id) ? id : null;
    },
    showThread,
    showDraft: (routeOpts) => showPassiveDraft(Boolean(routeOpts?.clearSelection)),
  });

  createEffect(() => {
    if (!daemon.initialLoaded() || !sidebar.initialSettled() || !router.settled()) return;
    if (daemon.selectedId() !== null || untrack(newThread.newThreadOpen)) return;
    showPassiveDraft(false);
  });

  const focusTier = createMemo<LockedFocusTier | null>(
    on(daemon.selectedId, (id) => {
      const node = id ? sidebarNodeMap().get(id) : undefined;
      return node ? { threadId: node.thread.id, rank: statusRank(node.effectiveStatus) } : null;
    }),
  );
  const displayedSections = createMemo(() =>
    applyFocusLock(sidebarSections(), newThread.effectiveSidebarState().sortMode, focusTier()),
  );

  const selectedNode = createMemo<SidebarNode | null>(() => {
    const id = daemon.selectedId();
    return id ? (sidebarNodeMap().get(id) ?? null) : null;
  });
  const selectedParentThread = createMemo(() =>
    parentReturnTarget(sidebarNodeMap(), daemon.selectedId(), (node) =>
      threadDisplayName(node.thread),
    ),
  );

  let revealedState: { id: string; folderId: string | null } | null = null;
  createEffect(() => {
    const id = daemon.selectedId();
    if (!id) {
      revealedState = null;
      return;
    }
    if (!revealedState || revealedState.id !== id) {
      revealedState = { id, folderId: null };
    }
    const slot = slotOf(id);
    if (!slot) return;
    revealSelected();
    if (slot.folderId && revealedState.folderId !== slot.folderId) {
      revealedState.folderId = slot.folderId;
      expandFolderInOpenSection(slot.folderId);
    }
  });

  const selectThread = (id: string, closeLeftSidebar = false) => {
    router.push(id);
    showThread(id);
    if (closeLeftSidebar) options.closeMobileLeftSidebar();
  };

  const openNewThread = (text = "", folderId?: string | null) => {
    router.push(null);
    showDraft(() =>
      folderId === undefined ? newThread.openInboxDraft(text) : newThread.openDraft(text, folderId),
    );
  };

  const canCloseDraft = () => {
    const id = daemon.selectedId();
    return Boolean(id && canSelect(id));
  };

  let latestFork = 0;
  createEffect(
    on(
      [daemon.selectedId, newThread.newThreadOpen],
      () => {
        latestFork++;
      },
      { defer: true },
    ),
  );

  const forkThread = async (threadId: string, boundary?: ForkBoundary) => {
    const source = daemon.threads().find((a) => a.id === threadId);
    if (!source) return;
    const fork = ++latestFork;
    const attachment = await daemon.buildForkContext(threadId, boundary);
    if (fork !== latestFork) return;
    router.push(null);
    showDraft(() => newThread.startForkDraft(source, attachment));
  };

  const nextAttentionThreadId = () =>
    findNextAttentionThreadId(displayedSections(), routeThreadId(), sidebarNodeMap());

  const adjacentThreadId = (direction: "next" | "previous") =>
    findAdjacentThreadId(
      displayedSections(),
      sidebar.collapsedFolders(),
      sidebar.collapsedSections(),
      routeThreadId(),
      sidebarNodeMap(),
      direction,
    );

  const openLocation = (location: Parameters<NewThreadStore["selectLocation"]>[0]) => {
    router.push(null);
    showDraft();
    newThread.selectLocation(location);
  };

  return {
    routerSettled: router.settled,
    isSelectable,
    routeThreadId,
    reconcileSelectedId,
    fallbackThreadId,
    sidebarSections,
    sidebarNodeMap,
    displayedSections,
    selectedNode,
    selectedParentThread,
    selectThread,
    openNewThread,
    canCloseDraft,
    forkThread,
    openLocation,
    nextAttentionThreadId,
    adjacentThreadId,
  };
}
