import {
  createEffect,
  createMemo,
  createSignal,
  ErrorBoundary,
  getOwner,
  lazy,
  Match,
  on,
  onCleanup,
  onMount,
  runWithOwner,
  Show,
  Suspense,
  Switch,
} from "solid-js";
import { resolveWaitingActivity, selectSameWorktreeThreads } from "./lib/threads/activeWork";
import { formatDocumentTitle, threadDisplayName } from "./lib/threads/threads";
import { PrimaryHostContext, hostIdFromKey } from "./lib/daemon/hostRef";
import { buildHostOptions, hostIdFromValue, hostValue } from "./lib/daemon/hostOptions";
import { createHostScope } from "./lib/daemon/hostScope";
import { topModalPanel } from "./lib/interaction/overlay";
import { bindThreadLinks, setThreadLinkHandler } from "./lib/threads/threadLinks";
import { createThreadLookup, createThreadPeek } from "./lib/threads/threadPeek";
import { createAppBoot } from "./lib/daemon/appBoot";
import { createConnectionLifecycle } from "./lib/daemon/connectionLifecycle";
import { RIGHT_SIDEBAR_MIN, LEFT_MAX, resolveTopBar } from "./lib/shell/layout";
import { createReturnTarget, parentReturnTarget } from "./lib/threads/returnTarget";
import { isLoopbackHost } from "./lib/platform/devServer";
import { chromeDragRegion, NATIVE_UPDATE_EVENT, nativeShell } from "./lib/platform/platform";
import { onWake } from "./lib/platform/wake";
import { type LocationHost, offlineLocationHost } from "./lib/locations/locationFlow";
import { createNewThreadStore } from "./lib/threads/newThreadStore";
import type { LatestReply } from "./lib/settings/promptPredictions";
import { createPromptPredictionsStore } from "./lib/settings/promptPredictionsStore";
import { createConnectionConfigSync } from "./lib/settings/connectionConfig";
import { createSkillCache } from "./lib/composer/skills";
import { createMemoryTrimCoordinator } from "./lib/memoryTrim";
import { createOptimisticStore } from "./lib/composer/optimistic";
import { createDaemonStore } from "./lib/daemon/daemon";
import { createPresence, PRESENCE_EXIT_MS } from "./lib/motion/presence";
import {
  createAppUpdatesStore,
  RELEASES_URL,
  TESTFLIGHT_URL,
  updateNoticeAction,
  updateNoticeText,
} from "./lib/platform/appUpdates";
import { openExternalUrl } from "./lib/links";
import { copyText } from "./lib/platform/clipboard";
import { UPDATE_COMMAND } from "./lib/platform/releaseCheck";
import { createAction } from "./lib/actionStatus";
import { createUsageStore } from "./lib/usage/usageStore";
import {
  createAntigravityKeyStore,
  createClaudeKeyStore,
  type ApiKeyStoreOptions,
} from "./lib/usage/apiKeyStore";
import { harnessesMissing, needsProjectCue } from "./lib/threads/firstRun";
import { createHostSetupDismissal } from "./lib/threads/hostSetup";
import { dictationAvailable } from "./lib/voice/hostDictation";
import { getSidebarAncestorIds, recordHarnessPref, type SidebarNode } from "./lib/sidebar/sidebar";
import { actionFailure, dismissActionFailure, reportActionFailure } from "./lib/actionFailure";
import { createSidebarStore } from "./lib/sidebar/sidebarStore";
import { createStageDetails } from "./lib/threads/stageDetails";
import { createStageSwitch, type StageSwitch } from "./lib/threads/stageSwitch";
import { createThreadActivityStore, createThreadRelations } from "./lib/threads/threadActivity";
import {
  createThreadActionState,
  createThreadRefresh,
  describeBackgroundActionError,
  isTurnActive,
} from "./lib/threads/threadActions";
import { createCachedTimelineWarmer, reconcileCachedTimelines } from "./lib/timeline/timelineCache";
import { createWorktreeSetupStore, type WorktreeSetupStore } from "./lib/locations/worktreeSetup";
import { createHarnessSubagentStore, isSameIdSet } from "./lib/threads/harnessSubagents";
import { createShellLayout } from "./lib/shell/shellLayout";
import { createSelectedThread } from "./lib/threads/selectedThread";
import { createThreadNavigation } from "./lib/threads/threadNavigation";
import { createThreadAttention } from "./lib/threads/threadAttention";
import { createLocationGitStore } from "./lib/git/locationGitStore";
import { createThreadDialogs } from "./lib/threads/threadDialogs";
import { hostHomeDir } from "./lib/daemon/client";
import {
  canResolveHarnessSignIn,
  resolveHarnessIdentity,
  resolveHarnessSignInRequest,
} from "./lib/harnesses/harnessAccounts";
import { selectRecentProjectThreads } from "./lib/threads/newThreadSidebar";
import { createAppNotices, createInlineNotice } from "./lib/interaction/appNotices";
import { createAppOverlayStore } from "./lib/interaction/appOverlays";
import { createAppShortcuts } from "./lib/interaction/appShortcuts";
import { createContentClicks } from "./lib/interaction/contentClicks";
import { createThreadActionHandlers } from "./lib/threads/threadActionHandlers";
import { createThreadLinkRouting } from "./lib/threads/threadLinkRouting";
import { createInstructionsApi } from "./lib/settings/instructionsApi";
import { createInstructionsStore, InstructionsContext } from "./lib/settings/instructionsStore";
import {
  createHarnessCatalogSync,
  createSettingsController,
} from "./lib/settings/settingsController";
import { LeftSidebar } from "./components/sidebar/LeftSidebar";
import { PaneResizer } from "./components/sidebar/PaneResizer";
import { AppOverlays } from "./components/AppOverlays";
import { Timeline, type TimelineHandle } from "./components/timeline/Timeline";
import type { WaitingActions } from "./components/timeline/StepsGroup";
import { createOutOfQuotaTail } from "./components/timeline/OutOfQuotaTail";
import { Composer, type ComposerHandle } from "./components/composer/Composer";
import type { ComposerStageAnchor } from "./lib/composer/composerStage";
import { NewThreadCanvas } from "./components/composer/NewThreadCanvas";
import { LazyBoundary } from "./components/ui/LazyBoundary";
import { NewThreadFolderPill } from "./components/composer/NewThreadFolderPill";
import {
  NewThreadLocationBar,
  type DraftHostPicker,
} from "./components/composer/NewThreadLocationBar";
import { RightSidebarPanel } from "./components/rightSidebar/RightSidebarPanel";
import { TopBar } from "./components/topBar/TopBar";
import { TopChrome } from "./components/topBar/TopChrome";
import { WorktreeSetupBanner } from "./components/thread/WorktreeSetupBanner";
import { setVisualDialogHandler } from "./lib/visuals/visualInteract";
import { guardFileDrops } from "./lib/composer/fileDrop";
import { FloatingNotice, NoticeAction, NoticeDismiss } from "./components/ui/States";
import { bindWheelPassthrough } from "./lib/platform/wheelPassthrough";
import { HarnessScopeContext } from "./lib/harnesses/harnessScopeContext";
import { PrWatchContext } from "./lib/prWatch/prWatchContext";
import {
  InvokedSubagentContext,
  type InvokedSubagents,
} from "./lib/threads/invokedSubagentContext";
import type { PrWatchStore } from "./lib/prWatch/prWatchStore";
import styles from "./App.module.css";

