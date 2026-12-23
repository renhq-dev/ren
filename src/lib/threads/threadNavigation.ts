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
  reconcileSidebarSelectedThreadId,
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
  const fallbackThreadId = () => reconcileSidebarSelectedThreadId(sidebarSections(), null);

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

  const initialRouteThreadId = readThreadRoute(
    window.location.search,
    window.history.state,
  ).threadId;

  const reconcileSelectedId = (currentId: string | null) => {
    if (currentId && isSelectable(currentId)) return currentId;
    if (isRemotePeerRetained(currentId)) return currentId;
    if (!sidebar.initialSettled()) return null;
    return fallbackThreadId();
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

  const showDraft = (open: () => void = newThread.openDraft) => {
    options.refreshCatalog();
    awaitingReveal = null;
    open();
    const folderId = newThread.folderId();
    if (!options.hasBooted()) {
      if (folderId) expandFolderInOpenSection(folderId);
    } else if (folderId) sidebar.expandFolder(folderId);
    else sidebar.expandSection("inbox");
    options.closeMobileLeftSidebar();
  };

  const router = createThreadRouter({
    ready: () =>
      daemon.initialLoaded() &&
      sidebar.initialSettled() &&
      !isRemotePeerPending(initialRouteThreadId),
    currentThreadId: routeThreadId,
    isSelectable: (id) => isSelectable(id) || isRemotePeerRetained(id),
    fallbackId: () => reconcileSidebarSelectedThreadId(sidebarSections(), daemon.selectedId()),
    showThread,
    showDraft: () => showDraft(),
  });

  createEffect(() => {
    if (!sidebar.initialSettled() || !daemon.initialLoaded() || daemon.selectedId()) return;
    const fallback = fallbackThreadId();
    if (fallback) daemon.setSelectedId(fallback);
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

  const returnToDraft = () => {
    router.push(null);
    showDraft(newThread.newThreadOpen() ? newThread.focusComposer : undefined);
  };

  let latestFork = 0;
  createEffect(
    on([daemon.selectedId, newThread.newThreadOpen], () => void latestFork++, { defer: true }),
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

  let autoEmptyDraftLatched = false;
  createEffect(() => {
    if (!daemon.initialLoaded() || newThread.visibleThreads().length > 0 || autoEmptyDraftLatched)
      return;
    if (isRemotePeerRetained(daemon.selectedId())) return;
    autoEmptyDraftLatched = true;
    if (!untrack(newThread.newThreadOpen)) showDraft();
  });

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
    returnToDraft,
    forkThread,
    openLocation,
    nextAttentionThreadId,
    adjacentThreadId,
  };
}
