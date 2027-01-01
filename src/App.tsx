import type { RenAgent } from "@ren/client";
import {
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  isDisposed,
  onCleanup,
  onSettled,
  runWithOwner,
  untrack,
  type ParentProps,
  Show,
} from "solid-js";
import { resolveThreadLocation } from "./lib/locations/location";
import { selectSameWorktreeThreads } from "./lib/threads/activeWork";
import { formatDocumentTitle, isTurnActive, threadDisplayName } from "./lib/daemon/threads";
import {
  asHostId,
  type HostId,
  PrimaryHostContext,
  hostIdFromKey,
  worktreeSetupHostId,
} from "./lib/daemon/hostRef";
import { preloadSoon } from "./lib/idle";
import { t } from "./lib/i18n/runtime";
import { bindCacheDecay } from "./lib/media/cacheDecay";
import { trimRemoteImageCache } from "./lib/media/remoteMedia";
import { trimLocationDiffCache } from "./lib/git/locationDiff";
import { trimMarkdownCache } from "./lib/timeline/markdown";
import { pinVisual, trimVisualCache } from "./lib/visuals/visualCache";
import { LOCAL_FILE_ORIGIN, trimPreviewCache, type FileOrigin } from "./lib/media/filePreview";
import { createHostScope, createOfflineHost } from "./lib/harnesses/hostScope";
import { modalLayers, popoverOpener, topModalPanel } from "./lib/interaction/overlay";
import { announcePolite } from "./lib/interaction/liveAnnouncement";
import {
  focusablesInScope,
  isFocusableTarget,
  queryComposerInput,
} from "./lib/interaction/focusHandoff";
import { copyText } from "./lib/platform/clipboard";
import { bindThreadLinks, setThreadLinkHandler } from "./lib/threads/threadLinks";
import { createThreadLookup, createThreadPeek } from "./lib/threads/threadPeek";
import { createAppBoot } from "./lib/daemon/appBoot";
import { BootBarrierContext, createBootBarrier } from "./lib/bootBarrier";
import { createConnectionLifecycle } from "./lib/daemon/connectionLifecycle";
import { RIGHT_SIDEBAR_MIN, LEFT_MAX, resolveTopBar } from "./lib/shell/layout";
import { createReturnTarget } from "./lib/threads/returnTarget";
import { focusOpenedThread } from "./lib/threads/mainFocus";
import { findAdjacentSubagentTarget } from "./lib/threads/subagentTree";
import { readThreadRoute } from "./lib/threads/router";
import { createNewThreadStore } from "./lib/threads/newThreadStore";
import { resolveDraftDetails } from "./lib/locations/newThreadSidebar";
import { primaryHostConfigStore } from "./lib/daemon/hostConfigStore";
import { createPromptPredictionsStore } from "./lib/settings/promptPredictionsStore";
import { createConnectionConfigSync } from "./lib/settings/connectionConfig";
import { createSkillCache } from "./lib/composer/skills";
import { createOptimisticStore } from "./lib/composer/optimistic";
import { createAppDaemon } from "./lib/shell/appDaemon";
import { createAppUpdateLifecycle } from "./lib/shell/appUpdateLifecycle";
import { createUsageStore } from "./lib/usage/usageStore";
import {
  createAntigravityKeyStore,
  createClaudeKeyStore,
  type ApiKeyStoreOptions,
} from "./lib/usage/apiKeyStore";
import { harnessesMissing } from "./lib/composer/firstRun";
import { canDictate } from "./lib/voice/dictationAudio";
import { dictationAvailable } from "./lib/voice/hostDictation";
import { getVoiceConfigStore } from "./lib/voice/voiceConfigStore";
import { getSidebarAncestorIds, type SidebarNode } from "./lib/sidebar/sidebar";
import { actionFailure, reportActionFailure } from "./lib/actionFailure";
import { createSidebarStore } from "./lib/sidebar/sidebarStore";
import { createRightSidebarState } from "./lib/threads/rightSidebarState";
import { MessageFileReaderContext } from "./lib/timeline/timeline";
import { createStageSwitch, type StageSwitch } from "./lib/timeline/stageSwitch";
import { createThreadActivityStore, createThreadRelations } from "./lib/threads/threadActivity";
import {
  ForkLocationContext,
  createThreadActionState,
  createThreadRefresh,
  describeBackgroundActionError,
} from "./lib/threads/threadActions";
import {
  cachedPage,
  trackCachedTimelineFreshness,
  reconcileCachedTimelines,
} from "./lib/timeline/timelineCache";
import { areTimelineRowsWarm } from "./components/timeline/timelinePreload";
import { createWorktreeSetupStore } from "./lib/locations/worktreeSetup";
import { createHarnessSubagentStore, isSameIdSet } from "./lib/threads/harnessSubagents";
import { createShellLayout } from "./lib/shell/shellLayout";
import { createSelectedThread } from "./lib/threads/selectedThread";
import { createThreadNavigation } from "./lib/threads/threadNavigation";
import { createThreadAttention } from "./lib/threads/threadAttention";
import { createLocationGitStore } from "./lib/git/locationGitStore";
import { createThreadDialogs } from "./lib/threads/threadDialogs";
import {
  createAppNotices,
  createInlineNotice,
  parseNoticeModalScope,
  resolveForegroundOfflineSource,
  type NoticeModalScope,
  type OfflineHostNotice,
} from "./lib/shell/appNotices";
import { isHostSettingsTab } from "./lib/settings/settingsTabs";
import { createTopOverlayStack } from "./lib/timeline/timelineEffects";
import { createAppOverlayStore } from "./lib/shell/appOverlays";
import { createAppShortcuts } from "./lib/shell/appShortcuts";
import { createContentClickHandler } from "./lib/shell/contentClicks";
import { createThreadActionHandlers } from "./lib/threads/threadActionHandlers";
import { requestArchiveConfirm } from "./lib/threads/archiveConfirm";
import { runningThreadArchiveRequest } from "./lib/threads/archiveWarnings";
import { createThreadLinkRouting } from "./lib/threads/threadLinkRouting";
import { createInstructionsApi } from "./lib/settings/instructionsApi";
import { createInstructionsStore, InstructionsContext } from "./lib/settings/instructionsStore";
import {
  createHarnessCatalogSync,
  createSettingsController,
} from "./lib/settings/settingsController";
import { LeftSidebar } from "./components/sidebar/LeftSidebar";
import { PaneResizer } from "./components/sidebar/PaneResizer";
import { HostLabelContext } from "./components/ui/HostTag";
import { AppContext, type AppContextValue } from "./components/AppContext";
import { AppMainStage, type AppMainStageHandle } from "./components/AppMainStage";
import { AppOverlays } from "./components/AppOverlays";
import { createOutOfQuotaTail } from "./components/timeline/OutOfQuotaTail";
import {
  preloadRightSidebar,
  RightSidebarPanel,
} from "./components/rightSidebar/RightSidebarPanel";
import { TopChrome } from "./components/topBar/TopChrome";
import {
  sanitizeVisualDraftText,
  setVisualDialogHandler,
  setVisualDraftHandler,
  type VisualDraftRequest,
} from "./lib/visuals/visualInteract";
import { guardFileDrops } from "./lib/composer/fileDrop";
import { SwarmContext, createSwarmStore } from "./lib/swarm/swarmStore";
import { WorkflowContext } from "./lib/workflows/workflowContext";
import { createWorkflowStore } from "./lib/workflows/workflowStore";
import { HostConnectionContext } from "./lib/daemon/hostConnectivity";
import { createFleetUpdates } from "./lib/daemon/fleetUpdates";
import { createPluginHosts } from "./lib/daemon/pluginHosts";
import { PrWatchContext } from "./lib/prWatch/prWatchContext";
import {
  InvokedSubagentContext,
  invokedSubagentsForStage,
} from "./lib/threads/invokedSubagentContext";
import type { PrWatchStore } from "./lib/prWatch/prWatchStore";
import styles from "./App.module.css";