const HarnessSetup = lazy(() => import("./components/firstRun/HarnessSetup"));
const HostSetupCard = lazy(() => import("./components/firstRun/HostSetupCard"));

export default function App() {
  const [searchOpen, setSearchOpen] = createSignal(false);
  const searchPresence = createPresence(searchOpen, PRESENCE_EXIT_MS);
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const [composerHeight, setComposerHeight] = createSignal(108);
  const [canvasAnchor, setCanvasAnchor] = createSignal<ComposerStageAnchor | null>(null, {
    equals: (a, b) => a === b || (a !== null && b !== null && a.top === b.top && a.lift === b.lift),
  });
  let exitCanvas: (() => void) | null = null;
  let composer: ComposerHandle | null = null;
  const [timeline, setTimeline] = createSignal<TimelineHandle | null>(null);
  const forwardTimelineWheel = () => timeline()?.forwardWheel ?? null;
  const overlays = createAppOverlayStore();
  const [readyTimelineThreadId, setReadyTimelineThreadId] = createSignal<string | null>(null);
  const [hasBooted, setHasBooted] = createSignal(false);
  const [timelineRefresh, setTimelineRefresh] = createSignal<{ threadId: string } | null>(null);
  const [divergedIds, setDivergedIds] = createSignal<ReadonlySet<string>>(new Set());
  const threadActionState = createThreadActionState({
    onBackgroundError: (threadId, action, message) => {
      const thread = newThread.visibleThreads().find((candidate) => candidate.id === threadId);
      reportActionFailure(
        describeBackgroundActionError(
          action,
          thread ? threadDisplayName(thread) : "this thread",
          message,
        ),
      );
    },
  });
  const daemon = createDaemonStore({
    reconcileSelectedId: (currentId) => navigation.reconcileSelectedId(currentId),
    canAutoClearAttention: (thread) => attention.canAutoClearNow(thread),
    onThreadsListed: reconcileCachedTimelines,
  });
  createCachedTimelineWarmer({
    threads: daemon.threads,
    clientFor: daemon.getClientForThread,
    connState: daemon.connState,
  });
  const primaryAdmin = createMemo(() => daemon.getClientForHost(null)?.admin ?? null);
  const sidebar = createSidebarStore(primaryAdmin);
  const harnessCatalog = createHarnessCatalogSync(daemon);
  const usage = createUsageStore({
    getClient: daemon.getClient,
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
  const optimistic = createOptimisticStore();
  const promptPredictions = createPromptPredictionsStore(primaryAdmin);
  const [latestReply, setLatestReply] = createSignal<LatestReply | null>(null);
  const skillCache = createSkillCache();
  const harnessSubagents = createHarnessSubagentStore({
    client: daemon.getClient,
    clientEpoch: () => daemon.clientEpoch() + daemon.hostPool.peerEpoch(),
    connState: daemon.connState,
    threads: daemon.threads,
    activeThreadId: () => activityThreadId(),
    reconnect: () => void daemon.connect(),
  });
  const primaryHostId = createMemo(() => daemon.hostPool.primaryHost()?.serverId ?? null);
  const [prWatch, setPrWatch] = createSignal<PrWatchStore | null>(null);
  const prWatchOwner = getOwner();
  onMount(() => {
    void Promise.all([
      import("./lib/prWatch/prWatchStore"),
      import("./components/rightSidebar/PrWatchBackgroundRows"),
    ]).then(([{ createAppPrWatchStore }]) =>
      runWithOwner(prWatchOwner, () => setPrWatch(createAppPrWatchStore(daemon, primaryHostId))),
    );
  });
  let stageSwitch: StageSwitch | null = null;
  const newThread = createNewThreadStore({
    daemon,
    sidebar,
    optimistic,
    harnessCatalog: harnessCatalog.catalog,
    harnessesSettled: harnessCatalog.loaded,
    locationsSettled: () => daemon.initialLoaded(),
    fallbackThreadId: () => navigation.fallbackThreadId(),
    draftPresented: () => stageSwitch?.presented().kind === "draft",
    onLaunch: () => {
      exitCanvas?.();
      composer?.armLaunchGlide();
    },
  });
  const workingThreadIds = createMemo<ReadonlySet<string>>(
    () => new Set(optimistic.startingThreadIds()),
    new Set<string>(),
    { equals: isSameIdSet },
  );
  const waitingThreadIds = harnessSubagents.runningThreadIds;
  const unreadThreadIds = createMemo<ReadonlySet<string>>(
    () => new Set(sidebar.state().unreadIds),
    new Set<string>(),
    { equals: isSameIdSet },
  );
  const navigation = createThreadNavigation({
    daemon,
    sidebar,
    newThread,
    workingThreadIds,
    waitingThreadIds,
    hasBooted,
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

  const [dictating, setDictating] = createSignal(false);
  const [composerFocused, setComposerFocused] = createSignal(false);
  const [timelineNotice, setTimelineNotice] = createSignal(false);

  const selected = createSelectedThread({ daemon, newThread });
  const selectedThread = selected.thread;
  const currentLocation = selected.location;
  const draftLocationConnected = createMemo(
    () => daemon.connState() === "connected" && newThread.draftHostOnline(),
  );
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

  const stage = createStageSwitch({
    newThreadOpen: newThread.newThreadOpen,
    selectedId: daemon.selectedId,
    isPending: (id) => newThread.pendingThreadIds().has(id),
    sentThreadId: newThread.sentThreadId,
    hasBooted,
    reachable: () => threadClient() !== null,
    settled: () => stageDetails.settled(),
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
  const presentedNode = stage.createRetained(
    () => navigation.sidebarNodeMap().get(presentedId() ?? "") ?? null,
  );
  const presentedPending = createMemo(() => newThread.pendingFor(presentedId()));
  const presentedReadyThread = createMemo(() => (presentedPending() ? null : presentedThread()));
  const presentedPendingThread = createMemo(() => {
    const pending = presentedPending();
    return pending && pending.phase !== "failed" ? presentedThread() : null;
  });
  const presentedParentTitle = createMemo(
    () =>
      parentReturnTarget(navigation.sidebarNodeMap(), presentedId(), (node) =>
        threadDisplayName(node.thread),
      )?.title ?? null,
  );
  const presentedReturnTarget = stage.createHeld(returnTarget.target);
  const presentedClient = createMemo(() => daemon.getClientForThread(presentedId()));
  const presentedScope = createHostScope({
    daemon,
    hostId: presentedSelection.remoteHostId,
    client: presentedClient,
    primaryCatalog: harnessCatalog.catalog,
  });
  const composerScope = createMemo(() => (draftPresented() ? newThread.hostScope : presentedScope));
  const layout = createShellLayout({
    hasBooted,
    hasThread: () => Boolean(readyThread()),
    hasDraft: () => newThread.newThreadOpen() || locationGit.draft() !== null,
    readyThreadId,
  });

  createEffect(on(readyThreadId, () => setSearchOpen(false)));
  createEffect(() => {
    document.title = formatDocumentTitle(selectedThread(), newThread.newThreadOpen());
  });

  const threadActivity = createThreadActivityStore({
    client: () => daemon.getClient(),
    clientEpoch: () => daemon.clientEpoch(),
    threadId: activityThreadId,
    node: () => navigation.selectedNode(),
    findNode: (threadId) => navigation.sidebarNodeMap().get(threadId),
    primaryHostId,
    hostLabelFor: daemon.hostPool.hostLabelFor,
    harnessSubagents: () => harnessSubagents.forThread(activityThreadId()),
  });
  const locationGit = createLocationGitStore({
    daemon,
    newThread,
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
    hostLabelFor: daemon.hostPool.hostLabelFor,
    harnessSubagents: () => harnessSubagents.forThread(presentedId()),
  });
  const instructions = createInstructionsStore({
    api: createInstructionsApi(() => daemon.getClientForHost(null)?.admin ?? null),
    open: (page, opener) => settings.openSettings({ tab: "instructions", page }, opener),
  });
  const stageDetails = createStageDetails({
    stage,
    thread: readyThread,
    shown: () => layout.rightSidebarVisible() || layout.rightSidebarSlot(),
    locationGit,
    activity: threadActivity,
    relations: presentedRelations,
    instructions,
    prWatch,
  });
  const { details } = stageDetails;
  const threadHostLabel = createMemo(() =>
    details.remote() ? (details.host()?.label ?? null) : null,
  );
  const threadDialogs = createThreadDialogs({
    daemon,
    newThread,
    readyThread,
    readyThreadId,
    threadLocation: locationGit.threadLocation,
    harnessSubagents: threadActivity.harnessSubagents,
    onVerifySignIn: (page, hostId) =>
      settings.openSettings({ tab: "harnesses", page }, null, hostId),
  });
  const peek = createThreadPeek();
  const threadLookup = createThreadLookup(async (threadId) => {
    const client = daemon.getClient();
    if (!client) throw new Error("Not connected");
    return (await client.fetchAgent({ agentId: threadId }))?.agent ?? null;
  });
  createEffect(
    on(() => [daemon.clientEpoch(), daemon.hostPool.peerEpoch()] as const, threadLookup.reset, {
      defer: true,
    }),
  );
  const peekThread = createMemo(() => {
    const id = peek.threadId();
    return id ? (daemon.threads().find((thread) => thread.id === id) ?? null) : null;
  });
  const peekHostId = createMemo(() => hostIdFromKey(peek.threadId()));
  const peekClient = createMemo(() => {
    const id = peek.threadId();
    return id ? daemon.getClientForThread(id) : daemon.getClient();
  });
  const peekScope = createHostScope({
    daemon,
    hostId: peekHostId,
    client: peekClient,
    primaryCatalog: harnessCatalog.catalog,
    enabled: () => peek.threadId() !== null,
  });
  const composerHostOffline = createMemo(() => composerScope().offlineNotice());
  const noHarnessHostLabel = createMemo(() => {
    const hostId = newThread.newThreadHostId();
    if (hostId) return daemon.hostPool.hostLabelFor(hostId);
    return daemon.hostPool.primaryHost()?.label?.trim() || "the primary host";
  });
  const whileLive =
    <Args extends unknown[]>(run: (...args: Args) => void) =>
    (...args: Args) => {
      if (!stage.holding()) run(...args);
    };
  const selectDraftLocation = whileLive(newThread.selectLocation);
  const pickDraftFolder = whileLive((folderId: string | null) =>
    threadActions.withSidebarFlip(() => newThread.setDraftFolder(folderId)),
  );
  const createDraftFolder = whileLive((name: string) =>
    threadActions.withSidebarFlip(() => newThread.createDraftFolder(name)),
  );
  const newThreadHostPicker = createMemo<DraftHostPicker | null>(() => {
    if (daemon.connState() !== "connected") return null;
    const onlineHosts = daemon.hostPool.onlinePeers();
    const activeHost = newThread.newThreadHostId();
    if (onlineHosts.length === 0 && !activeHost) return null;
    const offlineHost =
      activeHost && !onlineHosts.some((host) => host.serverId === activeHost)
        ? (daemon.hostPool.hostById().get(activeHost) ?? { serverId: activeHost })
        : null;
    return {
      value: hostValue(activeHost),
      label: daemon.hostPool.hostLabelFor(activeHost),
      isRemote: Boolean(activeHost),
      options: buildHostOptions({
        primaryLabel: daemon.hostPool.hostLabelFor(null),
        remoteHosts: offlineHost ? [...onlineHosts, offlineHost] : onlineHosts,
        isOnline: (host) => host !== offlineHost,
      }),
      onChange: whileLive((value) => newThread.selectHost(hostIdFromValue(value))),
    };
  });
  const draftProjectsHost = createMemo<LocationHost>(() => {
    const hostId = newThread.newThreadHostId();
    if (!hostId) return daemon.projectsHost;
    return daemon.getHostContext(hostId).client?.projects ?? offlineLocationHost;
  });
  const attention = createThreadAttention({
    doc: document,
    win: window,
    hasBooted,
    selectedId: daemon.selectedId,
    selectedThread,
    newThreadOpen: newThread.newThreadOpen,
    readyTimelineThreadId,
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

  const openQuickSwitcher = () => {
    layout.closeMobileLeftSidebar();
    overlays.setQuickSwitcherOpen(true);
  };

  const openTerminals = (returnFocusEl: HTMLElement) => {
    layout.closeMobileLeftSidebar();
    threadDialogs.openTerminal(null, returnFocusEl);
  };

  const openSettings = (returnFocusEl: HTMLElement) => settings.openSettings(null, returnFocusEl);
  let timelineSignInBusy = false;
  const canSignInFromTimeline = (harnessId: string) => {
    if (hostIdFromKey(daemon.selectedId()) || !daemon.getClientForHost(null)) return false;
    return canResolveHarnessSignIn(harnessId, presentedScope.alternateAccounts());
  };
  const openTimelineHarnesses = (harnessId: string | null, opener: HTMLElement) =>
    settings.openSettings(
      harnessId ? { tab: "harnesses", page: { harnessId } } : "harnesses",
      opener,
      hostIdFromKey(daemon.selectedId()),
    );
  const startTimelineSignIn = async (harnessId: string, opener: HTMLElement) => {
    if (timelineSignInBusy || hostIdFromKey(daemon.selectedId())) return;
    const primaryClient = daemon.getClientForHost(null);
    if (!primaryClient) return;
    timelineSignInBusy = true;
    try {
      const { config } = await primaryClient.config.get();
      const request = resolveHarnessSignInRequest({
        harnessId,
        harnessConfigs: config.providers,
        homeDir: hostHomeDir(primaryClient),
      });
      if (request) {
        threadDialogs.startSignIn(request, null);
        return;
      }
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          presentedScope.catalog(),
          presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } catch {
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          presentedScope.catalog(),
          presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } finally {
      timelineSignInBusy = false;
    }
  };

  const forking = () => Boolean(newThread.forkSourceTitle());
  const harnessBlocked = createMemo(() => {
    const isRemoteDraft = Boolean(newThread.newThreadHostId());
    if (isRemoteDraft && !newThread.draftHostOnline()) return false;
    return (
      !forking() &&
      harnessesMissing({
        connState: daemon.connState(),
        catalogLoaded: isRemoteDraft
          ? newThread.hostScope.remoteCatalogLoaded()
          : harnessCatalog.loaded(),
        harnessCount: composerScope().catalog().length,
      })
    );
  });
  const noProject = createMemo(
    () =>
      daemon.initialLoaded() &&
      draftLocationConnected() &&
      needsProjectCue(newThread.catalog()) &&
      !newThread.location(),
  );
  const hostSetupDismissal = createHostSetupDismissal();
  const showHostSetup = createMemo(
    () =>
      isLoopbackHost(window.location.hostname) &&
      !hostSetupDismissal.dismissed() &&
      daemon.connState() === "connected" &&
      daemon.initialLoaded() &&
      daemon.threads().length === 0 &&
      !newThread.newThreadHostId() &&
      harnessCatalog.ready().length > 0,
  );
  const draftHarnessLabel = createMemo(() => {
    const ready = harnessCatalog.ready();
    const harnessId = newThread.composerDraft()?.provider;
    return (ready.find((entry) => entry.provider === harnessId) ?? ready[0])?.label ?? null;
  });
  const hostSetupCard = () => (
    <Show when={showHostSetup()}>
      <ErrorBoundary fallback={null}>
        <Suspense>
          <HostSetupCard
            client={daemon.getClient()}
            needsProject={noProject()}
            hostLabel={daemon.hostPool.primaryHost()?.label?.trim() || null}
            harnessLabel={draftHarnessLabel()}
            onAddProject={() => newThread.composerDraft()?.onChooseLocation()}
            onOpen={(item, opener) =>
              item === "dictation"
                ? settings.openSettings({ tab: "general", page: "dictation" }, opener)
                : settings.openSettings("remote-access", opener)
            }
            onDismiss={() => {
              hostSetupDismissal.dismiss();
              newThread.focusComposer();
            }}
          />
        </Suspense>
      </ErrorBoundary>
    </Show>
  );
  const composerNoHarnesses = createMemo(() => draftPresented() && harnessBlocked());
  const composerCentered = createMemo(
    () => draftPresented() && !layout.isMobile() && !harnessBlocked(),
  );
  const composerAnchor = createMemo(() => (composerCentered() ? canvasAnchor() : null));

  const findInThread = () => {
    if (stage.holding()) return;
    layout.closeMobileLeftSidebar();
    if (searchOpen()) timeline()?.focusSearch();
    else setSearchOpen(true);
  };

  const composerCreating = createMemo(() => Boolean(presentedPending()));
  const upcomingThread = createMemo(() => {
    const { kind, threadId } = stage.target();
    if (!stage.holding() || kind !== "thread") return null;
    return { threadId, client: threadScope.client(), clientEpoch: threadScope.epoch() };
  });
  const draftFolderId = stage.createHeld(newThread.folderId);
  const composerReply = stage.createHeld(latestReply);
  const timelineMounted = createMemo(() => !draftPresented() || stage.target().kind === "thread");
  const creatingStatus = createMemo(() => {
    const pending = newThread.selectedPending();
    if (!pending || pending.phase === "failed") return null;
    return pending.phase === "worktree" ? "Creating worktree…" : "Starting…";
  });

  const hasRightSidebarContent = createMemo(
    () => Boolean(presentedReadyThread()) || draftPresented() || details.draft() !== null,
  );

  const topBar = createMemo(
    () =>
      resolveTopBar({
        isMobile: layout.isMobile(),
        leftSidebarVisible: layout.leftSidebarVisible(),
        rightSidebarSlot: layout.rightSidebarSlot(),
        hasThread: Boolean(presentedReadyThread() ?? presentedPendingThread()),
        isSubagent: Boolean(presentedNode()?.parentId),
        hasReturn: Boolean(presentedReturnTarget()),
      }),
    null,
    {
      equals: (a, b) =>
        a === b ||
        (a !== null && b !== null && a.start === b.start && a.title === b.title && a.end === b.end),
    },
  );
  const noticeBelowBar = createMemo(() => {
    const bar = topBar();
    if (!bar) return false;
    return bar.title || ((bar.start || bar.end) && layout.widthBesideLeftSidebar() < 820);
  });
  const sameWorktreeThreads = createMemo<SidebarNode[]>(() => {
    const thread = presentedThread();
    if (!thread) return [];
    const map = navigation.sidebarNodeMap();
    const excluded = new Set<string>([thread.id, ...getSidebarAncestorIds(map, thread.id)]);
    return selectSameWorktreeThreads(excluded, presentedLocation(), map.values());
  });

  const draftRecentThreads = createMemo(() =>
    selectRecentProjectThreads(
      details.draft()?.projectId ?? null,
      navigation.sidebarNodeMap().values(),
      presentedPending()?.threadId ?? null,
    ),
  );

  const setupWorktreeId = createMemo(() => {
    const id = readyThread()?.workspaceId;
    const location = id ? daemon.locations().find((w) => w.id === id) : undefined;
    return location?.workspaceKind === "worktree" ? location.id : null;
  });
  const targetWorktreeSetup = createWorktreeSetupStore({
    client: () => daemon.getClient(),
    clientEpoch: () => daemon.clientEpoch(),
    connState: () => daemon.connState(),
    worktreeId: setupWorktreeId,
  });
  const worktreeSetup: WorktreeSetupStore = {
    ...targetWorktreeSetup,
    worktreeId: stage.createHeld(targetWorktreeSetup.worktreeId),
    banner: stage.createHeld(targetWorktreeSetup.banner),
    starting: stage.createHeld(targetWorktreeSetup.starting),
    rerunError: stage.createHeld(targetWorktreeSetup.rerunError),
    expanded: stage.createHeld(targetWorktreeSetup.expanded),
    setExpanded: ((next: boolean) =>
      stage.holding() ||
      targetWorktreeSetup.setExpanded(next)) as WorktreeSetupStore["setExpanded"],
    dismiss: () => {
      if (!stage.holding()) targetWorktreeSetup.dismiss();
    },
    rerun: async () => {
      if (!stage.holding()) await targetWorktreeSetup.rerun();
    },
  };

  const appUpdates = createAppUpdatesStore({
    current: __REN_BUNDLE_MANIFEST__,
    shell: nativeShell(),
    autoCheck: !import.meta.env.DEV,
  });
  const copyUpdateCommand = createAction(() => copyText(UPDATE_COMMAND));
  const notices = createAppNotices({
    hasBooted,
    connState: daemon.connState,
    offlineNotice: composerHostOffline,
    hasSetupBanner: () => worktreeSetup.banner() !== null,
    timelineNotice,
    actionFailure,
    updateNotice: appUpdates.notice,
    composing: composerFocused,
    dictating,
  });
  const inlineNotice = createInlineNotice({
    isMobile: layout.isMobile,
    hasBarTitle: () => topBar()?.title ?? false,
    hasReturn: () => presentedReturnTarget() !== null,
    connState: daemon.connState,
    connError: daemon.error,
    connection: notices.connection,
    offline: notices.offline,
    offlineConnecting: () => composerScope().offlineConnecting(),
  });
  const connectionNotice = (inline: boolean) => (
    <FloatingNotice
      inline={inline}
      danger={daemon.connState() === "error"}
      busy={daemon.connState() !== "error"}
      state={notices.connection.visible() ? "open" : "closed"}
      animated={notices.connection.animated()}
      inert={notices.connection.exiting()}
      action={
        <Show when={daemon.connState() === "error"}>
          <NoticeAction danger onClick={() => void daemon.connect()}>
            Retry
          </NoticeAction>
        </Show>
      }
    >
      {daemon.connState() === "error" ? daemon.error() || "Disconnected" : "Reconnecting…"}
    </FloatingNotice>
  );
  const offlineNotice = (inline: boolean) => (
    <FloatingNotice
      inline={inline}
      busy={composerScope().offlineBusy()}
      state={notices.offline.visible() ? "open" : "closed"}
      animated={notices.offline.animated()}
      inert={notices.offline.exiting()}
      action={
        <Show when={!composerScope().offlineConnecting()}>
          <NoticeAction onClick={(e) => settings.openSettings("hosts", e.currentTarget)}>
            Open Hosts
          </NoticeAction>
        </Show>
      }
    >
      {composerHostOffline()}
    </FloatingNotice>
  );
  const composerOfflinePlaceholder = createMemo(() => {
    const notice = composerHostOffline();
    if (!notice || !notices.offline.mounted()) return notice;
    return composerScope().offlinePlaceholder();
  });

  const threadListVisible = createMemo(
    () =>
      layout.leftSidebarVisible() &&
      !settings.open() &&
      locationGit.changesView() === null &&
      !threadDialogs.terminals.isOpen(),
  );

  const waitingActivity = createMemo(() =>
    resolveWaitingActivity(
      navigation.selectedNode(),
      threadActivity.runningHarnessSubagents(),
      threadActivity.bgItems(),
      threadActivity.waitingPeers(),
    ),
  );

  const waitingActions: WaitingActions = {
    activity: threadActivity,
    get threadId() {
      return activityThreadId();
    },
    peek: (threadId) => peek.peek(threadId),
    openSubagent: (subagentId, returnFocusEl) =>
      threadDialogs.openSubagent(subagentId, returnFocusEl),
  };

  const setDiverged = (threadId: string, diverged: boolean) =>
    setDivergedIds((prev) => {
      const next = new Set(prev);
      if (diverged) next.add(threadId);
      else next.delete(threadId);
      return next;
    });

  createEffect(
    on(daemon.selectedId, (_selected, previous) => {
      if (previous) setDiverged(previous, false);
    }),
  );

  const threadRefresh = createThreadRefresh({
    refreshThread: daemon.refreshThread,
    setDiverged,
    refreshTimeline: (threadId) => setTimelineRefresh({ threadId }),
  });

  const primaryUsageReports = createMemo(() => usage.reports().filter((r) => !r.hostId));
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
      composer ? composer.sendText(threadId, text) : Promise.reject(new Error("Not connected.")),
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

  createEffect(() => {
    const starting = optimistic.startingThreadIds();
    if (starting.size === 0) return;
    for (const a of daemon.threads()) {
      if (starting.has(a.id) && isTurnActive(a.status)) optimistic.clearStarting(a.id);
    }
  });

  const boot = createAppBoot({
    daemon,
    hasBooted,
    sidebarSettled: () => sidebar.initialSettled() && navigation.routerSettled(),
    readyTimelineThreadId: () =>
      selected.hostOffline() ? daemon.selectedId() : readyTimelineThreadId(),
    inDraft: newThread.newThreadOpen,
    splashMounted: overlays.splashMounted,
    onReady: () => {
      setHasBooted(true);
      if (newThread.newThreadOpen()) newThread.focusComposer();
    },
  });

  onMount(() => {
    void appUpdates.checkInBackground();
    void appUpdates.syncNativeUpdateStatus();
    const onNativeUpdate = () => void appUpdates.syncNativeUpdateStatus();
    window.addEventListener(NATIVE_UPDATE_EVENT, onNativeUpdate);
    const offWake = onWake(() => {
      void appUpdates.checkInBackground();
      void appUpdates.syncNativeUpdateStatus();
    });
    onCleanup(() => {
      window.removeEventListener(NATIVE_UPDATE_EVENT, onNativeUpdate);
      offWake();
    });
  });
  onMount(() => onCleanup(guardFileDrops(window)));
  const [stageEl, setStageEl] = createSignal<HTMLDivElement>();

  createAppShortcuts({
    hasBooted,
    isMobile: layout.isMobile,
    mobileLeftSidebarOpen: layout.mobileLeftSidebarOpen,
    closeMobileLeftSidebar: layout.closeMobileLeftSidebar,
    quickSwitcherOpen: overlays.quickSwitcherOpen,
    setQuickSwitcherOpen: overlays.setQuickSwitcherOpen,
    newThreadOpen: newThread.newThreadOpen,
    draftHasContent: newThread.hasContent,
    hasThreads: () => newThread.visibleThreads().length > 0,
    closeDraft: newThread.closeDraft,
    readyThread,
    holding: stage.holding,
    afterSwitch: stage.afterSwitch,
    connected: () => daemon.connState() === "connected",
    stopThread: (id) => void composer?.stopThread(id),
    findInThread,
    canDictate: dictationAvailable,
    toggleDictation: () => composer?.toggleDictation(),
    mainEl: layout.main,
    runWhenMainInteractive: layout.runWhenMainInteractive,
    focusDraftComposer: newThread.focusComposer,
    terminalOpen: threadDialogs.terminals.isOpen,
    closeTerminal: threadDialogs.closeTerminal,
    openTerminal: () => threadDialogs.openTerminal(null),
    newThread: () => navigation.openNewThread(),
    toggleRightSidebar: () => layout.toggleRightSidebar("shortcut"),
    toggleLeftSidebar: () => layout.toggleLeftSidebar("shortcut"),
    toggleSettings: settings.toggle,
    nextAttentionThreadId: navigation.nextAttentionThreadId,
    adjacentThreadId: navigation.adjacentThreadId,
    selectThread: (id) => navigation.selectThread(id),
  });

  createConnectionConfigSync({ daemon, instructions });

  createConnectionLifecycle({
    daemon,
    disposables: [usage, apiKeys.antigravity, apiKeys.claude, optimistic],
  });
  onMount(() => {
    const memoryTrim = createMemoryTrimCoordinator({
      doc: document,
      activeCwd: () => locationGit.locationDiff.uncommitted.source().cwd,
    });
    window.addEventListener("storage", newThread.handleStorageEvent);
    onCleanup(() => {
      memoryTrim.dispose();
      window.removeEventListener("storage", newThread.handleStorageEvent);
    });
  });

  const { onDialogClick, onMainClick } = createContentClicks({
    stageHostId: () => composerScope().hostId(),
    openFilePreview: overlays.openFilePreview,
    openLightbox: overlays.openLightbox,
  });

  const openFiles = (path: string, returnFocusEl?: HTMLElement | null) => {
    const remote = locationGit.remote();
    overlays.openFilePreview(
      {
        path,
        line: null,
        endLine: null,
        hostId: remote ? locationGit.hostId() : null,
        local: !remote,
        kind: "directory",
      },
      returnFocusEl,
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
  onCleanup(setThreadLinkHandler(threadLinks.linkHandler));
  onCleanup(setVisualDialogHandler(overlays.openVisualDialog));
  onMount(() => onCleanup(bindThreadLinks(document)));

  const threadActions = createThreadActionHandlers({
    daemon,
    sidebar,
    newThread,
    actionState: threadActionState,
    forkThread: navigation.forkThread,
    reloadThread: threadRefresh.reload,
  });

  const invokedSubagents: InvokedSubagents = {
    forThread: (threadId) =>
      threadId === presentedId() ? harnessSubagents.forThread(threadId) : [],
    open: (subagentId, returnFocusEl) => threadDialogs.openSubagent(subagentId, returnFocusEl),
    catalog: () => threadScope.catalog(),
    alternateAccounts: () => threadScope.alternateAccounts(),
  };

  return (
    <PrimaryHostContext.Provider value={primaryHostId}>
      <InstructionsContext.Provider value={instructions}>
        <PrWatchContext.Provider value={prWatch}>
          <InvokedSubagentContext.Provider value={invokedSubagents}>
            <div
              ref={layout.refs.shell}
              class={`${styles.shell} ${layout.draggingPane() ? styles.isDragging : ""}`}
            >
              <Show when={!layout.isMobile()}>
                <TopChrome
                  layout={layout}
                  navigation={navigation}
                  details={details}
                  held={stage.holding()}
                  afterSwitch={stage.afterSwitch}
                  onOpenSubagent={threadDialogs.openSubagent}
                  onOpenGit={locationGit.openGit}
                  onOpenFiles={openFiles}
                  newThreadOpen={draftPresented()}
                  hasRightSidebarContent={hasRightSidebarContent()}
                  thread={presentedReadyThread()}
                  returnTarget={presentedReturnTarget()}
                  sameWorktreeThreads={sameWorktreeThreads()}
                  recentThreads={draftRecentThreads()}
                  hasTerminals={threadDialogs.terminals.hasTerminals()}
                  onOpenQuickSwitcher={openQuickSwitcher}
                  onOpenTerminals={openTerminals}
                  onOpenSettings={openSettings}
                  onClick={onMainClick}
                />
              </Show>
              <div class={styles.titlebarDrag} aria-hidden="true" />
              <Show when={layout.isMobile()}>
                <div
                  ref={layout.refs.scrim}
                  class={styles.scrim}
                  data-state={layout.mobileLeftSidebarOpen() ? "open" : "closed"}
                  aria-hidden={!layout.mobileLeftSidebarOpen()}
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
                antigravityKeyView={apiKeys.antigravity.view()}
                claudeKeyView={apiKeys.claude.view()}
                reconnecting={hasBooted() && notices.reconnecting()}
                listVisible={threadListVisible()}
                searchActive={overlays.quickSwitcherOpen()}
                findInThreadId={readyThread()?.id ?? null}
                threadActions={threadActions.handlers}
                onRegisterFlip={threadActions.registerSidebarFlip}
                onFindInThread={findInThread}
                onPeekThread={peek.peek}
                onOpenQuickSwitcher={openQuickSwitcher}
                onOpenSettings={openSettings}
                onClick={onDialogClick}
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

              <main
                ref={layout.refs.main}
                class={styles.mainWrap}
                data-glide={layout.mainGliding() ? "" : undefined}
                data-top-bar={topBar() ? "" : undefined}
                data-top-bar-title={topBar()?.title ? "" : undefined}
                data-notice-below-bar={noticeBelowBar() ? "" : undefined}
                data-search-open={searchPresence.mounted() ? "" : undefined}
                data-setup-banner={notices.setupBannerOpen() ? "" : undefined}
                onClick={onMainClick}
              >
                <Show when={chromeDrag}>
                  <div
                    ref={(el) => bindWheelPassthrough(el, forwardTimelineWheel)}
                    class={styles.dragBand}
                    data-tauri-drag-region={chromeDrag}
                    aria-hidden="true"
                  />
                </Show>

                <div
                  ref={setStageEl}
                  class={styles.main}
                  data-glide={layout.mainGliding() ? "" : undefined}
                >
                  <div
                    ref={layout.refs.mainLeftEdge}
                    class={styles.mainLeftEdge}
                    data-border-left={layout.leftSidebarResizer() ? "" : undefined}
                  >
                    <div
                      ref={layout.refs.mainRightEdge}
                      class={styles.mainRightEdge}
                      data-border-right={layout.rightSidebarResizer() ? "" : undefined}
                    >
                      <div ref={layout.refs.mainInner} class={styles.mainInner}>
                        <TopBar
                          bar={topBar()}
                          layout={layout}
                          navigation={navigation}
                          details={details}
                          held={stage.holding()}
                          afterSwitch={stage.afterSwitch}
                          onOpenSubagent={threadDialogs.openSubagent}
                          onOpenGit={locationGit.openGit}
                          onOpenFiles={openFiles}
                          newThreadOpen={draftPresented()}
                          hasRightSidebarContent={hasRightSidebarContent()}
                          thread={presentedReadyThread()}
                          pendingThread={presentedPendingThread()}
                          isSubagent={Boolean(presentedNode()?.parentId)}
                          parentTitle={presentedParentTitle()}
                          hostLabel={threadHostLabel()}
                          returnTarget={presentedReturnTarget()}
                          sidebarState={newThread.effectiveSidebarState()}
                          sameWorktreeThreads={sameWorktreeThreads()}
                          recentThreads={draftRecentThreads()}
                          hasTerminals={threadDialogs.terminals.hasTerminals()}
                          notice={
                            <Switch>
                              <Match when={inlineNotice() === "connection"}>
                                {connectionNotice(true)}
                              </Match>
                              <Match when={inlineNotice() === "offline"}>
                                {offlineNotice(true)}
                              </Match>
                            </Switch>
                          }
                          threadActions={threadActions.handlers}
                          onFindInThread={findInThread}
                          onOpenTerminals={openTerminals}
                          onWheelForward={forwardTimelineWheel()}
                        />

                        <Show
                          when={notices.connection.mounted() && inlineNotice() !== "connection"}
                        >
                          <div class={styles.connOverlay}>{connectionNotice(false)}</div>
                        </Show>

                        <Show
                          when={
                            notices.offline.mounted() &&
                            composerHostOffline() &&
                            inlineNotice() !== "offline"
                          }
                        >
                          <div class={styles.connOverlay}>{offlineNotice(false)}</div>
                        </Show>

                        <Show when={notices.failure.value()}>
                          {(message) => (
                            <div class={styles.connOverlay}>
                              <FloatingNotice
                                danger
                                state={notices.failure.visible() ? "open" : "closed"}
                                animated={notices.failure.animated()}
                                inert={notices.failure.exiting()}
                                action={
                                  <NoticeDismiss
                                    aria-label="Dismiss error"
                                    onClick={dismissActionFailure}
                                  />
                                }
                              >
                                {message()}
                              </FloatingNotice>
                            </div>
                          )}
                        </Show>

                        <Show when={notices.update.value()}>
                          {(notice) => {
                            const action = () =>
                              updateNoticeAction(
                                notice(),
                                appUpdates.shell,
                                appUpdates.nativeUpdateStatus(),
                              );
                            const nativeBusy = () =>
                              (notice() === "native-update-ready" ||
                                notice() === "native-update-required") &&
                              appUpdates.nativeBusy();
                            return (
                              <div class={styles.connOverlay}>
                                <FloatingNotice
                                  busy={nativeBusy()}
                                  state={notices.update.visible() ? "open" : "closed"}
                                  animated={notices.update.animated()}
                                  inert={notices.update.exiting()}
                                  action={
                                    <>
                                      <Show when={action()}>
                                        {(item) => (
                                          <NoticeAction
                                            disabled={
                                              item().kind === "reload"
                                                ? appUpdates.checking()
                                                : item().kind === "copy-command"
                                                  ? copyUpdateCommand.busy()
                                                  : item().kind === "relaunch-app" ||
                                                      item().kind === "install-native-update"
                                                    ? appUpdates.nativeBusy()
                                                    : false
                                            }
                                            done={
                                              item().kind === "copy-command"
                                                ? copyUpdateCommand.done()
                                                : false
                                            }
                                            onClick={(e) => {
                                              if (item().kind === "reload") {
                                                void appUpdates.reload();
                                              } else if (item().kind === "copy-command") {
                                                void copyUpdateCommand.start();
                                              } else if (item().kind === "open-testflight") {
                                                openExternalUrl(TESTFLIGHT_URL);
                                              } else if (item().kind === "open-releases") {
                                                openExternalUrl(RELEASES_URL);
                                              } else if (item().kind === "relaunch-app") {
                                                void appUpdates.relaunchApp().then(() => {
                                                  const err = appUpdates.nativeError();
                                                  if (err) reportActionFailure(err);
                                                });
                                              } else if (item().kind === "install-native-update") {
                                                void appUpdates.installNativeUpdate().then(() => {
                                                  const err = appUpdates.nativeError();
                                                  if (err) reportActionFailure(err);
                                                });
                                              } else if (item().kind === "open-hosts") {
                                                settings.openSettings("hosts", e.currentTarget);
                                              }
                                            }}
                                          >
                                            {item().label}
                                          </NoticeAction>
                                        )}
                                      </Show>
                                      <NoticeDismiss
                                        aria-label="Dismiss update notice"
                                        onClick={() => appUpdates.dismiss()}
                                      />
                                    </>
                                  }
                                >
                                  {updateNoticeText(
                                    notice(),
                                    appUpdates.shell,
                                    appUpdates.latestVersion(),
                                    appUpdates.nativeVersion(),
                                  )}
                                </FloatingNotice>
                              </div>
                            );
                          }}
                        </Show>

                        <WorktreeSetupBanner
                          setup={worktreeSetup}
                          open={notices.setupBannerOpen()}
                        />

                        <Show when={draftPresented()}>
                          <NewThreadCanvas
                            bottomInset={composerHeight()}
                            held={stage.holding()}
                            centered={composerCentered()}
                            onAnchor={setCanvasAnchor}
                            exitRef={(exit) => (exitCanvas = exit)}
                            forkSourceTitle={newThread.forkSourceTitle()}
                            noHarnesses={harnessBlocked()}
                            harnessSetup={
                              <LazyBoundary
                                title="Couldn't load harnesses"
                                label="Looking for harnesses"
                              >
                                <HarnessSetup
                                  client={composerScope().client()}
                                  remote={Boolean(newThread.newThreadHostId())}
                                  hostLabel={newThreadHostPicker() ? noHarnessHostLabel() : null}
                                  onOpenHarnesses={(opener) =>
                                    settings.openSettings(
                                      "harnesses",
                                      opener,
                                      composerScope().hostId(),
                                    )
                                  }
                                  onOpenHarness={(harnessId, opener) =>
                                    settings.openSettings(
                                      { tab: "harnesses", page: { harnessId } },
                                      opener,
                                      composerScope().hostId(),
                                    )
                                  }
                                  onReady={newThread.focusComposer}
                                />
                              </LazyBoundary>
                            }
                            hostSetup={hostSetupCard()}
                            hostSwitchable={Boolean(newThreadHostPicker())}
                            selector={
                              <NewThreadLocationBar
                                catalog={newThread.catalog()}
                                location={newThread.location()}
                                chosenLocation={newThread.chosenLocation()}
                                worktreeOptions={newThread.worktreeOptions()}
                                draftWorktreeOptions={newThread.draftWorktreeOptions()}
                                defaultBaseBranch={newThread.defaultBaseBranch}
                                host={draftProjectsHost()}
                                hostPicker={newThreadHostPicker()}
                                hostOnly={harnessBlocked()}
                                quietProjectCue={showHostSetup()}
                                connected={draftLocationConnected()}
                                isMobile={layout.isMobile()}
                                bottomInset={composerHeight()}
                                unavailable={newThread.locationUnavailable()}
                                openRequest={newThread.locationRequest()}
                                onSelectLocation={selectDraftLocation}
                                onDonePicker={newThread.focusComposer}
                              />
                            }
                            folder={
                              <Show when={!noProject()}>
                                <NewThreadFolderPill
                                  folders={sidebar.state().folders}
                                  folderId={draftFolderId()}
                                  onPick={pickDraftFolder}
                                  onCreateFolder={createDraftFolder}
                                  onDone={newThread.focusComposer}
                                />
                              </Show>
                            }
                          />
                        </Show>
                        <Show when={timelineMounted()}>
                          <HarnessScopeContext.Provider value={presentedScope}>
                            <Timeline
                              client={threadScope.client()}
                              clientEpoch={threadScope.epoch()}
                              threadId={daemon.selectedId()}
                              thread={selectedThread()}
                              threads={daemon.threads()}
                              skillCache={skillCache}
                              waitingActivity={waitingActivity()}
                              waitingActions={waitingActions}
                              connState={
                                selected.hostOffline() ? "reconnecting" : daemon.connState()
                              }
                              hostOffline={threadScope.offlineNotice()}
                              bottomInset={composerHeight()}
                              suppressFloatingError={
                                !hasBooted() ||
                                notices.reconnecting() ||
                                daemon.connState() === "error" ||
                                selected.hostOffline() ||
                                (notices.setupBannerOpen() &&
                                  (worktreeSetup.expanded() ||
                                    worktreeSetup.banner()?.status === "blocked" ||
                                    worktreeSetup.banner()?.status === "failed"))
                              }
                              onFloatingNoticeChange={setTimelineNotice}
                              creating={Boolean(newThread.selectedPending())}
                              creatingStatus={creatingStatus()}
                              creatingError={presentedPending()?.error ?? null}
                              onRetryCreate={() => presentedPending()?.onRetry?.()}
                              onDismissCreate={() => {
                                const id = presentedPending()?.threadId;
                                if (id) newThread.dismissFailed(id);
                              }}
                              searchOpen={searchOpen()}
                              onCloseSearch={() => setSearchOpen(false)}
                              handleRef={setTimeline}
                              stage={stage.gate}
                              offstage={draftPresented()}
                              optimistic={optimistic}
                              onReadyChange={setReadyTimelineThreadId}
                              onBeforeCachedWrite={() => composer?.flushHeight()}
                              onAtBottomChange={attention.setTimelineAtBottom}
                              onLatestReplyChange={setLatestReply}
                              isMobile={layout.isMobile()}
                              refresh={timelineRefresh()}
                              historyDiverged={divergedIds().has(daemon.selectedId() ?? "")}
                              onDismissHistoryDiverged={() =>
                                setDiverged(daemon.selectedId() ?? "", false)
                              }
                              onRewind={daemon.rewindThread}
                              onRewound={(threadId, message) =>
                                composer?.restoreMessage(threadId, message)
                              }
                              onFork={navigation.forkThread}
                              onOpenHarnesses={openTimelineHarnesses}
                              canSignInHarness={canSignInFromTimeline}
                              onSignInHarness={(harnessId, opener) => {
                                void startTimelineSignIn(harnessId, opener);
                              }}
                              tail={outOfQuotaTail}
                              onTurnStatusChange={(status) => {
                                const id = daemon.selectedId();
                                if (id && !newThread.pendingThreadIds().has(id))
                                  daemon.patchThreadStatus(id, status);
                              }}
                            />
                          </HarnessScopeContext.Provider>
                        </Show>
                        <Composer
                          client={composerScope().client()}
                          dictationClient={daemon.getClient()}
                          hostId={composerScope().hostId()}
                          clientEpoch={composerScope().epoch()}
                          thread={presentedThread()}
                          threads={daemon.threads()}
                          locations={daemon.locations()}
                          unreadThreadIds={unreadThreadIds()}
                          workingThreadIds={workingThreadIds()}
                          waitingThreadIds={waitingThreadIds()}
                          connState={daemon.connState()}
                          hostOffline={composerOfflinePlaceholder()}
                          hostLabel={draftPresented() ? null : threadHostLabel()}
                          optimistic={optimistic}
                          promptPredictions={promptPredictions}
                          latestReply={composerReply()}
                          creating={composerCreating()}
                          held={stage.holding()}
                          upcoming={upcomingThread()}
                          newThread={newThread.composerDraft()}
                          harnessCatalog={composerScope().catalog()}
                          alternateAccounts={composerScope().alternateAccounts()}
                          profiles={composerScope().profiles()}
                          harnessPrefs={sidebar.state().providerPrefs}
                          onHarnessSwitched={(harnessId, pref) =>
                            sidebar.mutate((s) => recordHarnessPref(s, harnessId, pref))
                          }
                          noHarnesses={composerNoHarnesses()}
                          onHeightChange={setComposerHeight}
                          centerAnchor={composerAnchor()}
                          handleRef={(handle) => (composer = handle)}
                          onDictatingChange={setDictating}
                          onFocusChange={setComposerFocused}
                          readSentPrompts={(threadId) =>
                            timeline()?.readSentPrompts(threadId) ?? []
                          }
                          skillCache={skillCache}
                          onEngage={attention.markThreadRead}
                          dropZone={stageEl()}
                        />
                      </div>
                    </div>
                  </div>
                </div>
                <Show when={layout.leftSidebarGliding()}>
                  <div
                    ref={(el) => {
                      layout.refs.leftDivider(el);
                      onCleanup(() => layout.refs.leftDivider(undefined));
                    }}
                    class={`${styles.glideDivider} ${styles.glideDividerLeft}`}
                    data-glide-divider="left"
                    aria-hidden="true"
                  />
                </Show>
                <Show when={layout.rightSidebarGliding()}>
                  <div
                    ref={(el) => {
                      layout.refs.rightDivider(el);
                      onCleanup(() => layout.refs.rightDivider(undefined));
                    }}
                    class={`${styles.glideDivider} ${styles.glideDividerRight}`}
                    data-glide-divider="right"
                    aria-hidden="true"
                  />
                </Show>
              </main>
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
                    details={details}
                    held={stage.holding()}
                    newThreadOpen={draftPresented()}
                    recentThreads={draftRecentThreads()}
                    sameWorktreeThreads={sameWorktreeThreads()}
                    onSelectThread={(id) => navigation.selectThread(id)}
                    onOpenSubagent={threadDialogs.openSubagent}
                    onOpenFiles={openFiles}
                    onOpenGit={locationGit.openGit}
                    glide={
                      layout.rightSidebarGliding()
                        ? layout.rightSidebarSlot()
                          ? "in"
                          : "out"
                        : undefined
                    }
                    onClick={onMainClick}
                  />
                </>
              </Show>
            </div>
            <AppOverlays
              daemon={daemon}
              sidebar={sidebar}
              layout={layout}
              navigation={navigation}
              newThread={newThread}
              locationGit={locationGit}
              threadDialogs={threadDialogs}
              settings={settings}
              attention={attention}
              peek={peek}
              peekScope={peekScope}
              threadLookup={threadLookup}
              harnessSubagents={harnessSubagents}
              harnessCatalog={harnessCatalog}
              usage={usage}
              apiKeys={apiKeys}
              skillCache={skillCache}
              appUpdates={appUpdates}
              readyThread={readyThread}
              selectedThread={selectedThread}
              overlays={overlays}
              bootPhase={boot.phase}
              splashError={boot.splashError}
              summarizeThread={threadLinks.summarizeThread}
              onOpenPeekedThread={threadLinks.openThread}
              onDialogClick={onDialogClick}
            />
          </InvokedSubagentContext.Provider>
        </PrWatchContext.Provider>
      </InstructionsContext.Provider>
    </PrimaryHostContext.Provider>
  );
}
