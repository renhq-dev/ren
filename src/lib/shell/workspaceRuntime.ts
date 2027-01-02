import {
  createEffect,
  createMemo,
  createSignal,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import { resolveThreadLocation } from "../locations/location";
import { selectSameWorktreeThreads } from "../threads/activeWork";
import { formatDocumentTitle, isTurnActive, threadDisplayName } from "../daemon/threads";
import { hostIdFromKey, worktreeSetupHostId } from "../daemon/hostRef";
import { t } from "../i18n/runtime";
import { topModalPanel } from "../interaction/overlay";
import { createThreadLookup, createThreadPeek } from "../threads/threadPeek";
import { createReturnTarget } from "../threads/returnTarget";
import { focusOpenedThread } from "../threads/mainFocus";
import { readThreadRoute } from "../threads/router";
import { createNewThreadStore } from "../threads/newThreadStore";
import { harnessesMissing } from "../composer/firstRun";
import { getSidebarAncestorIds, type SidebarNode } from "../sidebar/sidebar";
import { reportActionFailure } from "../actionFailure";
import { createRightSidebarState } from "../threads/rightSidebarState";
import { createStageSwitch } from "../timeline/stageSwitch";
import { createThreadActivityStore, createThreadRelations } from "../threads/threadActivity";
import { createThreadActionState, describeBackgroundActionError } from "../threads/threadActions";
import { cachedPage } from "../timeline/timelineCache";
import { createWorktreeSetupStore } from "../locations/worktreeSetup";
import { createHarnessSubagentStore, isSameIdSet } from "../threads/harnessSubagents";
import { resolveRootThreadId } from "../threads/subagentTree";
import { createSelectedThread } from "../threads/selectedThread";
import { createThreadNavigation, type ThreadNavigation } from "../threads/threadNavigation";
import { createThreadAttention } from "../threads/threadAttention";
import { createLocationGitStore } from "../git/locationGitStore";
import { createThreadActionHandlers } from "../threads/threadActionHandlers";
import type { CoreRuntime } from "./coreRuntime";
import type { ShellLayout } from "./shellLayout";

export type WorkspaceRuntime = ReturnType<typeof createWorkspaceRuntime>;

export function createWorkspaceRuntime(core: CoreRuntime) {
  const { daemon, sidebar, hostRegistry, harnessCatalog, optimistic, controls, history } = core;
  const { primaryHostId } = core.hostRuntime;
  const { swarms, workflows, prWatch, instructions } = core.pluginFeatures;
  const { composer, timeline, draftMounted, readyTimelineThreadId } = controls;
  const [mountedRouter, setMountedRouter] = createSignal<ThreadNavigation | null>(null);
  const route = readThreadRoute(window.location.search, window.history.state);
  const newThread = createNewThreadStore({
    initiallyOpen: route.isDraft || (!route.threadId && !untrack(daemon.selectedId)),
    daemon,
    sidebar,
    optimistic,
    hostRegistry,
    locationsSettled: daemon.initialLoaded,
    draftPresented: draftMounted,
    onLaunch: controls.armLaunch,
  });
  const selection = createSelectedThread({ daemon, newThread });
  const selected = selection.target;
  const selectedThread = selected.thread;
  const currentLocation = selected.location;
  const threadClient = createMemo(() => daemon.getClientForThread(daemon.selectedId()));

  const threadScope = hostRegistry.select({ hostId: selected.remoteHostId, client: threadClient });
  const readyThread = createMemo(() =>
    newThread.newThreadOpen() || newThread.selectedPending() ? null : selectedThread(),
  );
  const readyThreadId = createMemo(() => readyThread()?.id);
  const activityThreadId = () => readyThreadId() ?? null;
  const peek = createThreadPeek();
  const [treeThreadIds, setTreeThreadIds] = createSignal<readonly string[]>([]);
  const harnessSubagents = createHarnessSubagentStore({
    client: daemon.getClient,
    primaryClient: () => daemon.getClientForHost(null),
    peerChannels: daemon.hostPool.connectedChannels,
    primaryHostId,
    clientEpoch: daemon.clientEpoch,
    connState: daemon.connState,
    threads: daemon.threads,
    activeThreadId: activityThreadId,
    extraThreadId: () => peek.presentedTargetId(),
    extraThreadIds: treeThreadIds,
    reconnect: () => void daemon.connect(),
  });
  const workingThreadIds = createMemo<ReadonlySet<string>>(
    () => new Set(optimistic.startingThreadIds()),
    { equals: isSameIdSet },
  );
  const waitingThreadIds = harnessSubagents.runningThreadIds;
  const unreadThreadIds = createMemo<ReadonlySet<string>>(
    () => new Set(sidebar.state().unreadIds),
    { equals: isSameIdSet },
  );
  const harnessBlocked = createMemo(() => {
    const isRemoteDraft = Boolean(newThread.newThreadHostId());
    if (isRemoteDraft && !newThread.draftHostOnline()) return false;
    return (
      !newThread.forkSourceTitle() &&
      harnessesMissing({
        connState: daemon.connState(),
        catalogLoaded: isRemoteDraft
          ? newThread.hostScope.remoteCatalogLoaded()
          : harnessCatalog.loaded(),
        harnessCount: newThread.hostScope.catalog().length,
      })
    );
  });
  createEffect(
    () => formatDocumentTitle(selectedThread(), newThread.newThreadOpen()),
    (title) => {
      document.title = title;
    },
  );

  const setupWorktree = createMemo(() => {
    const id = readyThread()?.workspaceId;
    const location = id ? daemon.locations().find((w) => w.id === id) : undefined;
    return location?.workspaceKind === "worktree" ? location : null;
  });
  const setupWorktreeId = createMemo(() => setupWorktree()?.id ?? null);
  const setupWorkspaceDirectory = createMemo(() => {
    const dir = setupWorktree()?.workspaceDirectory;
    return typeof dir === "string" && dir.trim().length > 0 ? dir.trim() : null;
  });
  const targetWorktreeSetup = createWorktreeSetupStore({
    client: threadScope.client,
    clientEpoch: threadScope.epoch,
    worktreeId: setupWorktreeId,
    workspaceDirectory: setupWorkspaceDirectory,
    readFile: () => threadScope.client()?.readFile ?? null,
  });
  const threadLookup = createThreadLookup(
    async (threadId) => {
      const client = daemon.getClient();
      if (!client) throw new Error(t("errors.common.notConnected"));
      return client.fetchThread(threadId);
    },
    (id) => daemon.connState() === "connected" && daemon.getClientForThread(id) !== null,
  );
  createEffect(
    () => [daemon.clientEpoch(), daemon.hostPool.peerEpoch()] as const,
    () => {
      threadLookup.reset();
    },
    { defer: true },
  );
  const peekActivity = createMemo(() => swarms.peerActivity(peek.threadId()));
  createEffect(
    () => ({ id: peek.threadId(), activity: peekActivity() }),
    ({ id, activity }) => {
      if (id && activity) threadLookup.request(id, true);
    },
  );
  const peekThread = createMemo(() => {
    const id = peek.threadId();
    return id ? (daemon.threads().find((thread) => thread.id === id) ?? null) : null;
  });
  const peekHostId = createMemo(() => hostIdFromKey(peek.presentedTargetId()));
  const peekClient = createMemo(() => {
    const id = peek.presentedTargetId();
    return id ? daemon.getClientForThread(id) : daemon.getClient();
  });

  const peekScope = hostRegistry.select({ hostId: peekHostId, client: peekClient });
  const swarmScope = hostRegistry.select({
    hostId: () => swarms.target()?.hostId ?? null,
    enabled: () => swarms.target() !== null,
  });
  onSettled(() => {
    window.addEventListener("storage", newThread.handleStorageEvent);
    return () => window.removeEventListener("storage", newThread.handleStorageEvent);
  });

  const stageView = {
    sidebarSettled: () => sidebar.initialSettled() && !!mountedRouter()?.routerSettled(),
    readyTimelineThreadId: () =>
      selected.hostOffline() ? daemon.selectedId() : readyTimelineThreadId(),
  };
  function present(
    layout: ShellLayout,
    hasBooted: Accessor<boolean>,
    splashMounted: Accessor<boolean>,
  ) {
    const attention = createThreadAttention({
      doc: document,
      win: window,
      hasBooted,
      selectedId: daemon.selectedId,
      selectedThread,
      findThread: (id) => daemon.threads().find((a) => a.id === id) ?? null,
      newThreadOpen: newThread.newThreadOpen,
      readyTimelineThreadId,
      timelineAtBottom: () => timeline()?.atBottom() ?? false,
      clearThreadAttention: daemon.clearThreadAttention,
      sidebar,
      peek: () => peek.presence(topModalPanel),
      peekThread,
    });
    const navigation = createThreadNavigation({
      daemon,
      sidebar,
      newThread,
      workingThreadIds,
      waitingThreadIds,
      hasBooted,
      markThreadRead: attention.markThreadRead,
      closeMobileLeftSidebar: () =>
        layout.deferCloseMobileLeftSidebar(() => {
          if (newThread.newThreadOpen()) newThread.focusComposer();
        }),
      refreshCatalog: harnessCatalog.refresh,
    });
    const returnTarget = createReturnTarget({
      stageThreadId: navigation.routeThreadId,
      parent: navigation.selectedParentThread,
      describe: (id) => {
        const thread = newThread
          .visibleThreads()
          .find((candidate) => candidate.id === id && !candidate.archivedAt);
        return thread ? { id, title: threadDisplayName(thread) } : null;
      },
    });

    daemon.bindSelection(navigation.reconcileSelectedId, attention.canAutoClearNow);
    const threadActivity = createThreadActivityStore({
      client: threadScope.client,
      clientEpoch: threadScope.epoch,
      threadId: activityThreadId,
      node: navigation.selectedNode,
      findNode: (threadId) => navigation.sidebarNodeMap().get(threadId),
      primaryHostId,
      harnessSubagents: () => harnessSubagents.forThread(activityThreadId()),
    });
    const locationGit = createLocationGitStore({
      daemon,
      newThread,
      harnessBlocked,
      readyThread,
      readyThreadId,
      currentLocation,
      rightSidebarVisible: layout.rightSidebarVisible,
      rightSidebarSlot: layout.rightSidebarSlot,
    });
    const rightSidebarState = createRightSidebarState({
      thread: readyThread,
      shown: () => layout.rightSidebarVisible() || layout.rightSidebarSlot(),
      locationGit,
      activity: threadActivity,
      instructions,
      prWatch,
      worktreeSetup: targetWorktreeSetup,
    });
    const draftReady = createMemo(() => {
      if (!newThread.newThreadOpen()) return true;
      if (!newThread.defaultProjectSettled()) return false;
      const remoteHost = newThread.newThreadHostId();
      const hostOnline = remoteHost
        ? newThread.draftHostOnline()
        : daemon.connState() === "connected";
      if (!hostOnline) return true;
      const catalogReady = remoteHost
        ? newThread.hostScope.remoteCatalogLoaded()
        : harnessCatalog.loaded();
      if (!catalogReady) return false;
      if (newThread.hostScope.catalog().length === 0) return true;
      return composer()?.draftOptionsSettled() ?? true;
    });

    const stage = createStageSwitch({
      newThreadOpen: newThread.newThreadOpen,
      selectedId: daemon.selectedId,
      isPending: (id) => newThread.pendingThreadIds().has(id),
      sentThreadId: newThread.sentThreadId,
      hasBooted: () => !splashMounted(),
      reachable: () => threadClient() !== null,
      turnActive: () => isTurnActive(selectedThread()?.status),
      settled: rightSidebarState.settled,
      isCachedReady: (threadId, page) =>
        controls.isTimelineWarm(cachedPage(page).visible, threadId, {
          swarmPending: swarms.pending,
          workflowPending: workflows.pending,
          swarmKnown: (key, runId) => swarms.runsFor(key).some((run) => run.id === runId),
          workflowKnown: (key, runId) => workflows.runsFor(key).some((run) => run.id === runId),
          prWatchPending: (hostId) => prWatch().pending(hostId),
        }),
      draftReady,
    });

    const presented = selection.present(stage);
    const {
      id: presentedId,
      draft: draftPresented,
      thread: presentedThread,
      location: presentedLocation,
    } = presented;
    const presentedProjectLabel = createMemo(
      () => resolveThreadLocation(presentedThread(), presentedLocation())?.repoLabel ?? null,
    );
    const presentedNode = stage.createRetained(
      () => navigation.sidebarNodeMap().get(presentedId() ?? "") ?? null,
    );
    const presentedPending = createMemo(() => newThread.pendingFor(presentedId()));
    const presentedReadyThread = createMemo(() => (presentedPending() ? null : presentedThread()));
    const presentedReturnTarget = stage.createHeld(returnTarget.target);
    const presentedClient = createMemo(() => daemon.getClientForThread(presentedId()));

    const presentedScope = hostRegistry.select({
      hostId: presented.remoteHostId,
      client: presentedClient,
    });
    const composerScope = createMemo(() =>
      draftPresented() ? newThread.hostScope : presentedScope,
    );
    const displayedTreeThreadIds = createMemo<readonly string[]>(
      () => {
        const nodeById = navigation.sidebarNodeMap();
        const rootId = resolveRootThreadId(nodeById, presentedId());
        const rootNode = rootId ? nodeById.get(rootId) : null;
        if (!rootNode) return [];
        const ids: string[] = [];
        const seen = new Set<string>();
        const visit = (node: SidebarNode) => {
          const id = node.thread.id;
          if (seen.has(id)) return;
          seen.add(id);
          ids.push(id);
          for (const child of node.children) visit(child);
        };
        visit(rootNode);
        return ids;
      },
      {
        equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
      },
    );
    createEffect(displayedTreeThreadIds, (ids) => {
      setTreeThreadIds(ids);
    });

    const presentedRelations = createThreadRelations({
      threadId: presentedId,
      node: presentedNode,
      findNode: (threadId) => navigation.sidebarNodeMap().get(threadId),
      primaryHostId,
      harnessSubagents: () => harnessSubagents.forThread(presentedId()),
      tree: {
        nodeById: navigation.sidebarNodeMap,
        harnessForThread: harnessSubagents.forThread,
        hostLabelFor: daemon.hostPool.hostLabelFor,
      },
    });

    const rightSidebar = rightSidebarState.present(stage, presentedRelations);
    const worktreeSetup = rightSidebar.worktreeSetup ?? targetWorktreeSetup;
    const worktreeSetupName = createMemo(() => rightSidebar.view.location()?.pathLabel ?? null);
    const worktreeHostId = createMemo(() =>
      worktreeSetupHostId(rightSidebar.host(), presentedReadyThread()?.id, rightSidebar.remote()),
    );
    const openSubagent = (
      subagentId: string,
      returnFocusEl?: HTMLElement | null,
      byKeyboard = false,
      parentThreadId?: string,
    ) => {
      const ownerId = parentThreadId ?? presentedId() ?? readyThreadId();
      if (!ownerId) return;
      peek.peekHarness(ownerId, subagentId, byKeyboard, returnFocusEl ?? null);
    };
    const selectSubagentThread = (id: string, handOff = false) => {
      navigation.selectThread(id);
      if (handOff) stage.afterSwitch(focusOpenedThread);
    };
    const threadActionState = createThreadActionState({
      onBackgroundError: (threadId, action, message) => {
        const thread = newThread.visibleThreads().find((candidate) => candidate.id === threadId);
        reportActionFailure(
          describeBackgroundActionError(
            action,
            thread ? threadDisplayName(thread) : t("chrome.app.thisThread"),
            message,
          ),
        );
      },
    });
    const threadActions = createThreadActionHandlers({
      daemon,
      sidebar,
      newThread,
      actionState: threadActionState,
      forkThread: navigation.forkThread,
      reloadThread: history.threadRefresh.reload,
    });
    const hasRightSidebarContent = createMemo(
      () => Boolean(presentedReadyThread()) || rightSidebar.draft() !== null,
    );

    const sameWorktreeThreads = createMemo<SidebarNode[]>(() => {
      const thread = presentedThread();
      const map = navigation.sidebarNodeMap();
      if (!thread) {
        return selectSameWorktreeThreads(
          new Set(),
          rightSidebar.draft()?.locationRecord ?? null,
          map.values(),
        );
      }
      const excluded = new Set<string>([thread.id, ...getSidebarAncestorIds(map, thread.id)]);
      return selectSameWorktreeThreads(excluded, presentedLocation(), map.values());
    });

    const appendVisualDraft = (
      targetThreadId: string | null | undefined,
      text: string,
      beforeAppend: () => void,
    ) => {
      if (!targetThreadId) return false;
      if (draftPresented() || stage.holding()) return false;
      if (presentedId() !== targetThreadId || daemon.selectedId() !== targetThreadId) return false;
      const thread = presentedReadyThread();
      if (!thread || thread.id !== targetThreadId || Boolean(thread.archivedAt)) return false;
      if (!composerScope().connected() || composerScope().offlineNotice()) return false;

      const current = composer();
      if (!current?.canAppendDraft(targetThreadId, text)) return false;
      beforeAppend();
      return current.appendDraft(targetThreadId, text);
    };
    return {
      mountStage: () => {
        setMountedRouter(navigation);
        return () => setMountedRouter(null);
      },
      navigation,
      attention,
      newThread,
      threadActivity,
      harnessSubagents,
      peek,
      peekScope,
      swarmScope,
      threadLookup,
      locationGit,
      readyThread,
      readyThreadId,
      selectedThread,
      currentLocation,
      hostOffline: selected.hostOffline,
      threadScope,
      stage,
      draftPresented,
      presentedId,
      presentedThread,
      presentedReadyThread,
      presentedPending,
      presentedProjectLabel,
      presentedScope,
      presentedNode,
      presentedReturnTarget,
      returnTarget,
      composerScope,
      harnessBlocked,
      worktreeSetup,
      worktreeName: worktreeSetupName,
      worktreeHostId,
      rightSidebar,
      hasRightSidebarContent,
      sameWorktreeThreads,
      openSubagent,
      selectSubagentThread,
      workingThreadIds,
      waitingThreadIds,
      unreadThreadIds,
      threadActions: threadActions.handlers,
      registerSidebarFlip: threadActions.registerSidebarFlip,
      stopThread: controls.stopThread,
      toggleDictation: controls.toggleDictation,
      appendVisualDraft,
    };
  }
  return { newThread, readyThread, readyThreadId, harnessBlocked, stageView, present };
}
