import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createMemo, untrack } from "solid-js";
import type { NewThreadStore } from "./newThreadStore";
import type { DaemonStore } from "../daemon/daemon";
import { hostIdFromKey } from "../daemon/hostRef";
import { parentReturnTarget } from "./returnTarget";
import {
  createThreadRouter,
  parseThreadIdFromSearch,
  readThreadRoute,
  type HistoryDestination,
} from "./router";
import { findAdjacentThreadId, findNextAttentionThreadId } from "../sidebar/sidebarNavigation";
import { readParentThreadId, statusRank, threadDisplayName } from "../daemon/threads";
import {
  applyFocusLock,
  buildSidebarSections,
  getSidebarAncestorIds,
  type BuiltSidebarSections,
  type LockedFocusTier,
  type SidebarNode,
  type SidebarSections,
} from "../sidebar/sidebar";
import type { SidebarStore } from "../sidebar/sidebarStore";
import type { ForkBoundary } from "./threadActions";

interface ThreadNavigationOptions {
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

export type HistoryNavTarget = { kind: "thread"; id: string; title: string } | { kind: "draft" };

function sameHistoryNavTarget(a: HistoryNavTarget | null, b: HistoryNavTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === "draft" || (b.kind === "thread" && a.id === b.id && a.title === b.title);
}

export type ThreadNavigation = StoreAccessors<ReturnType<typeof createThreadNavigation>>;

export function createThreadNavigation(options: ThreadNavigationOptions) {
  const { daemon, sidebar, newThread } = options;

  const isSelectable = (id: string) =>
    newThread.visibleThreads().some((a) => !a.archivedAt && a.id === id);
  const routeThreadId = () => (newThread.newThreadOpen() ? null : daemon.selectedId());

  const sidebarSections = createMemo<BuiltSidebarSections>((prev) =>
    buildSidebarSections(
      newThread.visibleThreads(),
      newThread.visibleLocations(),
      newThread.effectiveSidebarState(),
      {
        workingThreadIds: options.workingThreadIds(),
        waitingThreadIds: options.waitingThreadIds?.(),
        leadThreadId: newThread.sentThreadId(),
        isParentHostUnavailable: daemon.hostPool.isPeerOfflineOrPending,
        getSelectedThreadId: daemon.selectedId,
        primaryHostId: daemon.hostPool.primaryHost()?.serverId ?? null,
        previousSections: prev,
      },
    ),
  );
  const sidebarNodeMap = createMemo(() => sidebarSections().nodeById);

  const peerFor = (id: string | null | undefined) => {
    const hostId = hostIdFromKey(id);
    return hostId ? daemon.hostPool.peerSnapshot(hostId) : null;
  };
  const canSelect = (id: string) => isSelectable(id) || !!peerFor(id)?.protectSelection;

  let trackedParent: { threadId: string; parentId: string | null } | null = null;
  createEffect(
    () => {
      const id = daemon.selectedId();
      return { id, node: id ? sidebarNodeMap().get(id) : undefined };
    },
    ({ id, node }) => {
      if (!id) {
        trackedParent = null;
        return;
      }
      if (node) trackedParent = { threadId: id, parentId: node.parentId };
    },
  );

  const resolveParentId = (id: string): string | null => {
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

  const restoredThreadId = untrack(daemon.selectedId);
  let awaitingReveal: string | null = null;
  const revealSelected = (id: string, slot: ReturnType<typeof slotOf>) => {
    if (id !== awaitingReveal || !slot) return;
    awaitingReveal = null;
    if (slot.folderId) sidebar.expandFolder(slot.folderId);
    else sidebar.expandSection(slot.section);
  };

  const showThread = (id: string) => {
    const opensLink =
      id !== restoredThreadId && id === parseThreadIdFromSearch(window.location.search);
    awaitingReveal = options.hasBooted() || opensLink ? id : null;
    newThread.closeDraft();
    if (daemon.selectedId() !== id) daemon.setSelectedId(id);
    if (id === awaitingReveal) revealSelected(id, slotOf(id));
    if (options.hasBooted()) options.markThreadRead(id);
  };

  const showDraft = (open: () => void = newThread.openDraft, opts?: { focus?: boolean }) => {
    const focus = opts?.focus ?? true;
    options.refreshCatalog();
    awaitingReveal = null;
    open();
    if (focus) options.closeMobileLeftSidebar();
  };

  const showPassiveDraft = (clearSelection = false) => {
    if (clearSelection && daemon.selectedId()) daemon.setSelectedId(null);
    if (newThread.newThreadOpen()) return;
    showDraft(() => newThread.openDraft("", undefined, { focus: false }), { focus: false });
  };

  const router = createThreadRouter({
    ready: () =>
      daemon.initialLoaded() &&
      sidebar.initialSettled() &&
      !peerFor(initialRouteThreadId)?.waitForNavigation,
    currentThreadId: routeThreadId,
    isSelectable: canSelect,
    fallbackId: () => {
      const id = daemon.selectedId();
      return id && canSelect(id) ? id : null;
    },
    showThread,
    showDraft: (routeOpts) => showPassiveDraft(Boolean(routeOpts?.clearSelection)),
  });

  createEffect(
    () => (router.settled() ? daemon.selectedId() : undefined),
    (id, previous) => {
      if (previous && id === null) untrack(() => showPassiveDraft());
    },
  );

  const focusTier = createMemo<LockedFocusTier | null>(() => {
    const id = daemon.selectedId();
    return untrack(() => {
      const node = id ? sidebarNodeMap().get(id) : undefined;
      return node ? { threadId: node.thread.id, rank: statusRank(node.effectiveStatus) } : null;
    });
  });
  const displayedSections = createMemo<SidebarSections>((prev) =>
    applyFocusLock(
      sidebarSections(),
      newThread.effectiveSidebarState().sortMode,
      focusTier(),
      prev,
    ),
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
  createEffect(
    () => {
      const id = daemon.selectedId();
      return { id, slot: id ? slotOf(id) : null };
    },
    ({ id, slot }) => {
      if (!id) {
        revealedState = null;
        return;
      }
      if (!revealedState || revealedState.id !== id) {
        revealedState = { id, folderId: null };
      }
      if (!slot) return;
      revealSelected(id, slot);
      if (slot.folderId && revealedState.folderId !== slot.folderId) {
        revealedState.folderId = slot.folderId;
        expandFolderInOpenSection(slot.folderId);
      }
    },
  );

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

  const closeDraft = () => {
    const id = daemon.selectedId();
    if (!id || !canSelect(id)) return;
    const back = router.backTarget();
    if (back?.kind === "thread" && back.threadId === id && router.goBack()) return;
    newThread.closeDraft();
  };

  let latestFork = 0;
  createEffect(
    () => [daemon.selectedId(), newThread.newThreadOpen()] as const,
    () => {
      latestFork++;
    },
    { defer: true },
  );

  const forkThread = async (threadId: string, boundary?: ForkBoundary) => {
    const source = daemon.threads().find((a) => a.id === threadId);
    if (!source) return;
    const fork = ++latestFork;
    const attachment = await daemon.buildForkContext(threadId, boundary);
    if (fork !== latestFork) return;
    router.push(null);
    showDraft(() => newThread.startForkDraft(source, attachment, boundary));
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

  const describeHistoryTarget = (dest: HistoryDestination | null): HistoryNavTarget | null => {
    if (!dest) return null;
    if (dest.kind === "draft") return { kind: "draft" };
    const thread =
      newThread.visibleThreads().find((a) => a.id === dest.threadId) ??
      daemon.threads().find((a) => a.id === dest.threadId);
    return {
      kind: "thread",
      id: dest.threadId,
      title: thread ? threadDisplayName(thread) : dest.threadId,
    };
  };

  const backTarget = createMemo(() => describeHistoryTarget(router.backTarget()), {
    equals: sameHistoryNavTarget,
  });
  const forwardTarget = createMemo(() => describeHistoryTarget(router.forwardTarget()), {
    equals: sameHistoryNavTarget,
  });

  const goBack = () => {
    const moved = router.goBack();
    if (moved) options.closeMobileLeftSidebar();
    return moved;
  };

  const goForward = () => {
    const moved = router.goForward();
    if (moved) options.closeMobileLeftSidebar();
    return moved;
  };

  return {
    routerSettled: router.settled,
    isSelectable,
    routeThreadId,
    reconcileSelectedId,
    sidebarSections,
    sidebarNodeMap,
    displayedSections,
    selectedNode,
    selectedParentThread,
    selectThread,
    openNewThread,
    closeDraft,
    forkThread,
    openLocation,
    nextAttentionThreadId,
    adjacentThreadId,
    canGoBack: router.canGoBack,
    canGoForward: router.canGoForward,
    backTarget,
    forwardTarget,
    goBack,
    goForward,
  };
}
