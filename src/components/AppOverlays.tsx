import { createMemo, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import type { ThreadPermissionResponse } from "../lib/daemon/domain";
import { dismissActionFailure } from "../lib/actionFailure";
import { asHostId, hostIdFromKey } from "../lib/daemon/hostRef";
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
import { fileReadHostId, LOCAL_FILE_ORIGIN, type FileOrigin } from "../lib/media/filePreview";
import { createPresenceValue } from "../lib/motion/presence";
import { createAnimationFrames } from "../lib/platform/clock";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import { createGlobalNoticeClearance, scopeOfflineNotice } from "../lib/shell/appNotices";
import type {
  QuickSwitcherAction,
  QuickSwitcherInput,
  QuickSwitcherItem,
} from "../lib/shell/quickSwitcher";
import { useShell } from "../lib/shell/shellContext";
import { GitDialog } from "./git/GitDialog";
import { TurnDiffDialog } from "./git/TurnDiffDialog";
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
  const app = useShell();
  const { daemon, sidebar, harnessCatalog, usage, apiKeys, skillCache } = app.core;
  const {
    navigation,
    newThread,
    locationGit,
    peek,
    peekScope,
    threadLookup,
    harnessSubagents,
    attention,
    threadActivity,
    rightSidebar,
    worktreeSetup,
    worktreeName,
    worktreeHostId,
    threadScope,
    selectedThread,
    readyThread,
    presentedId,
  } = app.workspace;
  const { layout, overlays, notices, settings, threadDialogs, updates, boot } = app;
  const frames = createAnimationFrames();
  const copiedNoticePresence = createPresenceValue(overlays.copiedNotice);
  const mediaViewerItem = createMemo(() => {
    const gallery = overlays.mediaViewerGallery();
    return gallery ? (gallery.items[gallery.index] ?? null) : null;
  });
  const fileClient = (target: { origin: FileOrigin } | null | undefined) => {
    if (!target) return null;
    const hostId = fileReadHostId(target.origin);
    return hostId ? daemon.getClientForHost(hostId) : daemon.getClient();
  };
  const mediaViewerReadFile = createMemo(() => {
    const file = mediaViewerItem()?.file;
    if (!fileReadHostId(file?.origin) && daemon.connState() !== "connected") {
      return null;
    }
    return fileClient(file)?.readFile ?? null;
  });
  const filePreviewClient = createMemo(() => fileClient(overlays.filePreview()));
  const filePreviewReadFile = createMemo(() => filePreviewClient()?.readFile ?? null);
  const filePreviewListDirectory = createMemo(() => filePreviewClient()?.listDirectory ?? null);
  const filePreviewConnected = createMemo(
    () =>
      daemon.connState() === "connected" &&
      (!fileReadHostId(overlays.filePreview()?.origin) || filePreviewClient() !== null),
  );
  const primaryConnected = createMemo(() => daemon.connState() === "connected");
  const selectedCwd = createMemo(() => selectedThread()?.cwd ?? null);
  const turnDiffConnected = createMemo(() => {
    const target = overlays.turnDiff();
    if (!target) return primaryConnected();
    if (!target.hostId) return primaryConnected();
    return primaryConnected() && daemon.getClientForHost(asHostId(target.hostId)) !== null;
  });
  const turnDiffMatchesGitLocation = createMemo(() => {
    const target = overlays.turnDiff();
    if (!target || !locationGit.hasGit()) return false;
    const currentCwd = selectedCwd();
    const currentHostId = locationGit.hostId();
    return target.cwd === currentCwd && target.hostId === currentHostId;
  });
  const reconnecting = createMemo(() => daemon.connState() === "reconnecting");
  const { connection, offline, failure } = notices;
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
      !modal && layout.isMobile() && layout.mobileLeftSidebarOpen() ? layout.aside() : undefined;
    const main = layout.main();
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
    if (!overlays.quickSwitcherOpen()) return [];
    return {
      sections: navigation.sidebarSections(),
      threadFolders: newThread.effectiveSidebarState().agentFolders,
      catalog: newThread.primaryCatalog(),
      remoteCatalogs: daemon.hostPool.multiHostActive()
        ? daemon.hostPool.connectedChannels().map((channel) => ({
            serverId: channel.hostId,
            hostLabel: daemon.hostPool.hostLabelFor(channel.hostId),
            catalog: newThread.catalogForHost(channel.hostId),
          }))
        : undefined,
      currentThreadId: navigation.routeThreadId(),
      primaryHostLabel: daemon.hostPool.multiHostActive()
        ? daemon.hostPool.hostLabelFor(null)
        : null,
      keyHostLabelFor: daemon.hostPool.multiHostActive()
        ? (key) => {
            const hostId = hostIdFromKey(key);
            return hostId ? daemon.hostPool.hostLabelFor(hostId) : null;
          }
        : undefined,
      harnessSubagentsFor: harnessSubagents.forThread,
      terminals: threadDialogs.terminals.list().map((terminal) => ({
        terminal,
        location: threadDialogs.terminals.summarizeLocation(terminal),
      })),
      hasRightSidebarContent: Boolean(readyThread()) || locationGit.draft() !== null,
      canToggleRightSidebar: layout.rightSidebarAvailable(),
      hasGit: locationGit.hasGit(),
      hasThread: Boolean(readyThread()),
      hasWhatsNew: app.whatsNew !== null,
      canFocusComposer: queryComposerInput(layout.main()) !== null,
    };
  });

  const focusThreadsPane = () => {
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
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      const timeline = main?.querySelector<HTMLElement>("[data-timeline-scroll]");
      focusFirstAvailable([timeline, main]);
    });
  };
  const focusComposerPane = () => {
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      if (newThread.newThreadOpen()) newThread.focusComposer();
      const main = layout.main();
      const input = queryComposerInput(main);
      focusFirstAvailable([input, ...focusablesInScope(main), main]);
    });
  };
  const focusRightSidebar = () => {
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
    newThread: () => navigation.openNewThread(),
    nextAttention: () => {
      const nextId = navigation.nextAttentionThreadId();
      if (nextId) navigation.selectThread(nextId, true);
    },
    focusThreads: focusThreadsPane,
    focusTimeline: focusTimelinePane,
    focusComposer: focusComposerPane,
    focusRightSidebar,
    toggleLeftSidebar: () => layout.toggleLeftSidebar(),
    toggleRightSidebar: () => layout.toggleRightSidebar(),
    openGitChanges: (keyboard) => locationGit.openGit("changes", null, keyboard),
    openTerminals: (keyboard) => threadDialogs.openTerminal(null, null, keyboard),
    openSchedules: (keyboard) => settings.openSettings("schedules", null, undefined, keyboard),
    openShortcuts: (keyboard) => settings.openSettings("shortcuts", null, undefined, keyboard),
    openWhatsNew: (keyboard) => updates.openWhatsNew(null, keyboard),
    checkForUpdates: () => updates.checkForUpdates(true),
    openSettings: (keyboard) => settings.openSettings(null, null, undefined, keyboard),
  };

  const runSwitcherItem = (item: QuickSwitcherItem, byKeyboard = false) => {
    if (item.kind === "thread") {
      navigation.selectThread(item.threadId, true);
    } else if (item.kind === "harnessSubagent") {
      peek.peekHarness(item.parentThreadId, item.subagentId, byKeyboard, null);
    } else if (item.kind === "folder") {
      sidebar.expandFolder(item.folderId);
      layout.revealFolder(item.folderId, { focus: true });
    } else if (item.kind === "project") navigation.openLocation(item.location);
    else if (item.kind === "terminal")
      threadDialogs.openTerminal(item.terminalId, null, byKeyboard);
    else switcherActions[item.action](byKeyboard);
  };

  const gitBranch = createMemo(() => locationGit.location()?.branch ?? null);
  const aheadCount = createMemo(() => locationGit.location()?.aheadCount ?? 0);
  const behindCount = createMemo(() => locationGit.location()?.behindCount ?? 0);
  const historyBinding = {
    get client() {
      return primaryConnected() ? daemon.getClient() : null;
    },
    get peers() {
      const { hostPool } = daemon;
      return hostPool.connectedChannels().map(({ hostId, client }) => ({
        hostId,
        client,
        label: hostPool.hostLabelFor(hostId),
      }));
    },
    onResume: (thread: Parameters<AppDaemonStore["resumeThread"]>[0]) =>
      daemon.resumeThread(thread),
    onRestore: (worktree: Parameters<AppDaemonStore["restoreWorktree"]>[0]) =>
      daemon.restoreWorktree(worktree),
    onImport: (session: Parameters<AppDaemonStore["importSession"]>[0]) =>
      daemon.importSession(session),
    onOpenThread: (id: string) => navigation.selectThread(id, true),
    onOpenWorktree: (worktree: { id: string }) =>
      navigation.openLocation({ kind: "workspace", workspaceId: worktree.id }),
    get hostLabel() {
      return daemon.hostPool.multiHostActive() ? daemon.hostPool.hostLabelFor(null) : null;
    },
  };

  const respondToPeekPermission = async (
    id: string,
    requestId: string,
    response: ThreadPermissionResponse,
  ) => {
    const client = daemon.getClientForThread(id);
    if (!client) throw new Error(t("errors.common.hostOffline"));
    attention.markThreadRead(id);
    await client.respondToPermission(id, requestId, response);
  };
  const restorePeekThread = async (thread: Parameters<AppDaemonStore["resumeThread"]>[0]) => {
    await daemon.resumeThread(thread);
  };
  const refreshAccounts = async () => {
    harnessCatalog.refresh();
    await Promise.allSettled([daemon.profiles.refresh(), usage.refreshAll()]);
  };
  const heartbeatReturnFocus = () => {
    const origin = overlays.heartbeatReturnFocus();
    return origin?.isConnected
      ? origin
      : document.querySelector<HTMLElement>('[data-focus-key="right-sidebar"]');
  };
  const worktreeSetupReturnFocus = () => {
    const origin = overlays.worktreeSetupReturnFocus();
    if (origin?.isConnected) return origin;
    const rightAside = layout.rightAside();
    const trigger = rightAside?.querySelector<HTMLElement>("[data-worktree-setup-trigger]");
    if (trigger?.isConnected) return trigger;
    return document.querySelector<HTMLElement>('[data-focus-key="right-sidebar"]');
  };
  const settingsOfflineNotice = createMemo(() => scopeOfflineNotice(settings.scope));

  return (
    <>
      <ContextMenuHost />
      <TooltipHost />
      <LinkPreview />
      <MediaViewer
        image={mediaViewerItem()}
        items={overlays.mediaViewerGallery()?.items}
        index={overlays.mediaViewerGallery()?.index}
        readFile={mediaViewerReadFile()}
        onIndexChange={overlays.showMediaViewerItem}
        onClose={overlays.closeMediaViewer}
      />
      <TurnDiffDialog
        target={overlays.turnDiff()}
        isMobile={layout.isMobile()}
        byKeyboard={overlays.turnDiffByKeyboard()}
        hasGit={turnDiffMatchesGitLocation()}
        connected={turnDiffConnected()}
        getReturnFocusEl={overlays.turnDiffReturnFocus}
        onSelectPath={overlays.selectTurnDiffPath}
        onOpenFile={(path, hostId, trigger, byKeyboard) =>
          overlays.openFilePreview(
            {
              path,
              origin: hostId ? { kind: "remote", hostId: asHostId(hostId) } : LOCAL_FILE_ORIGIN,
              line: null,
              endLine: null,
            },
            trigger,
            byKeyboard,
          )
        }
        onOpenGit={
          turnDiffMatchesGitLocation()
            ? (_trigger, byKeyboard) => {
                const origin = overlays.turnDiffReturnFocus();
                overlays.closeTurnDiff();
                locationGit.openGit("changes", origin, byKeyboard);
              }
            : undefined
        }
        onClose={overlays.closeTurnDiff}
      />
      <FilePreviewDialog
        target={overlays.filePreview()}
        isMobile={layout.isMobile()}
        byKeyboard={overlays.filePreviewByKeyboard()}
        readFile={filePreviewReadFile()}
        listDirectory={filePreviewListDirectory()}
        connected={filePreviewConnected()}
        getReturnFocusEl={overlays.filePreviewReturnFocus}
        onOpenMediaViewer={overlays.openMediaViewer}
        onClose={overlays.closeFilePreview}
      />
      <VisualDialog
        target={overlays.visualDialog()}
        isMobile={layout.isMobile()}
        restoreFocus={overlays.visualDialogRestoreFocus()}
        onClose={() => overlays.closeVisualDialog()}
      />
      <WhatsNewDialog
        open={overlays.whatsNewOpen()}
        meta={app.whatsNew}
        isMobile={layout.isMobile()}
        byKeyboard={overlays.whatsNewByKeyboard()}
        getReturnFocusEl={updates.whatsNewReturnFocus}
        onClick={app.onContentClick}
        onDisplayed={updates.markWhatsNewViewed}
        onClose={overlays.closeWhatsNew}
      />
      <QuickSwitcher
        open={overlays.quickSwitcherOpen()}
        byKeyboard={overlays.quickSwitcherByKeyboard()}
        isMobile={layout.isMobile()}
        items={quickSwitcherItems()}
        currentThreadId={navigation.routeThreadId()}
        history={historyBinding}
        onClose={(promoted) => {
          overlays.setQuickSwitcherOpen(false);
          if (promoted && newThread.newThreadOpen()) {
            newThread.focusComposer();
          }
        }}
        onSelect={runSwitcherItem}
        onPeekThread={(threadId, byKeyboard, returnFocusEl) =>
          peek.peek(threadId, byKeyboard, returnFocusEl)
        }
      />
      <SwarmOverlay
        env={{
          daemon,
          mobile: layout.isMobile,
          catalog: (host) => (host === threadScope.hostId() ? threadScope.catalog() : []),
          peek: peek.peek,
          onContentClick: app.onContentClick,
        }}
      />
      <GitDialog
        view={locationGit.changesView()}
        diff={locationGit.locationDiff}
        host={locationGit.host()}
        history={locationGit.gitHistory}
        branch={gitBranch()}
        ahead={aheadCount()}
        behind={behindCount()}
        isMobile={layout.isMobile()}
        motion={locationGit.changesMotion()}
        getReturnFocusEl={locationGit.changesReturnFocus}
        hostsReturnFocus={locationGit.changesReturnFocus}
        onViewChange={locationGit.setChangesView}
        onClose={locationGit.closeChanges}
      />
      <HeartbeatDialog
        target={overlays.heartbeat()}
        getClientForHost={(hostId) => {
          daemon.epochForHost(hostId);
          return primaryConnected() ? daemon.getClientForHost(hostId) : null;
        }}
        bgItems={() => threadActivity.bgItems()}
        isMobile={layout.isMobile()}
        byKeyboard={overlays.heartbeatByKeyboard()}
        getReturnFocusEl={heartbeatReturnFocus}
        onClose={overlays.closeHeartbeat}
      />
      <Show when={worktreeSetup}>
        {(setup) => (
          <WorktreeSetupDialog
            open={overlays.worktreeSetupOpen()}
            setup={setup()}
            worktreeName={worktreeName()}
            hostId={worktreeHostId()}
            remote={rightSidebar.remote()}
            isMobile={layout.isMobile()}
            byKeyboard={overlays.worktreeSetupByKeyboard()}
            getReturnFocusEl={worktreeSetupReturnFocus}
            onClose={overlays.closeWorktreeSetup}
          />
        )}
      </Show>
      <TerminalDialog
        store={threadDialogs.terminals}
        suppressLocalNotices={notices.connectivityHolds}
        isMobile={layout.isMobile()}
        motion={threadDialogs.terminalMotion()}
        signInSession={threadDialogs.pendingSignIn()}
        onRetrySignIn={threadDialogs.retrySignIn}
        getReturnFocusEl={threadDialogs.terminalReturnFocus}
        onClose={threadDialogs.closeTerminal}
      />
      <ThreadPeekDialog
        peek={peek}
        stageThreadId={presentedId()}
        lookup={threadLookup}
        scope={peekScope}
        host={daemon.hostPool.hostInfoFor(peekScope.hostId())}
        connState={daemon.connState()}
        threads={daemon.threads()}
        skillCache={skillCache}
        isMobile={layout.isMobile()}
        summarize={app.summarizeThread}
        harness={{
          resolve: (parentThreadId, subagentId) =>
            harnessSubagents.forThread(parentThreadId).find((s) => s.id === subagentId) ?? null,
          clientFor: (parentThreadId) => daemon.getClientForThread(parentThreadId),
          cwdFor: (parentThreadId) =>
            daemon.threads().find((t) => t.id === parentThreadId)?.cwd ?? selectedCwd(),
          subscriptionFor: (parentThreadId) => harnessSubagents.subscription(parentThreadId),
          onTimeline: harnessSubagents.onTimeline,
          onRecover: harnessSubagents.recover,
        }}
        canOpen={navigation.isSelectable}
        onOpen={app.onOpenPeekedThread}
        onTurnStatusChange={(id, status) => {
          if (!newThread.pendingThreadIds().has(id)) daemon.patchThreadStatus(id, status);
        }}
        onRespond={respondToPeekPermission}
        onRestore={restorePeekThread}
        onReview={overlays.openTurnDiff}
        onClick={app.onContentClick}
      />
      <SettingsDialog
        open={settings.open()}
        isMobile={layout.isMobile()}
        motion={settings.motion()}
        tab={settings.tab()}
        onTabChange={settings.setTab}
        onClose={settings.close}
        getReturnFocusEl={settings.returnFocus}
        restoreFocus={settings.restoreFocus()}
        onBeforeClose={settings.guard}
        onRequestDialogClose={settings.completeDiscard}
        harnessCatalog={settings.harnessCatalog()}
        primaryHarnessCatalog={harnessCatalog.catalog()}
        alternateAccounts={settings.alternateAccounts()}
        usageReports={usage.primaryReports()}
        apiKeys={apiKeys}
        hosts={settings.hosts}
        hostScope={settings.hostScope()}
        offlineNotice={settingsOfflineNotice()}
        primaryClient={settings.primaryClient()}
        primaryConnected={primaryConnected()}
        onSignInAccount={(request) => {
          const targetHostId = settings.selectedHostId();
          settings.close();
          threadDialogs.startSignIn(request, targetHostId);
        }}
        onAccountsChanged={refreshAccounts}
        entryPage={settings.entryPage()}
        onEntryPageShown={settings.clearEntryPage}
        projectDefaults={settings.projectDefaults}
        client={settings.client()}
        connected={settings.connected()}
        onRegisterCloseGuard={settings.registerCloseGuard}
        appUpdates={updates.appUpdates}
        onShowUpdateInSidebar={updates.showUpdateInSidebar}
        onWhatsNewViewed={updates.markWhatsNewViewed}
        onClick={app.onContentClick}
        schedulesForHost={settings.schedulesForHost}
        profiles={settings.profiles}
      />
      <NameDialogHost sheet={layout.isMobile()} />
      <ArchiveWarningDialogHost sheet={layout.isMobile()} />
      <Portal>
        <Show when={hasGlobalStatusNotice() || copiedNoticePresence.value()}>
          <div
            ref={(el) => {
              globalNoticesEl = el;
            }}
            class={styles.globalNoticeOverlay}
            data-global-notices=""
            data-left-open={!layout.isMobile() && layout.leftSidebarOpen() ? "" : undefined}
            data-right-open={!layout.isMobile() && layout.rightSidebarSlot() ? "" : undefined}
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
      <Show when={overlays.splashMounted()}>
        <SplashScreen
          phase={boot.phase()}
          error={boot.splashError().title}
          command={boot.splashError().command}
          hint={boot.splashError().hint}
          retrying={reconnecting()}
          onRetry={() => void daemon.connect()}
          onExited={overlays.removeSplash}
        />
      </Show>
    </>
  );
}