export default function App() {
  const [mainStage, setMainStage] = createSignal<AppMainStageHandle | null>(null);
  const overlays = createAppOverlayStore();
  const [readyTimelineThreadId, setReadyTimelineThreadId] = createSignal<string | null>(null);
  preloadSoon(preloadRightSidebar);
  const [timelineRefresh, setTimelineRefresh] = createSignal<{ threadId: string } | null>(null);
  const [divergedIds, setDivergedIds] = createSignal<ReadonlySet<string>>(new Set());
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
  const daemon = createAppDaemon({
    reconcileSelectedId: (currentId) => navigation.reconcileSelectedId(currentId),
    canAutoClearAttention: (thread) => attention.canAutoClearNow(thread),
    onThreadsListed: reconcileCachedTimelines,
  });
  trackCachedTimelineFreshness({
    threads: daemon.threads,
    connState: daemon.connState,
  });
  const primaryAdmin = createMemo(() => daemon.getClientForHost(null)?.admin ?? null);
  const sidebar = createSidebarStore(primaryAdmin, daemon.hostPool.connectedChannels);
  const harnessCatalog = createHarnessCatalogSync(daemon);
  const usage = createUsageStore({
    getClient: () => daemon.getClientForHost(null),
    clientEpoch: daemon.clientEpoch,
    connState: daemon.connState,
    getPeers: () =>
      daemon.hostPool.connectedChannels().map((channel) => ({
        serverId: channel.hostId,
        hostLabel: daemon.hostPool.hostLabelFor(channel.hostId),
        client: channel.client,
      })),
    peerEpoch: daemon.hostPool.peerEpoch,
    isPeerExpected: daemon.hostPool.isPeerExpected,
  });
  const optimistic = createOptimisticStore(daemon.threads);
  const promptPredictions = createPromptPredictionsStore(primaryAdmin);
  const skillCache = createSkillCache(daemon.threadCache, daemon.primaryHostId);
  const peek = createThreadPeek();
  const harnessSubagents = createHarnessSubagentStore({
    client: daemon.getClient,
    clientEpoch: () => daemon.clientEpoch() + daemon.hostPool.peerEpoch(),
    connState: daemon.connState,
    threads: daemon.threads,
    activeThreadId: () => activityThreadId(),
    extraThreadId: () => peek.threadId(),
    reconnect: () => void daemon.connect(),
  });
  const primaryHostId = createMemo(daemon.primaryHostId);
  const hostConnected = (id: HostId | null) =>
    daemon.connState() === "connected" && (!id || daemon.getClientForHost(id) !== null);
  const forkLocation = (thread: RenAgent) => {
    const hostId = hostIdFromKey(thread.id);
    const location = daemon.locations().find((entry) => entry.id === thread.workspaceId);
    return {
      worktree: location?.workspaceKind === "worktree",
      host: hostId ? daemon.hostPool.hostLabelFor(hostId) : null,
    };
  };
  const HostProvider = (props: ParentProps) => (
    <PrimaryHostContext value={primaryHostId}>
      <HostLabelContext value={daemon.hostPool.hostLabelFor}>
        <HostConnectionContext value={hostConnected}>
          <SwarmContext value={swarms}>
            <WorkflowContext value={workflowContext}>
              <ForkLocationContext value={forkLocation}>{props.children}</ForkLocationContext>
            </WorkflowContext>
          </SwarmContext>
        </HostConnectionContext>
      </HostLabelContext>
    </PrimaryHostContext>
  );
  const messageFileReader = (hostId: string | null) =>
    daemon.connState() === "connected" ? (daemon.getClientForHost(hostId)?.readFile ?? null) : null;
  const pluginHosts = createPluginHosts(daemon, primaryHostId);
  const swarms = createSwarmStore(pluginHosts, daemon.threads);
  const workflows = createWorkflowStore(pluginHosts);
  const [workflowTarget, setWorkflowTarget] = createSignal<{ thread: string; id: string } | null>(
    null,
  );
  const [prWatch, setPrWatch] = createSignal<PrWatchStore | null>(null);
  const prWatchOwner = getOwner();
  onSettled(() => {
    void Promise.all([
      import("./lib/prWatch/prWatchStore"),
      import("./components/rightSidebar/PrWatchBackgroundRows"),
    ])
      .then(([{ createPrWatchStore }]) => {
        if (prWatchOwner && !isDisposed(prWatchOwner))
          setPrWatch(runWithOwner(prWatchOwner, () => createPrWatchStore(pluginHosts)));
      })
      .catch(() => {});
  });
  let stageSwitch: StageSwitch | null = null;
  const route = readThreadRoute(window.location.search, window.history.state);
  const newThread = createNewThreadStore({
    initiallyOpen: route.isDraft || (!route.threadId && !untrack(daemon.selectedId)),
    daemon,
    sidebar,
    optimistic,
    harnessCatalog: harnessCatalog.catalog,
    harnessesSettled: harnessCatalog.loaded,
    locationsSettled: () => daemon.initialLoaded(),
    draftPresented: () => stageSwitch?.presented().kind === "draft",
    onLaunch: () => mainStage()?.armLaunch(),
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
  const navigation = createThreadNavigation({
    daemon,
    sidebar,
    newThread,
    workingThreadIds,
    waitingThreadIds,
    hasBooted: (): boolean => boot.hasBooted(),
    markThreadRead: (id) => attention.markThreadRead(id),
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

  const timelineNotice = createMemo(() => mainStage()?.hasTimelineNotice() ?? false);

  const selected = createSelectedThread({ daemon, newThread });
  const bootBarrier = createBootBarrier(overlays.splashMounted, [
    {
      id: "harness-catalog",
      ready: () => {
        const inDraft = newThread.newThreadOpen();
        const activeRemoteHost = inDraft ? newThread.newThreadHostId() : selected.remoteHostId();
        if (activeRemoteHost) {
          const online = inDraft ? newThread.draftHostOnline() : threadClient() !== null;
          return !online || (inDraft ? newThread.hostScope : presentedScope).remoteCatalogLoaded();
        }
        return harnessCatalog.loaded();
      },
    },
    {
      id: "hosts",
      ready: () =>
        daemon.hostPool.loaded() &&
        (!layout.leftSidebarVisible() ||
          daemon.hostPool
            .onlinePeers()
            .every((host) => !daemon.hostPool.peerSnapshot(host).waitForNavigation)),
    },
    {
      id: "instructions",
      ready: () => {
        const status = instructions.status();
        return status === "ready" || status === "error";
      },
    },
    {
      id: "host-config",
      ready: () => {
        if (!daemon.getClientForHost(null)) return true;
        const store = primaryHostConfigStore();
        return Boolean(store && (store.loaded() || store.error()));
      },
    },
    {
      id: "voice",
      ready: () => !canDictate() || getVoiceConfigStore().loaded(),
    },
    {
      id: "draft-stage",
      ready: () =>
        !newThread.newThreadOpen() ||
        (newThread.defaultProjectSettled() &&
          bootBarrier.has("composer") &&
          bootBarrier.has("new-thread-stage")),
    },
    {
      id: "right-sidebar",
      ready: () =>
        !layout.rightSidebarSlot() ||
        !hasRightSidebarContent() ||
        bootBarrier.has("right-sidebar-activity"),
    },
  ]);
  const boot = createAppBoot({
    daemon,
    sidebarSettled: () => sidebar.initialSettled() && navigation.routerSettled(),
    readyTimelineThreadId: () =>
      selected.hostOffline() ? daemon.selectedId() : readyTimelineThreadId(),
    inDraft: newThread.newThreadOpen,
    stageSettled: bootBarrier.settled,
    splashMounted: overlays.splashMounted,
  });
  const { hasBooted } = boot;
  const selectedThread = selected.thread;
  const currentLocation = selected.location;
  const threadClient = createMemo(() => daemon.getClientForThread(daemon.selectedId()));
  const threadScope = createHostScope({
    daemon,
    hostId: selected.remoteHostId,
    client: threadClient,
    primaryCatalog: harnessCatalog.catalog,
  });
  const readyThread = createMemo(() =>
    newThread.newThreadOpen() || newThread.selectedPending() ? null : selectedThread(),
  );
  const readyThreadId = createMemo(() => readyThread()?.id);
  const activityThreadId = () => readyThreadId() ?? null;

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
    return mainStage()?.draftOptionsSettled() ?? true;
  });

  const stage = createStageSwitch({
    newThreadOpen: newThread.newThreadOpen,
    selectedId: daemon.selectedId,
    isPending: (id) => newThread.pendingThreadIds().has(id),
    sentThreadId: newThread.sentThreadId,
    hasBooted: () => !overlays.splashMounted(),
    reachable: () => threadClient() !== null,
    turnActive: () => isTurnActive(selectedThread()?.status),
    settled: () => rightSidebarState.settled(),
    isCachedReady: (threadId, page) =>
      areTimelineRowsWarm(cachedPage(page).visible, threadId, {
        swarmPending: swarms.pending,
        workflowPending: workflows.pending,
        prWatchPending: (hostId) => prWatch()?.pending(hostId) ?? true,
      }),
    draftReady,
  });
  stageSwitch = stage;
  const draftPresented = createMemo(() => stage.presented().kind === "draft");
  const presentedId = createMemo(() => stage.presented().threadId);
  const presentedSelection = createSelectedThread({
    daemon: { selectedId: presentedId, connState: daemon.connState, hostPool: daemon.hostPool },
    newThread: { ...newThread, newThreadOpen: draftPresented },
  });
  const presentedThread = stage.createRetained(presentedSelection.thread);
  const presentedLocation = stage.createRetained(presentedSelection.location);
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
  const presentedScope = createHostScope({
    daemon,
    hostId: presentedSelection.remoteHostId,
    client: presentedClient,
    primaryCatalog: harnessCatalog.catalog,
  });
  const composerScope = createMemo(() => (draftPresented() ? newThread.hostScope : presentedScope));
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
        harnessCount: composerScope().catalog().length,
      })
    );
  });
  const layout = createShellLayout({
    hasBooted,
    hasThread: () => Boolean(readyThread()),
    hasDraft: () =>
      newThread.newThreadOpen()
        ? !harnessBlocked() &&
          resolveDraftDetails(
            newThread.location(),
            newThread.catalog(),
            newThread.worktreeOptions(),
          ) !== null
        : newThread.selectedPending()?.phase !== "failed" &&
          Boolean(newThread.selectedPending()?.input.details),
    hasEmptyDraft: () => newThread.newThreadOpen() && !harnessBlocked(),
    readyThreadId,
  });

  createEffect(
    () => formatDocumentTitle(selectedThread(), newThread.newThreadOpen()),
    (title) => {
      document.title = title;
    },
  );

  const threadActivity = createThreadActivityStore({
    client: threadScope.client,
    clientEpoch: threadScope.epoch,
    threadId: activityThreadId,
    node: () => navigation.selectedNode(),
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
  const instructions = createInstructionsStore({
    api: createInstructionsApi(() => daemon.getClientForHost(null)?.admin ?? null),
    hostConfig: primaryHostConfigStore,
    open: (page, opener, byKeyboard) =>
      settings.openSettings(
        { tab: "instructions", page },
        (opener ? popoverOpener(opener) : undefined) ?? opener ?? null,
        undefined,
        byKeyboard,
      ),
  });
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
  const rightSidebarState = createRightSidebarState({
    stage,
    thread: readyThread,
    shown: () => layout.rightSidebarVisible() || layout.rightSidebarSlot(),
    locationGit,
    activity: threadActivity,
    relations: presentedRelations,
    instructions,
    prWatch,
    worktreeSetup: targetWorktreeSetup,
  });
  const { rightSidebar } = rightSidebarState;
  const worktreeSetup = rightSidebar.worktreeSetup ?? targetWorktreeSetup;
  createEffect(
    worktreeSetup.worktreeId,
    () => {
      overlays.closeWorktreeSetup();
    },
    { defer: true },
  );
  const worktreeSetupName = createMemo(() => rightSidebar.view.location()?.pathLabel ?? null);
  const worktreeHostId = createMemo(() =>
    worktreeSetupHostId(rightSidebar.host(), presentedReadyThread()?.id, rightSidebar.remote()),
  );
  const threadDialogs = createThreadDialogs({
    daemon,
    newThread,
    readyThread,
    readyThreadId,
    threadLocation: locationGit.threadLocation,
    onVerifySignIn: (page, hostId) =>
      settings.openSettings({ tab: "harnesses", page }, null, hostId),
  });
  const threadLookup = createThreadLookup(
    async (threadId) => {
      const client = daemon.getClient();
      if (!client) throw new Error(t("errors.common.notConnected"));
      return (await client.fetchAgent({ agentId: threadId }))?.agent ?? null;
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
  const peekScope = createHostScope({
    daemon,
    hostId: peekHostId,
    client: peekClient,
    primaryCatalog: harnessCatalog.catalog,
  });
  const openUnifiedSubagent = (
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
  const attention = createThreadAttention({
    doc: document,
    win: window,
    hasBooted,
    selectedId: daemon.selectedId,
    selectedThread,
    newThreadOpen: newThread.newThreadOpen,
    readyTimelineThreadId,
    timelineAtBottom: () => mainStage()?.timelineAtBottom() ?? false,
    clearThreadAttention: daemon.clearThreadAttention,
    sidebar,
    peek: () => peek.presence(topModalPanel),
    peekThread,
  });
  const settings = createSettingsController({
    daemon,
    sidebar,
    harnessCatalog: harnessCatalog.catalog,
    refreshCatalog: harnessCatalog.refresh,
    currentLocation,
    canOpenThread: navigation.isSelectable,
    openThread: (id) => navigation.selectThread(id, true),
    beforeOpen: () => {
      locationGit.closeForSettings();
      threadDialogs.closeForSettings();
      layout.closeMobileLeftSidebar();
    },
    isMobile: layout.isMobile,
  });

  const openQuickSwitcher = (byKeyboard: boolean) => {
    layout.closeMobileLeftSidebar();
    overlays.setQuickSwitcherOpen(true, byKeyboard);
  };

  const openTerminals = (returnFocusEl: HTMLElement, byKeyboard = false) => {
    layout.closeMobileLeftSidebar();
    threadDialogs.openTerminal(null, returnFocusEl, byKeyboard);
  };

  const openSettings = (returnFocusEl: HTMLElement, byKeyboard = false) =>
    settings.openSettings(null, returnFocusEl, undefined, byKeyboard);

  const findInThread = (byKeyboard = false) => mainStage()?.findInThread(byKeyboard);

  const hasRightSidebarContent = createMemo(
    () => Boolean(presentedReadyThread()) || rightSidebar.draft() !== null,
  );

  const topBar = createMemo(
    () =>
      resolveTopBar({
        isMobile: layout.isMobile(),
        leftSidebarVisible: layout.leftSidebarVisible(),
        rightSidebarSlot: layout.rightSidebarSlot(),
        hasThread: presentedPending()?.phase !== "failed" && Boolean(presentedThread()),
        isSubagent: Boolean(presentedNode()?.parentId),
        hasReturn: Boolean(presentedReturnTarget()),
      }),
    {
      equals: (a, b) =>
        a === b ||
        (a !== null && b !== null && a.start === b.start && a.title === b.title && a.end === b.end),
    },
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

  const updates = createAppUpdateLifecycle({
    fleet: createFleetUpdates(pluginHosts),
    current: __REN_BUNDLE_MANIFEST__,
    version: __REN_VERSION__,
    whatsNew: __REN_WHATS_NEW_META__,
    hasBooted,
    autoCheck: !import.meta.env.DEV,
    connState: daemon.connState,
    layout,
    overlays,
    settings,
  });

  const [peekOfflinePane, setPeekOfflinePane] = createSignal(false);
  createEffect(
    () => peek.open(),
    (open) => {
      if (!open) setPeekOfflinePane(false);
    },
  );
  const [gitOfflinePane, setGitOfflinePane] = createSignal(false);
  createEffect(
    () => locationGit.changesView() !== null,
    (open) => {
      if (!open) setGitOfflinePane(false);
    },
  );
  const [swarmGitOfflinePane, setSwarmGitOfflinePane] = createSignal(false);
  createEffect(
    () => swarms.gitTarget() !== null,
    (open) => {
      if (!open) setSwarmGitOfflinePane(false);
    },
  );
  const topOverlays = createTopOverlayStack();
  const scopeOfflineNotice = (
    scope: Pick<
      ReturnType<typeof createHostScope>,
      "offlineNotice" | "offlineBusy" | "offlineConnecting"
    >,
  ): OfflineHostNotice | null => {
    const message = scope.offlineNotice();
    return message
      ? { message, busy: scope.offlineBusy(), connecting: scope.offlineConnecting() }
      : null;
  };
  const stageOfflineHost = createMemo<OfflineHostNotice | null>(() => {
    if (!draftPresented() && mainStage()?.offlinePaneOpen()) return null;
    return scopeOfflineNotice(composerScope());
  });
  const hasModal = createMemo(() => modalLayers().length > 0);
  const topModalScope = createMemo<NoticeModalScope | null>(() => {
    const layer = modalLayers().at(-1);
    if (!layer) return null;
    return parseNoticeModalScope(layer.panel?.()?.dataset.noticeScope);
  });
  const mobileDrawerOpen = createMemo(() => layout.isMobile() && layout.mobileLeftSidebarOpen());
  const activeOfflineSource = createMemo(() => {
    const swarmTarget = swarms.target();
    const swarmGitTarget = swarms.gitTarget();
    const heartbeatTarget = overlays.heartbeat();
    return resolveForegroundOfflineSource<HostId>({
      topModalScope: topModalScope() ?? (mobileDrawerOpen() ? "neutral" : null),
      settingsHostTab: isHostSettingsTab(settings.tab()),
      settingsNotice: () => scopeOfflineNotice(settings.scope),
      peekOfflinePane: peekOfflinePane(),
      peekNotice: () => scopeOfflineNotice(peekScope),
      terminalHostId: () => hostIdFromKey(threadDialogs.terminals.activeId()),
      gitOfflinePane: gitOfflinePane(),
      gitHostId: () => {
        const id = locationGit.locationDiff.hostId();
        return id ? asHostId(id) : null;
      },
      swarmGitOfflinePane: swarmGitOfflinePane(),
      swarmGitHostId: () => swarmGitTarget?.hostId ?? null,
      swarmHostId: () => swarmTarget?.hostId ?? null,
      heartbeatHostId: () => (heartbeatTarget ? hostIdFromKey(heartbeatTarget.threadId) : null),
      worktreeSetupHostId: () => worktreeHostId() ?? null,
      stageNotice: stageOfflineHost,
    });
  });
  const modalOfflineHost = createOfflineHost(daemon, () => {
    const source = activeOfflineSource();
    return source.kind === "host" ? source.hostId : null;
  });
  const activeOfflineHost = createMemo<OfflineHostNotice | null>(() => {
    const source = activeOfflineSource();
    if (source.kind === "none") return null;
    if (source.kind === "notice") return source.notice;
    const presentation = modalOfflineHost.presentation();
    return presentation
      ? {
          message: presentation.message,
          busy: presentation.kind !== "offline",
          connecting: presentation.kind === "connecting",
        }
      : null;
  });
  const notices = createAppNotices({
    hasBooted,
    connState: daemon.connState,
    error: daemon.error,
    connect: () => void daemon.connect(),
    reload: () => window.location.reload(),
    offlineNotice: activeOfflineHost,
    timelineNotice,
    actionFailure,
  });
  const suppressQuietConnection = createMemo(() => topModalScope() === "peek" && peekOfflinePane());
  const inlineNotice = createInlineNotice({
    isMobile: () => layout.isMobile(),
    hasBarTitle: () => topBar()?.title ?? false,
    hasReturn: () => presentedReturnTarget() !== null,
    drawerForeground: () => mobileDrawerOpen() && !hasModal(),
    connection: notices.connection.value,
    offline: notices.offline.value,
  });
  const noticeBelowBar = createMemo(() => {
    const bar = topBar();
    if (!bar) return false;
    return bar.title || ((bar.start || bar.end) && layout.widthBesideLeftSidebar() < 820);
  });
  const stageSearchOpen = createMemo(() => mainStage()?.searchOpen() ?? false);
  const stageHasStatusNotice = createMemo(
    () =>
      notices.connection.value() !== null ||
      notices.failure.value() !== null ||
      stageOfflineHost() !== null,
  );
  const onOpenHosts = (opener: HTMLElement) => {
    const scope = topModalScope();
    const target =
      scope === "terminals"
        ? (threadDialogs.terminalReturnFocus() ?? opener)
        : scope === "git"
          ? (locationGit.changesReturnFocus() ?? opener)
          : opener;
    settings.openSettings("hosts", target);
  };

  const threadListVisible = createMemo(
    () =>
      layout.leftSidebarVisible() &&
      !settings.open() &&
      !overlays.whatsNewOpen() &&
      locationGit.changesView() === null &&
      !threadDialogs.terminals.isOpen(),
  );

  const setDiverged = (threadId: string, diverged: boolean) =>
    setDivergedIds((prev) => {
      if (prev.has(threadId) === diverged) return prev;
      const next = new Set(prev);
      if (diverged) next.add(threadId);
      else next.delete(threadId);
      return next;
    });

  createEffect(daemon.selectedId, (_selected, previous) => {
    if (previous) setDiverged(previous, false);
  });

  const threadRefresh = createThreadRefresh({
    refreshThread: daemon.refreshThread,
    setDiverged,
    refreshTimeline: (threadId) => setTimelineRefresh({ threadId }),
  });

  const primaryUsageReports = usage.primaryReports;
  const apiKeyStoreOptions: ApiKeyStoreOptions = {
    client: daemon.getClient,
    connected: () => daemon.connState() === "connected",
    listThreads: daemon.listAllThreads,
    threads: daemon.primaryThreads,
    reports: primaryUsageReports,
    refreshThread: threadRefresh.restartOnCredential,
    updateThreadLabels: daemon.updateThreadLabels,
    refreshUsage: usage.refreshReport,
    sendText: (threadId, text) =>
      mainStage()?.sendText(threadId, text) ??
      Promise.reject(new Error(t("chrome.errors.notConnected"))),
  };
  const apiKeys = {
    antigravity: createAntigravityKeyStore(apiKeyStoreOptions),
    claude: createClaudeKeyStore(apiKeyStoreOptions),
  };
  const outOfQuotaTail = createOutOfQuotaTail({
    threads: daemon.primaryThreads,
    store: apiKeys.antigravity,
    claudeStore: apiKeys.claude,
    reports: primaryUsageReports,
    connected: () => daemon.connState() === "connected",
  });

  onSettled(() => guardFileDrops(window));
  createEffect(overlays.visualDialog, (target) => (target ? pinVisual(target) : undefined));
  onSettled(() =>
    bindCacheDecay(() => {
      trimRemoteImageCache();
      trimPreviewCache();
      trimLocationDiffCache();
      trimMarkdownCache();
      trimVisualCache();
    }),
  );

  createAppShortcuts({
    hasBooted,
    isMobile: layout.isMobile,
    mobileLeftSidebarOpen: layout.mobileLeftSidebarOpen,
    closeMobileLeftSidebar: layout.closeMobileLeftSidebar,
    quickSwitcherOpen: overlays.quickSwitcherOpen,
    setQuickSwitcherOpen: overlays.setQuickSwitcherOpen,
    newThreadOpen: newThread.newThreadOpen,
    draftHasContent: newThread.hasContent,
    canCloseDraft: navigation.canCloseDraft,
    closeDraft: newThread.closeDraft,
    readyThread,
    failedPendingThreadId: () => {
      if (newThread.newThreadOpen()) return null;
      const pending = newThread.selectedPending();
      return pending?.phase === "failed" ? pending.threadId : null;
    },
    holding: stage.holding,
    afterSwitch: stage.afterSwitch,
    connected: () => daemon.connState() === "connected" && threadClient() !== null,
    stopThread: (id) => void mainStage()?.stopThread(id),
    archiveThread: (id) => threadActions.handlers.runPower(id, "archive"),
    dismissFailedThread: (id) => threadActions.handlers.dismissFailed(id),
    confirmArchiveRunningThread: (thread, returnFocus) => {
      if (threadActions.handlers.powerState(thread.id)?.pending) return Promise.resolve(false);
      return requestArchiveConfirm(
        runningThreadArchiveRequest({
          name: threadDisplayName(thread),
          archive: () => threadActions.handlers.runPower(thread.id, "archive"),
          returnFocus,
        }),
      );
    },
    findInThread: () => findInThread(true),
    canDictate: dictationAvailable,
    toggleDictation: () => mainStage()?.toggleDictation(),
    mainEl: layout.main,
    sidebarEl: layout.aside,
    runWhenMainInteractive: layout.runWhenMainInteractive,
    focusDraftComposer: newThread.focusComposer,
    terminalOpen: threadDialogs.terminals.isOpen,
    isTerminalTopModal: () =>
      threadDialogs.terminals.isOpen() &&
      Boolean(topModalPanel()?.hasAttribute("data-terminal-dialog")),
    closeTerminal: threadDialogs.closeTerminal,
    openTerminal: (byKeyboard) => threadDialogs.openTerminal(null, null, byKeyboard),
    newThread: () => navigation.openNewThread(),
    toggleRightSidebar: () => layout.toggleRightSidebar("shortcut"),
    toggleLeftSidebar: () => layout.toggleLeftSidebar("shortcut"),
    isSettingsTopModal: () =>
      settings.open() && Boolean(topModalPanel()?.hasAttribute("data-settings-dialog")),
    isSubagentPeekTopModal: () => {
      const top = peek.entry();
      return Boolean(top?.kind === "harness" && peek.panel() && topModalPanel() === peek.panel());
    },
    toggleSettings: settings.toggle,
    nextAttentionThreadId: navigation.nextAttentionThreadId,
    adjacentThreadId: navigation.adjacentThreadId,
    stepSubagent: (direction) => {
      const top = peek.entry();
      const currentHarness =
        top?.kind === "harness"
          ? { parentThreadId: top.parentThreadId, subagentId: top.subagentId }
          : null;
      const target = findAdjacentSubagentTarget(
        navigation.sidebarNodeMap(),
        navigation.routeThreadId(),
        currentHarness,
        harnessSubagents.forThread,
        direction,
      );
      if (!target) return;
      if (target.kind === "harness") {
        peek.stepHarness(target.parentThreadId, target.subagentId, true);
        return;
      }
      if (peek.open()) peek.close();
      if (target.threadId !== navigation.routeThreadId()) {
        navigation.selectThread(target.threadId);
      }
    },
    selectThread: (id) => navigation.selectThread(id),
  });

  createConnectionConfigSync({ daemon, instructions });

  createConnectionLifecycle({
    daemon,
    disposables: [usage, apiKeys.antigravity, apiKeys.claude, optimistic],
  });
  onSettled(() => {
    window.addEventListener("storage", newThread.handleStorageEvent);
    return () => window.removeEventListener("storage", newThread.handleStorageEvent);
  });

  const onContentClick = createContentClickHandler({
    stageHostId: () => composerScope().hostId(),
    openFilePreview: (target, byKeyboard) => overlays.openFilePreview(target, null, byKeyboard),
    openMediaViewer: overlays.openMediaViewer,
  });

  const openFiles = (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => {
    const remote = locationGit.remote();
    const remoteHostId = remote ? locationGit.hostId()?.trim() || null : null;
    const origin: FileOrigin = !remote
      ? LOCAL_FILE_ORIGIN
      : remoteHostId
        ? { kind: "remote", hostId: asHostId(remoteHostId) }
        : { kind: "unresolved", readHostId: null };
    overlays.openFilePreview(
      {
        path,
        line: null,
        endLine: null,
        origin,
        kind: "directory",
      },
      returnFocusEl,
      byKeyboard,
    );
  };

  const threadLinks = createThreadLinkRouting({
    daemon,
    navigation,
    visibleLocations: newThread.visibleLocations,
    peek,
    threadLookup,
    unreadThreadIds,
    primaryCatalog: harnessCatalog.catalog,
    loadedScopes: [peekScope, threadScope, newThread.hostScope],
    recordReturn: returnTarget.record,
    afterSwitch: stage.afterSwitch,
    closeSettings: () => {
      if (settings.open()) settings.close();
    },
  });
  const canAppendVisualDraft = (
    targetThreadId: string | null | undefined,
    text: string,
  ): targetThreadId is string => {
    if (!targetThreadId) return false;
    if (draftPresented() || stage.holding()) return false;
    if (presentedId() !== targetThreadId || daemon.selectedId() !== targetThreadId) return false;
    const thread = presentedReadyThread();
    if (!thread || thread.id !== targetThreadId || Boolean(thread.archivedAt)) return false;
    if (!composerScope().connected() || composerScope().offlineNotice()) return false;
    return mainStage()?.canAppendDraft(targetThreadId, text) ?? false;
  };

  const copyVisualDraftFallback = (text: string) => {
    void copyText(text).then(
      (copied) => {
        if (copied) {
          const label = t("common.actions.copied");
          announcePolite(label);
          overlays.showCopiedNotice(label);
        } else {
          reportActionFailure(t("timeline.row.couldNotCopy"));
        }
      },
      () => reportActionFailure(t("timeline.row.couldNotCopy")),
    );
  };

  const handleVisualDraft = (request: VisualDraftRequest) => {
    const text = sanitizeVisualDraftText(request.text);
    if (!text) return;
    if (canAppendVisualDraft(request.threadId, text)) {
      if (request.fromDialog) overlays.closeVisualDialog({ restoreFocus: false });
      if (mainStage()?.appendDraft(request.threadId, text)) return;
    }
    if (request.fromDialog) overlays.closeVisualDialog();
    copyVisualDraftFallback(text);
  };

  onCleanup(setThreadLinkHandler(threadLinks.linkHandler));
  onCleanup(setVisualDialogHandler(overlays.openVisualDialog));
  onSettled(() => {
    const unbind = bindThreadLinks(document);
    const reset = setVisualDraftHandler(handleVisualDraft);
    return () => {
      reset();
      unbind();
    };
  });

  const threadActions = createThreadActionHandlers({
    daemon,
    sidebar,
    newThread,
    actionState: threadActionState,
    forkThread: navigation.forkThread,
    reloadThread: threadRefresh.reload,
  });

  const skipToMain = (e: MouseEvent) => {
    e.preventDefault();
    if (layout.isMobile() && layout.mobileLeftSidebarOpen()) {
      layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    }
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      if (!main) return;
      const timeline = main.querySelector<HTMLElement>("[data-timeline-scroll]");
      const composer = queryComposerInput(main);
      const target = [timeline, composer, ...focusablesInScope(main), main].find((el) =>
        isFocusableTarget(el),
      );
      target?.focus({ preventScroll: true });
    });
  };

  const appContext: AppContextValue = {
    daemon,
    sidebar,
    layout,
    navigation,
    newThread,
    locationGit,
    worktreeSetup,
    worktreeName: worktreeSetupName,
    worktreeHostId,
    threadDialogs,
    settings,
    attention,
    overlays,
    notices,
    inlineNotice,
    hasModal,
    suppressQuietConnection,
    topOverlays,
    noticeBelowBar,
    stageSearchOpen,
    stageHasStatusNotice,
    setPeekOfflinePane,
    setGitOfflinePane,
    setSwarmGitOfflinePane,
    onOpenHosts,
    peek,
    peekScope,
    threadLookup,
    harnessSubagents,
    harnessCatalog,
    usage,
    apiKeys,
    skillCache,
    optimistic,
    promptPredictions,
    threadActivity,
    outOfQuotaTail,
    threadScope,
    presentedScope,
    composerScope,
    stage,
    rightSidebar,
    hasBooted,
    selectedThread,
    readyThread,
    readyThreadId,
    hostOffline: selected.hostOffline,
    draftPresented,
    presentedId,
    presentedThread,
    presentedReadyThread,
    presentedPending,
    presentedProjectLabel,
    presentedNode,
    presentedReturnTarget,
    harnessBlocked,
    hasRightSidebarContent,
    topBar,
    sameWorktreeThreads,
    collapsedUpdateDot: updates.collapsedUpdateDot,
    unreadThreadIds,
    workingThreadIds,
    waitingThreadIds,
    timelineRefresh,
    divergedIds,
    appUpdates: updates.appUpdates,
    whatsNew: __REN_WHATS_NEW_META__,
    onCheckForUpdates: () => updates.checkForUpdates(true),
    onShowUpdateInSidebar: updates.showUpdateInSidebar,
    onOpenWhatsNew: updates.openWhatsNew,
    onWhatsNewViewed: updates.markWhatsNewViewed,
    getWhatsNewReturnFocus: updates.whatsNewReturnFocus,
    bootPhase: boot.phase,
    splashError: boot.splashError,
    threadActions: threadActions.handlers,
    setDiverged,
    onReadyTimelineChange: setReadyTimelineThreadId,
    rightSidebarActions: {
      onOpenSubagent: openUnifiedSubagent,
      onSelectThread: selectSubagentThread,
      onPeekThread: peek.peek,
      onOpenGit: locationGit.openGit,
      onOpenFiles: openFiles,
      onOpenHeartbeat: overlays.openHeartbeat,
      onOpenSetup: overlays.openWorktreeSetup,
    },
    onOpenTerminals: openTerminals,
    onContentClick,
    summarizeThread: threadLinks.summarizeThread,
    onOpenPeekedThread: (id: string) => {
      if (swarms.target()) swarms.close();
      threadLinks.openThread(id);
    },
  };

  const workflowContext = {
    store: () => workflows,
    target: workflowTarget,
    clear: () => setWorkflowTarget(null),
    reveal(thread: string, id: string) {
      const show = () => {
        layout.openRightSidebar();
        setWorkflowTarget({ thread, id });
      };
      if (thread === presentedReadyThread()?.id && !peek.open()) show();
      else if (peek.threadId() === thread) threadLinks.openThread(thread, show);
    },
  };
  const invokedSubagents = {
    ...invokedSubagentsForStage(appContext),
    catalogForHost: threadLinks.catalogForHost,
  };

  return (
    <HostProvider>
      <InstructionsContext value={instructions}>
        <PrWatchContext value={prWatch}>
          <InvokedSubagentContext value={invokedSubagents}>
            <BootBarrierContext value={bootBarrier}>
              <AppContext value={appContext}>
                <div
                  ref={layout.refs.shell}
                  class={`${styles.shell} ${layout.draggingPane() ? styles.isDragging : ""}`}
                >
                  <a href="#main-content" tabindex={0} class={styles.skipLink} onClick={skipToMain}>
                    {t("chrome.app.skipToMainContent")}
                  </a>
                  <Show when={!layout.isMobile()}>
                    <TopChrome
                      layout={layout}
                      navigation={navigation}
                      rightSidebar={rightSidebar}
                      held={stage.holding()}
                      actions={appContext.rightSidebarActions}
                      newThreadOpen={draftPresented()}
                      hasDraft={newThread.hasContent()}
                      hasRightSidebarContent={hasRightSidebarContent()}
                      harnessBlocked={harnessBlocked()}
                      thread={presentedReadyThread()}
                      sameWorktreeThreads={sameWorktreeThreads()}
                      hasTerminals={threadDialogs.terminals.hasTerminals()}
                      updateDot={updates.collapsedUpdateDot()}
                      onOpenQuickSwitcher={openQuickSwitcher}
                      onOpenTerminals={openTerminals}
                      onClick={onContentClick}
                    />
                  </Show>
                  <div class={styles.titlebarDrag} aria-hidden="true" />
                  <Show when={layout.isMobile()}>
                    <div
                      ref={layout.refs.scrim}
                      class={styles.scrim}
                      data-state={layout.mobileLeftSidebarOpen() ? "open" : "closed"}
                      data-motion={layout.mobileLeftSidebarMotion()}
                      aria-hidden={layout.mobileLeftSidebarOpen() ? "false" : "true"}
                      onClick={() => layout.setMobileLeftSidebarOpen(false)}
                    />
                  </Show>

                  <LeftSidebar
                    layout={layout}
                    navigation={navigation}
                    daemon={daemon}
                    sidebar={sidebar}
                    newThread={newThread}
                    usage={usage}
                    appUpdates={updates.appUpdates}
                    updateFeedback={updates.manualUpdateCheck.feedback()}
                    postUpdateNotes={updates.postUpdateNotes()}
                    onCheckForUpdates={() => updates.checkForUpdates(false)}
                    onDismissUpdateError={updates.manualUpdateCheck.dismissError}
                    onOpenWhatsNew={updates.openWhatsNew}
                    onDismissWhatsNew={updates.dismissPostUpdate}
                    antigravityKeyView={apiKeys.antigravity.view()}
                    claudeKeyView={apiKeys.claude.view()}
                    reconnecting={hasBooted() && notices.reconnecting()}
                    suppressConnectionError={notices.connection.value() !== null}
                    listVisible={threadListVisible()}
                    searchActive={overlays.quickSwitcherOpen()}
                    findInThreadId={readyThread()?.id ?? null}
                    threadActions={threadActions.handlers}
                    onRegisterFlip={threadActions.registerSidebarFlip}
                    onFindInThread={findInThread}
                    onPeekThread={peek.peek}
                    onOpenQuickSwitcher={openQuickSwitcher}
                    onOpenSettings={openSettings}
                    onOpenHarness={(harnessId, opener, hostId) =>
                      settings.openSettings(
                        { tab: "harnesses", page: { harnessId } },
                        opener,
                        hostId,
                      )
                    }
                    onClick={onContentClick}
                  />

                  <Show when={layout.leftSidebarResizer()}>
                    <PaneResizer
                      side="left"
                      layout={layout}
                      min={layout.leftMin}
                      max={LEFT_MAX}
                      width={layout.leftSidebarWidth()}
                      onResizeBy={layout.resizeLeftBy}
                    />
                  </Show>

                  <MessageFileReaderContext value={messageFileReader}>
                    <AppMainStage handleRef={setMainStage} />
                  </MessageFileReaderContext>

                  <Show when={layout.rightSidebarPresent()}>
                    <>
                      <Show when={layout.rightSidebarResizer()}>
                        <PaneResizer
                          side="right"
                          layout={layout}
                          min={RIGHT_SIDEBAR_MIN}
                          max={layout.maxRightSidebarWidth()}
                          width={layout.effectiveRightSidebarWidth()}
                          onResizeBy={layout.resizeRightSidebarBy}
                        />
                      </Show>
                      <RightSidebarPanel
                        ref={layout.refs.rightAside}
                        thread={presentedReadyThread()}
                        rightSidebar={rightSidebar}
                        held={stage.holding()}
                        showEmpty={draftPresented()}
                        sameWorktreeThreads={sameWorktreeThreads()}
                        actions={appContext.rightSidebarActions}
                        glide={
                          layout.rightSidebarGliding()
                            ? layout.rightSidebarSlot()
                              ? "in"
                              : "out"
                            : undefined
                        }
                        onClick={onContentClick}
                      />
                    </>
                  </Show>
                </div>
                <MessageFileReaderContext value={messageFileReader}>
                  <AppOverlays />
                </MessageFileReaderContext>
              </AppContext>
            </BootBarrierContext>
          </InvokedSubagentContext>
        </PrWatchContext>
      </InstructionsContext>
    </HostProvider>
  );
}
