import { createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import { asHostId } from "../daemon/hostRef";
import { t } from "../i18n/runtime";
import { LOCAL_FILE_ORIGIN, type FileOrigin } from "../media/filePreview";
import { modalLayers, popoverOpener } from "../interaction/overlay";
import { announcePolite } from "../interaction/liveAnnouncement";
import { copyText } from "../platform/clipboard";
import { bindThreadLinks, setThreadLinkHandler } from "../threads/threadLinks";
import { createAppBoot } from "../boot";
import { createBootBarrier, type BootGate } from "../bootBarrier";
import { resolveTopBar } from "./layout";
import { resolveDraftSidebarInfo } from "../locations/newThreadSidebar";
import { primaryHostConfigStore } from "../daemon/hostConfigStore";
import { createAppUpdateLifecycle } from "./appUpdateLifecycle";
import { canDictate } from "../dictation/dictationSupport";
import { dictationAvailable } from "../dictation/hostDictation";
import { getDictationConfigStore } from "../dictation/dictationConfigStore";
import { actionFailure, reportActionFailure } from "../actionFailure";
import { createShellLayout } from "./shellLayout";
import { createThreadDialogs } from "../threads/threadDialogs";
import { createTopOverlayStack } from "../timeline/timelineEffects";
import { createAppOverlayStore } from "./appOverlays";
import { createAppShortcuts } from "./appShortcuts";
import { createContentClickHandler } from "./contentClicks";
import { createThreadLinkRouting } from "../threads/threadLinkRouting";
import { createSettingsController } from "../settings/settingsController";
import {
  sanitizeVisualDraftText,
  setVisualDialogHandler,
  setVisualDraftHandler,
  type VisualDraftRequest,
} from "../visuals/visualInteract";
import { guardFileDrops } from "../composer/fileDrop";
import { createFleetUpdates } from "../daemon/fleetUpdates";
import { invokedSubagentsForStage } from "../threads/invokedSubagentContext";
import {
  createAppNotices,
  createInlineNotice,
  type OfflineHostNotice,
  scopeOfflineNotice,
  resolveForegroundOfflineTarget,
  resolveOpenHostsReturnFocus,
  suppressesQuietConnection,
} from "./appNotices";
import { createKeyedSignal } from "../interaction/reactive";
import { createPresence, PRESENCE_EXIT_MS } from "../motion/presence";
import type { InstructionsStore } from "../settings/instructionsStore";
import type { CoreRuntime } from "./coreRuntime";
import type { WorkspaceRuntime } from "./workspaceRuntime";

export function createShellRuntime(core: CoreRuntime, model: WorkspaceRuntime) {
  const { daemon, sidebar, hostRegistry, harnessCatalog } = core;
  const { swarms, workflows, prWatch, instructions } = core.pluginFeatures;
  const { newThread, readyThread, readyThreadId, harnessBlocked, stageView } = model;
  const { timeline } = core.controls;
  const overlays = createAppOverlayStore();
  const initialGates: BootGate[] = [];
  const bootBarrier = createBootBarrier(overlays.splashMounted, initialGates);
  const boot = createAppBoot({
    daemon,
    sidebarSettled: stageView.sidebarSettled,
    readyTimelineThreadId: stageView.readyTimelineThreadId,
    inDraft: newThread.newThreadOpen,
    stageSettled: bootBarrier.settled,
    splashMounted: overlays.splashMounted,
  });
  const { hasBooted } = boot;
  const layout = createShellLayout({
    hasBooted,
    hasThread: () => Boolean(readyThread()),
    hasDraft: () =>
      newThread.newThreadOpen()
        ? !harnessBlocked() &&
          resolveDraftSidebarInfo(
            newThread.location(),
            newThread.catalog(),
            newThread.worktreeOptions(),
          ) !== null
        : newThread.selectedPending()?.phase !== "failed" &&
          Boolean(newThread.selectedPending()?.input.sidebarInfo),
    hasEmptyDraft: () => newThread.newThreadOpen() && !harnessBlocked(),
    readyThreadId,
  });

  const workspace = model.present(layout, hasBooted, overlays.splashMounted);
  createEffect(overlays.quickSwitcherOpen, (open) => {
    workspace.harnessSubagents.setAllThreadsRequired(open);
  });
  const {
    navigation,
    peek,
    stage,
    locationGit,
    worktreeSetup,
    currentLocation,
    threadLookup,
    unreadThreadIds,
    threadScope,
    peekScope,
    returnTarget,
    presentedReadyThread,
    presentedThread,
    presentedPending,
    presentedNode,
    presentedReturnTarget,
    hasRightSidebarContent,
    draftPresented,
    composerScope,
    openSubagent,
    selectSubagentThread,
  } = workspace;
  const gates = [
    {
      id: "harness-catalog",
      ready: () => {
        const inDraft = newThread.newThreadOpen();
        const activeRemoteHost = inDraft ? newThread.newThreadHostId() : threadScope.hostId();
        if (activeRemoteHost) {
          const online = inDraft ? newThread.draftHostOnline() : threadScope.client() !== null;
          return (
            !online ||
            (inDraft ? newThread.hostScope : workspace.presentedScope).remoteCatalogLoaded()
          );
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
      id: "dictation",
      ready: () => !canDictate() || getDictationConfigStore().loaded(),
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
  ];
  initialGates.push(...gates);
  createEffect(
    worktreeSetup.worktreeId,
    () => {
      overlays.closeWorktreeSetup();
    },
    { defer: true },
  );
  const dialogs = createThreadDialogs({
    daemon,
    newThread,
    readyThread,
    readyThreadId,
    threadLocation: locationGit.threadLocation,
  });
  const settings = createSettingsController({
    daemon,
    sidebar,
    hostRegistry,
    currentLocation,
    canOpenThread: navigation.isSelectable,
    openThread: (id) => navigation.selectThread(id, true),
    beforeOpen: () => {
      locationGit.closeForSettings();
      dialogs.closeForSettings();
      layout.closeMobileLeftSidebar();
    },
    isMobile: layout.isMobile,
  });

  const threadDialogs = {
    ...dialogs,
    closeTerminal: () => {
      const verify = dialogs.closeTerminal();
      if (verify)
        settings.openSettings({ tab: "harnesses", page: verify.page }, null, verify.targetHostId);
    },
  };
  const openTerminals = (returnFocusEl: HTMLElement, byKeyboard = false) => {
    layout.closeMobileLeftSidebar();
    threadDialogs.openTerminal(null, returnFocusEl, byKeyboard);
  };

  const [searchOpen, setSearchOpen] = createKeyedSignal(readyThreadId, () => false);
  const [searchMotion, setSearchMotion] = createSignal<"none" | undefined>(undefined);
  const searchPresence = createPresence(searchOpen, () =>
    searchMotion() === "none" ? 0 : PRESENCE_EXIT_MS,
  );
  const findInThread = (byKeyboard = false) => {
    if (stage.holding()) return;
    layout.closeMobileLeftSidebar();
    if (searchOpen()) timeline()?.focusSearch();
    else {
      setSearchMotion(byKeyboard ? "none" : undefined);
      setSearchOpen(true);
    }
  };
  const openQuickSwitcher = (byKeyboard: boolean) => {
    layout.closeMobileLeftSidebar();
    overlays.setQuickSwitcherOpen(true, byKeyboard);
  };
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
        (a !== null &&
          b !== null &&
          a.start === b.start &&
          a.history === b.history &&
          a.title === b.title &&
          a.end === b.end),
    },
  );
  const updates = createAppUpdateLifecycle({
    fleet: createFleetUpdates(hostRegistry.pluginHosts),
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

  const topOverlays = createTopOverlayStack();
  const stageOfflineHost = createMemo<OfflineHostNotice | null>(() => {
    if (!draftPresented() && timeline()?.offlinePaneOpen()) return null;
    return scopeOfflineNotice(composerScope());
  });
  const hasModal = createMemo(() => modalLayers().length > 0);
  const mobileDrawerOpen = createMemo(() => layout.isMobile() && layout.mobileLeftSidebarOpen());

  const topModal = createMemo(() => modalLayers().at(-1));
  const activeOfflineHost = createMemo<OfflineHostNotice | null>(() => {
    const source = resolveForegroundOfflineTarget({
      topModal: topModal(),
      drawerForeground: mobileDrawerOpen(),
    });
    if (source.kind === "stage") return stageOfflineHost();
    if (source.kind === "none") return null;
    if (source.kind === "notice") return source.notice;

    const presentation = hostRegistry.get(source.hostId).offlinePresentation();
    return presentation
      ? {
          message: presentation.message,
          busy: presentation.kind !== "offline",
          connecting: presentation.kind === "connecting",
        }
      : null;
  });

  const timelineNotice = createMemo(() => timeline()?.floatingNoticeOpen() ?? false);
  const suppressQuietConnection = createMemo(() => suppressesQuietConnection(topModal()));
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
    return (
      bar.title || ((bar.start || bar.history || bar.end) && layout.widthBesideLeftSidebar() < 820)
    );
  });
  const stageHasStatusNotice = createMemo(
    () =>
      notices.connection.value() !== null ||
      notices.failure.value() !== null ||
      stageOfflineHost() !== null,
  );

  const onOpenHosts = (opener: HTMLElement) =>
    settings.openSettings("hosts", resolveOpenHostsReturnFocus(topModal(), opener));
  onSettled(() => guardFileDrops(window));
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

    if (
      workspace.appendVisualDraft(request.threadId, text, () => {
        if (request.fromDialog) overlays.closeVisualDialog({ restoreFocus: false });
      })
    )
      return;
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
  const [workflowTarget, setWorkflowTarget] = createSignal<{ thread: string; id: string } | null>(
    null,
  );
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

  const rightSidebarActions = {
    onOpenSubagent: openSubagent,
    onSelectThread: selectSubagentThread,
    onPeekThread: peek.peek,
    onOpenGit: locationGit.openGit,
    onOpenFiles: openFiles,
    onOpenHeartbeat: overlays.openHeartbeat,
    onOpenSetup: overlays.openWorktreeSetup,
  };
  const invokedSubagents = {
    ...invokedSubagentsForStage(workspace),
    catalogForHost: threadLinks.catalogForHost,
  };
  const instructionActions: InstructionsStore = {
    ...instructions,
    open: (page, opener, byKeyboard) =>
      settings.openSettings(
        { tab: "instructions", page },
        (opener ? popoverOpener(opener) : undefined) ?? opener ?? null,
        undefined,
        byKeyboard,
      ),
  };
  const shell = {
    core,
    workspace,
    layout,
    settings,
    threadDialogs,
    overlays,
    updates,
    whatsNew: __REN_WHATS_NEW_META__,
    pluginFeatures: {
      swarms,
      workflows: workflowContext,
      prWatch,
      instructions: instructionActions,
      invokedSubagents,
    },
    notices,
    inlineNotice,
    hasModal,
    suppressQuietConnection,
    topOverlays,
    noticeBelowBar,
    stageHasStatusNotice,
    stageSearchOpen: searchPresence.mounted,
    searchOpen,
    searchMotion,
    closeSearch: () => setSearchOpen(false),
    boot,
    bootBarrier,
    topBar,
    onOpenHosts,
    findInThread,
    openQuickSwitcher,
    rightSidebarActions,
    onOpenTerminals: openTerminals,
    onContentClick,
    summarizeThread: threadLinks.summarizeThread,
    onOpenPeekedThread: (id: string) => {
      if (swarms.target()) swarms.close();
      threadLinks.openThread(id);
    },
  };

  createAppShortcuts({ hasBooted, canDictate: dictationAvailable, workspace, shell });
  return shell;
}
