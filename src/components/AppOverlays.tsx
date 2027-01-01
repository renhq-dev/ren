import { createMemo, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import type { RenAgentPermissionResponse } from "@ren/client";
import { dismissActionFailure } from "../lib/actionFailure";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { t } from "../lib/i18n/runtime";
import {
  dismissFloatingNotice,
  dismissSwipedFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusablesInScope,
  focusFirstAvailable,
  queryComposerInput,
} from "../lib/interaction/focusHandoff";
import { topModalPanel } from "../lib/interaction/overlay";
import { Keyed } from "../lib/keyed";
import { fileReadHostId, type FileOrigin } from "../lib/media/filePreview";
import { createPresenceValue } from "../lib/motion/presence";
import { createAnimationFrames } from "../lib/platform/clock";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import { createGlobalNoticeClearance } from "../lib/shell/appNotices";
import type {
  QuickSwitcherAction,
  QuickSwitcherInput,
  QuickSwitcherItem,
} from "../lib/shell/quickSwitcher";
import { useAppContext } from "./AppContext";
import { GitDialog } from "./git/GitDialog";
import { SettingsDialog } from "./settings/SettingsDialog";
import { QuickSwitcher } from "./sidebar/QuickSwitcher";
import { SwarmOverlay } from "./swarm/SwarmOverlay";
import { TerminalDialog } from "./terminals/TerminalDialog";
import { ArchiveWarningDialogHost } from "./thread/ArchiveWarningDialog";
import { HeartbeatDialog } from "./thread/HeartbeatDialog";
import { ThreadPeekDialog } from "./thread/ThreadPeekDialog";
import { WorktreeSetupDialog } from "./thread/WorktreeSetupDialog";
import { FilePreviewDialog } from "./timeline/FilePreviewDialog";
import { VisualDialog } from "./timeline/VisualDialog";
import { ContextMenuHost } from "./shell/ContextMenu";
import { MediaViewer } from "./media/MediaViewer";
import { LinkPreview } from "./shell/LinkPreview";
import { NameDialogHost } from "./shell/NameDialog";
import { SplashScreen } from "./shell/SplashScreen";
import { NoticeDismiss } from "./ui/Callout";
import { FloatingNotice, NoticeAction } from "./ui/Notice";
import { TooltipHost } from "./shell/TooltipHost";
import { WhatsNewDialog } from "./whatsNew/WhatsNewDialog";
import styles from "../App.module.css";

export function AppOverlays() {
  const app = useAppContext();
  const frames = createAnimationFrames();
  const copiedNoticePresence = createPresenceValue(app.overlays.copiedNotice);
  const mediaViewerItem = createMemo(() => {
    const gallery = app.overlays.mediaViewerGallery();
    return gallery ? (gallery.items[gallery.index] ?? null) : null;
  });
  const fileClient = (target: { origin: FileOrigin } | null | undefined) => {
    if (!target) return null;
    const hostId = fileReadHostId(target.origin);
    return hostId ? app.daemon.getClientForHost(hostId) : app.daemon.getClient();
  };
  const mediaViewerReadFile = createMemo(() => {
    const file = mediaViewerItem()?.file;
    if (!fileReadHostId(file?.origin) && app.daemon.connState() !== "connected") {
      return null;
    }
    return fileClient(file)?.readFile ?? null;
  });
  const filePreviewClient = createMemo(() => fileClient(app.overlays.filePreview()));
  const filePreviewReadFile = createMemo(() => filePreviewClient()?.readFile ?? null);
  const filePreviewListDirectory = createMemo(() => filePreviewClient()?.listDirectory ?? null);
  const filePreviewConnected = createMemo(
    () =>
      app.daemon.connState() === "connected" &&
      (!fileReadHostId(app.overlays.filePreview()?.origin) || filePreviewClient() !== null),
  );
  const primaryConnected = createMemo(() => app.daemon.connState() === "connected");
  const selectedCwd = createMemo(() => app.selectedThread()?.cwd ?? null);
  const reconnecting = createMemo(() => app.daemon.connState() === "reconnecting");
  const { connection, offline, failure } = app.notices;
  const inlineInBar = createMemo(() => !app.hasModal() && app.inlineNotice() !== null);
  const inlineInPortal = createMemo(() => app.hasModal() && app.inlineNotice() !== null);
  const showConnectionNotice = createMemo(() => {
    const notice = connection.value();
    if (!notice) return false;
    if (inlineInBar() && app.inlineNotice() === "connection") return false;
    if (app.suppressQuietConnection() && notice.actions.length === 0) return false;
    return true;
  });
  const showOfflineNotice = createMemo(
    () => offline.value() !== null && !(inlineInBar() && app.inlineNotice() === "offline"),
  );
  const showFailureNotice = createMemo(() => failure.value() !== null);
  const hasGlobalStatusNotice = createMemo(
    () => showConnectionNotice() || showOfflineNotice() || showFailureNotice(),
  );
  const statusNoticeVisible = createMemo(
    () =>
      (showConnectionNotice() && connection.visible()) ||
      (showOfflineNotice() && offline.visible()) ||
      (showFailureNotice() && failure.visible()),
  );
  const observeStageNotice = createMemo(() => app.stageHasStatusNotice() && statusNoticeVisible());
  const observeDialogClearance = createGlobalNoticeClearance(statusNoticeVisible);
  let globalNoticesEl: HTMLDivElement | undefined;
  const restoreNoticeFocus = () => {
    const modal = topModalPanel();
    const drawer =
      !modal && app.layout.isMobile() && app.layout.mobileLeftSidebarOpen()
        ? app.layout.aside()
        : undefined;
    const main = app.layout.main();
    focusFirstAvailable(
      [
        findNextNoticeAction(globalNoticesEl),
        ...(modal ? [...focusablesInScope(modal), modal] : []),
        ...(drawer
          ? [
              drawer.querySelector<HTMLElement>('[aria-current="page"]'),
              ...focusablesInScope(drawer),
              drawer,
            ]
          : []),
        ...(!modal && !drawer
          ? [findComposerInput(main), main?.querySelector<HTMLElement>("[data-timeline-scroll]")]
          : []),
      ],
      { reveal: true },
    );
  };
  const handleSwipeFailure = (el?: HTMLElement) => {
    dismissSwipedFloatingNotice(el, dismissActionFailure, restoreNoticeFocus);
  };
  const quickSwitcherItems = createMemo<QuickSwitcherInput | QuickSwitcherItem[]>(() => {
    if (!app.overlays.quickSwitcherOpen()) return [];
    const { daemon } = app;
    return {
      sections: app.navigation.sidebarSections(),
      threadFolders: app.newThread.effectiveSidebarState().agentFolders,
      catalog: app.newThread.primaryCatalog(),
      remoteCatalogs: daemon.hostPool.multiHostActive()
        ? daemon.hostPool.connectedChannels().map((channel) => ({
            serverId: channel.hostId,
            hostLabel: daemon.hostPool.hostLabelFor(channel.hostId),
            catalog: app.newThread.catalogForHost(channel.hostId),
          }))
        : undefined,
      currentThreadId: app.navigation.routeThreadId(),
      primaryHostLabel: daemon.hostPool.multiHostActive()
        ? daemon.hostPool.hostLabelFor(null)
        : null,
      keyHostLabelFor: daemon.hostPool.multiHostActive()
        ? (key) => {
            const hostId = hostIdFromKey(key);
            return hostId ? daemon.hostPool.hostLabelFor(hostId) : null;
          }
        : undefined,
      harnessSubagentsFor: app.harnessSubagents.forThread,
      terminals: app.threadDialogs.terminals.list().map((terminal) => ({
        terminal,
        location: app.threadDialogs.terminals.summarizeLocation(terminal),
      })),
      hasRightSidebarContent: Boolean(app.readyThread()) || app.locationGit.draft() !== null,
      canToggleRightSidebar: app.layout.rightSidebarAvailable(),
      hasGit: app.locationGit.hasGit(),
      hasThread: Boolean(app.readyThread()),
      hasWhatsNew: app.whatsNew !== null,
      canFocusComposer: queryComposerInput(app.layout.main()) !== null,
    };
  });

  const focusThreadsPane = () => {
    const { layout } = app;
    if (layout.isMobile() && !layout.mobileLeftSidebarOpen()) {
      layout.toggleLeftSidebar("shortcut");
    } else if (!layout.isMobile() && !layout.leftSidebarOpen()) {
      layout.openLeftSidebar("shortcut");
    }
    frames.schedule(() => {
      const aside = layout.aside();
      if (!aside) return;
      const current = aside.querySelector<HTMLElement>('[aria-current="page"]');
      focusFirstAvailable([current, ...focusablesInScope(aside)], { reveal: true });
    });
  };
  const focusTimelinePane = () => {
    const { layout } = app;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      const timeline = main?.querySelector<HTMLElement>("[data-timeline-scroll]");
      focusFirstAvailable([timeline, main]);
    });
  };
  const focusComposerPane = () => {
    const { layout, newThread } = app;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      if (newThread.newThreadOpen()) newThread.focusComposer();
      const main = layout.main();
      const input = queryComposerInput(main);
      focusFirstAvailable([input, ...focusablesInScope(main), main]);
    });
  };
  const focusRightSidebar = () => {
    const { layout } = app;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.openRightSidebar("shortcut");
    if (layout.rightSidebarDockable()) {
      frames.schedule(() => {
        const right = layout.rightAside();
        if (!right) return;
        focusFirstAvailable([...focusablesInScope(right), right], { reveal: true });
      });
    }
  };
  const switcherActions: Record<QuickSwitcherAction, (byKeyboard: boolean) => void> = {
    newThread: () => app.navigation.openNewThread(),
    nextAttention: () => {
      const nextId = app.navigation.nextAttentionThreadId();
      if (nextId) app.navigation.selectThread(nextId, true);
    },
    focusThreads: focusThreadsPane,
    focusTimeline: focusTimelinePane,
    focusComposer: focusComposerPane,
    focusRightSidebar,
    toggleLeftSidebar: () => app.layout.toggleLeftSidebar(),
    toggleRightSidebar: () => app.layout.toggleRightSidebar(),
    openGitChanges: (keyboard) => app.locationGit.openGit("changes", null, keyboard),
    openTerminals: (keyboard) => app.threadDialogs.openTerminal(null, null, keyboard),
    openSchedules: (keyboard) => app.settings.openSettings("schedules", null, undefined, keyboard),
    openShortcuts: (keyboard) => app.settings.openSettings("shortcuts", null, undefined, keyboard),
    openWhatsNew: (keyboard) => app.onOpenWhatsNew(null, keyboard),
    checkForUpdates: () => app.onCheckForUpdates(),
    openSettings: (keyboard) => app.settings.openSettings(null, null, undefined, keyboard),
  };

  const runSwitcherItem = (item: QuickSwitcherItem, byKeyboard = false) => {
    if (item.kind === "thread") {
      app.navigation.selectThread(item.threadId, true);
    } else if (item.kind === "harnessSubagent") {
      app.peek.peekHarness(item.parentThreadId, item.subagentId, byKeyboard, null);
    } else if (item.kind === "folder") {
      app.sidebar.expandFolder(item.folderId);
      app.layout.revealFolder(item.folderId, { focus: true });
    } else if (item.kind === "project") app.navigation.openLocation(item.location);
    else if (item.kind === "terminal")
      app.threadDialogs.openTerminal(item.terminalId, null, byKeyboard);
    else switcherActions[item.action](byKeyboard);
  };

  const gitBranch = createMemo(() => app.locationGit.location()?.branch ?? null);
  const aheadCount = createMemo(() => app.locationGit.location()?.aheadCount ?? 0);
  const behindCount = createMemo(() => app.locationGit.location()?.behindCount ?? 0);
  const historyBinding = {
    get client() {
      return primaryConnected() ? app.daemon.getClient() : null;
    },
    get peers() {
      const { hostPool } = app.daemon;
      return hostPool.connectedChannels().map(({ hostId, client }) => ({
        hostId,
        client,
        label: hostPool.hostLabelFor(hostId),
      }));
    },
    onResume: (thread: Parameters<AppDaemonStore["resumeThread"]>[0]) =>
      app.daemon.resumeThread(thread),
    onRestore: (worktree: Parameters<AppDaemonStore["restoreWorktree"]>[0]) =>
      app.daemon.restoreWorktree(worktree),
    onImport: (session: Parameters<AppDaemonStore["importSession"]>[0]) =>
      app.daemon.importSession(session),
    onOpenThread: (id: string) => app.navigation.selectThread(id, true),
    onOpenWorktree: (worktree: { id: string }) =>
      app.navigation.openLocation({ kind: "workspace", workspaceId: worktree.id }),
    get hostLabel() {
      return app.daemon.hostPool.multiHostActive() ? app.daemon.hostPool.hostLabelFor(null) : null;
    },
  };

  const respondToPeekPermission = async (
    id: string,
    requestId: string,
    response: RenAgentPermissionResponse,
  ) => {
    const client = app.daemon.getClientForThread(id);
    if (!client) throw new Error(t("errors.common.hostOffline"));
    app.attention.markThreadRead(id);
    await client.respondToPermission(id, requestId, response);
  };
  const restorePeekThread = async (thread: Parameters<AppDaemonStore["resumeThread"]>[0]) => {
    await app.daemon.resumeThread(thread);
  };
  const refreshAccounts = async () => {
    app.harnessCatalog.refresh();
    await Promise.allSettled([app.daemon.profiles.refresh(), app.usage.refreshAll()]);
  };
  const heartbeatReturnFocus = () => {
    const origin = app.overlays.heartbeatReturnFocus();
    return origin?.isConnected
      ? origin
      : document.querySelector<HTMLElement>('[data-focus-key="right-sidebar"]');
  };
  const worktreeSetupReturnFocus = () => {
    const origin = app.overlays.worktreeSetupReturnFocus();
    if (origin?.isConnected) return origin;
    const rightAside = app.layout.rightAside();
    const trigger = rightAside?.querySelector<HTMLElement>("[data-worktree-setup-trigger]");
    if (trigger?.isConnected) return trigger;
    return document.querySelector<HTMLElement>('[data-focus-key="right-sidebar"]');
  };

  return (
    <>
      <ContextMenuHost />
      <TooltipHost />
      <LinkPreview />
      <MediaViewer
        image={mediaViewerItem()}
        items={app.overlays.mediaViewerGallery()?.items}
        index={app.overlays.mediaViewerGallery()?.index}
        readFile={mediaViewerReadFile()}
        onIndexChange={app.overlays.showMediaViewerItem}
        onClose={app.overlays.closeMediaViewer}
      />
      <FilePreviewDialog
        target={app.overlays.filePreview()}
        isMobile={app.layout.isMobile()}
        byKeyboard={app.overlays.filePreviewByKeyboard()}
        readFile={filePreviewReadFile()}
        listDirectory={filePreviewListDirectory()}
        connected={filePreviewConnected()}
        getReturnFocusEl={app.overlays.filePreviewReturnFocus}
        onOpenMediaViewer={app.overlays.openMediaViewer}
        onClose={app.overlays.closeFilePreview}
      />
      <VisualDialog
        target={app.overlays.visualDialog()}
        isMobile={app.layout.isMobile()}
        restoreFocus={app.overlays.visualDialogRestoreFocus()}
        onClose={() => app.overlays.closeVisualDialog()}
      />
      <WhatsNewDialog
        open={app.overlays.whatsNewOpen()}
        meta={app.whatsNew}
        isMobile={app.layout.isMobile()}
        byKeyboard={app.overlays.whatsNewByKeyboard()}
        getReturnFocusEl={app.getWhatsNewReturnFocus}
        onClick={app.onContentClick}
        onDisplayed={app.onWhatsNewViewed}
        onClose={app.overlays.closeWhatsNew}
      />
      <QuickSwitcher
        open={app.overlays.quickSwitcherOpen()}
        byKeyboard={app.overlays.quickSwitcherByKeyboard()}
        isMobile={app.layout.isMobile()}
        items={quickSwitcherItems()}
        currentThreadId={app.navigation.routeThreadId()}
        history={historyBinding}
        onClose={(promoted) => {
          app.overlays.setQuickSwitcherOpen(false);
          if (promoted && app.newThread.newThreadOpen()) {
            app.newThread.focusComposer();
          }
        }}
        onSelect={runSwitcherItem}
        onPeekThread={(threadId, byKeyboard, returnFocusEl) =>
          app.peek.peek(threadId, byKeyboard, returnFocusEl)
        }
      />
      <SwarmOverlay
        env={{
          daemon: app.daemon,
          mobile: app.layout.isMobile,
          catalog: (host) => (host === app.threadScope.hostId() ? app.threadScope.catalog() : []),
          peek: app.peek.peek,
          onContentClick: app.onContentClick,
          onSwarmGitOfflinePaneChange: app.setSwarmGitOfflinePane,
        }}
      />
      <GitDialog
        view={app.locationGit.changesView()}
        diff={app.locationGit.locationDiff}
        host={app.locationGit.host()}
        history={app.locationGit.gitHistory}
        branch={gitBranch()}
        ahead={aheadCount()}
        behind={behindCount()}
        isMobile={app.layout.isMobile()}
        motion={app.locationGit.changesMotion()}
        getReturnFocusEl={app.locationGit.changesReturnFocus}
        onViewChange={app.locationGit.setChangesView}
        onOfflinePaneChange={app.setGitOfflinePane}
        onClose={app.locationGit.closeChanges}
      />
      <HeartbeatDialog
        target={app.overlays.heartbeat()}
        getClientForHost={(hostId) => {
          app.daemon.epochForHost(hostId);
          return primaryConnected() ? app.daemon.getClientForHost(hostId) : null;
        }}
        bgItems={() => app.threadActivity.bgItems()}
        isMobile={app.layout.isMobile()}
        byKeyboard={app.overlays.heartbeatByKeyboard()}
        getReturnFocusEl={heartbeatReturnFocus}
        onClose={app.overlays.closeHeartbeat}
      />
      <Show when={app.worktreeSetup}>
        {(setup) => (
          <WorktreeSetupDialog
            open={app.overlays.worktreeSetupOpen()}
            setup={setup()}
            worktreeName={app.worktreeName?.() ?? null}
            hostId={app.worktreeHostId?.()}
            remote={app.rightSidebar.remote()}
            isMobile={app.layout.isMobile()}
            byKeyboard={app.overlays.worktreeSetupByKeyboard()}
            getReturnFocusEl={worktreeSetupReturnFocus}
            onClose={app.overlays.closeWorktreeSetup}
          />
        )}
      </Show>
      <TerminalDialog
        store={app.threadDialogs.terminals}
        suppressLocalNotices={app.notices.connectivityHolds}
        isMobile={app.layout.isMobile()}
        motion={app.threadDialogs.terminalMotion()}
        signInSession={app.threadDialogs.pendingSignIn()}
        onRetrySignIn={app.threadDialogs.retrySignIn}
        getReturnFocusEl={app.threadDialogs.terminalReturnFocus}
        onClose={app.threadDialogs.closeTerminal}
      />
      <ThreadPeekDialog
        peek={app.peek}
        stageThreadId={app.presentedId()}
        lookup={app.threadLookup}
        scope={app.peekScope}
        host={app.daemon.hostPool.hostInfoFor(app.peekScope.hostId())}
        connState={app.daemon.connState()}
        threads={app.daemon.threads()}
        skillCache={app.skillCache}
        isMobile={app.layout.isMobile()}
        summarize={app.summarizeThread}
        harness={{
          resolve: (parentThreadId, subagentId) =>
            app.harnessSubagents.forThread(parentThreadId).find((s) => s.id === subagentId) ?? null,
          clientFor: (parentThreadId) => app.daemon.getClientForThread(parentThreadId),
          cwdFor: (parentThreadId) =>
            app.daemon.threads().find((t) => t.id === parentThreadId)?.cwd ?? selectedCwd(),
          subscriptionFor: (parentThreadId) => app.harnessSubagents.subscription(parentThreadId),
          onTimeline: app.harnessSubagents.onTimeline,
          onRecover: app.harnessSubagents.recover,
        }}
        canOpen={app.navigation.isSelectable}
        onOpen={app.onOpenPeekedThread}
        onTurnStatusChange={(id, status) => {
          if (!app.newThread.pendingThreadIds().has(id)) app.daemon.patchThreadStatus(id, status);
        }}
        onRespond={respondToPeekPermission}
        onRestore={restorePeekThread}
        onOfflinePaneChange={app.setPeekOfflinePane}
        onClick={app.onContentClick}
      />
      <SettingsDialog
        open={app.settings.open()}
        isMobile={app.layout.isMobile()}
        motion={app.settings.motion()}
        tab={app.settings.tab()}
        onTabChange={app.settings.setTab}
        onClose={app.settings.close}
        getReturnFocusEl={app.settings.returnFocus}
        restoreFocus={app.settings.restoreFocus()}
        onBeforeClose={app.settings.guard}
        onRequestDialogClose={app.settings.completeDiscard}
        harnessCatalog={app.settings.harnessCatalog()}
        primaryHarnessCatalog={app.harnessCatalog.catalog()}
        alternateAccounts={app.settings.alternateAccounts()}
        usageReports={app.usage.primaryReports()}
        apiKeys={app.apiKeys}
        hosts={app.settings.hosts}
        hostScope={app.settings.hostScope()}
        primaryClient={app.settings.primaryClient()}
        primaryConnected={primaryConnected()}
        onSignInAccount={(request) => {
          const targetHostId = app.settings.selectedHostId();
          app.settings.close();
          app.threadDialogs.startSignIn(request, targetHostId);
        }}
        onAccountsChanged={refreshAccounts}
        entryPage={app.settings.entryPage()}
        onEntryPageShown={app.settings.clearEntryPage}
        projectDefaults={app.settings.projectDefaults}
        client={app.settings.client()}
        connected={app.settings.connected()}
        onRegisterCloseGuard={app.settings.registerCloseGuard}
        appUpdates={app.appUpdates}
        onShowUpdateInSidebar={app.onShowUpdateInSidebar}
        onWhatsNewViewed={app.onWhatsNewViewed}
        onClick={app.onContentClick}
        schedulesForHost={app.settings.schedulesForHost}
        profiles={app.settings.profiles}
      />
      <NameDialogHost sheet={app.layout.isMobile()} />
      <ArchiveWarningDialogHost sheet={app.layout.isMobile()} />
      <Portal>
        <Show when={hasGlobalStatusNotice() || copiedNoticePresence.value()}>
          <div
            ref={(el) => {
              globalNoticesEl = el;
            }}
            class={styles.globalNoticeOverlay}
            data-global-notices=""
            data-left-open={!app.layout.isMobile() && app.layout.leftSidebarOpen() ? "" : undefined}
            data-right-open={
              !app.layout.isMobile() && app.layout.rightSidebarSlot() ? "" : undefined
            }
            data-top-bar={app.topBar() ? "" : undefined}
            data-top-bar-title={app.topBar()?.title ? "" : undefined}
            data-notice-below-bar={app.noticeBelowBar() ? "" : undefined}
            data-search-open={app.stageSearchOpen() ? "" : undefined}
            data-inline-slot={
              inlineInPortal() &&
              ((app.inlineNotice() === "connection" && showConnectionNotice()) ||
                (app.inlineNotice() === "offline" && showOfflineNotice()))
                ? ""
                : undefined
            }
          >
            <Show when={hasGlobalStatusNotice()}>
              <div
                ref={[app.topOverlays.createObserver(observeStageNotice), observeDialogClearance]}
                class={styles.globalNoticeStack}
              >
                <Show when={showConnectionNotice() ? connection.value() : null}>
                  {(notice) => (
                    <FloatingNotice
                      inline={inlineInPortal() && app.inlineNotice() === "connection"}
                      danger={notice().danger}
                      busy={notice().busy}
                      state={connection.visible() ? "open" : "closed"}
                      animated={connection.animated()}
                      inert={connection.exiting()}
                      action={
                        <Keyed each={notice().actions} by={(action) => action.id}>
                          {(action) => (
                            <NoticeAction danger={action().danger} onClick={() => action().run()}>
                              {action().label}
                            </NoticeAction>
                          )}
                        </Keyed>
                      }
                    >
                      {notice().message}
                    </FloatingNotice>
                  )}
                </Show>

                <Show when={showOfflineNotice() ? offline.value() : null}>
                  {(notice) => (
                    <FloatingNotice
                      inline={inlineInPortal() && app.inlineNotice() === "offline"}
                      busy={notice().busy}
                      state={offline.visible() ? "open" : "closed"}
                      animated={offline.animated()}
                      inert={offline.exiting()}
                      action={
                        <Show when={!notice().connecting}>
                          <NoticeAction onClick={(e) => app.onOpenHosts(e.currentTarget)}>
                            {t("chrome.notice.openHosts")}
                          </NoticeAction>
                        </Show>
                      }
                    >
                      {notice().message}
                    </FloatingNotice>
                  )}
                </Show>

                <Show when={failure.value()}>
                  {(message) => (
                    <FloatingNotice
                      danger
                      state={failure.visible() ? "open" : "closed"}
                      animated={failure.animated()}
                      inert={failure.exiting()}
                      onDismiss={handleSwipeFailure}
                      action={
                        <NoticeDismiss
                          aria-label={t("chrome.notice.dismissError")}
                          onClick={(e) =>
                            dismissFloatingNotice(e, dismissActionFailure, restoreNoticeFocus)
                          }
                        />
                      }
                    >
                      {message()}
                    </FloatingNotice>
                  )}
                </Show>
              </div>
            </Show>

            <Show when={copiedNoticePresence.value()}>
              {(message) => (
                <div class={styles.globalCopySlot} data-transient-notice="">
                  <FloatingNotice
                    state={copiedNoticePresence.visible() ? "open" : "closed"}
                    animated={copiedNoticePresence.animated()}
                    inert={copiedNoticePresence.exiting()}
                  >
                    {message()}
                  </FloatingNotice>
                </div>
              )}
            </Show>
          </div>
        </Show>
      </Portal>
      <Show when={app.overlays.splashMounted()}>
        <SplashScreen
          phase={app.bootPhase()}
          error={app.splashError().title}
          command={app.splashError().command}
          hint={app.splashError().hint}
          retrying={reconnecting()}
          onRetry={() => void app.daemon.connect()}
          onExited={app.overlays.removeSplash}
        />
      </Show>
    </>
  );
}
