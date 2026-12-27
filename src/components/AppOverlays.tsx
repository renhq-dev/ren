import { batch, createMemo, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { RenAgentPermissionResponse } from "@ren/client";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { createOfflineRetryClock, describeOfflineHost } from "../lib/harnesses/hostScope";
import { t } from "../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  queryComposerInput,
} from "../lib/interaction/focusHandoff";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import { fileReadHostId, type FileOrigin } from "../lib/media/filePreview";
import { createPresenceValue } from "../lib/motion/presence";
import { createAnimationFrames } from "../lib/platform/clock";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import { buildQuickSwitcherItems, type QuickSwitcherItem } from "../lib/shell/quickSwitcher";
import { useAppContext } from "./AppContext";
import { GitDialog } from "./git/GitDialog";
import { SettingsDialog } from "./settings/SettingsDialog";
import { QuickSwitcher } from "./sidebar/QuickSwitcher";
import { TerminalDialog, type TerminalConnectionState } from "./terminals/TerminalDialog";
import { ArchiveWarningDialogHost } from "./thread/ArchiveWarningDialog";
import { HeartbeatDialog } from "./thread/HeartbeatDialog";
import { ThreadPeekDialog } from "./thread/ThreadPeekDialog";
import { WorktreeSetupDialog } from "./thread/WorktreeSetupDialog";
import { FilePreviewDialog } from "./timeline/FilePreviewDialog";
import { VisualDialog } from "./timeline/VisualDialog";
import { ContextMenuHost } from "./ui/ContextMenu";
import { ImageLightbox } from "./ui/ImageLightbox";
import { LinkPreview } from "./ui/LinkPreview";
import { NameDialogHost } from "./ui/NameDialog";
import { SplashScreen } from "./ui/SplashScreen";
import { FloatingNotice } from "./ui/States";
import { TooltipHost } from "./ui/TooltipHost";
import { WhatsNewDialog } from "./whatsNew/WhatsNewDialog";
import styles from "../App.module.css";

export function AppOverlays() {
  const app = useAppContext();
  const frames = createAnimationFrames();
  const copiedNoticePresence = createPresenceValue(app.overlays.copiedNotice);
  const lightboxImage = createMemo(() => {
    const gallery = app.overlays.lightboxGallery();
    return gallery ? (gallery.items[gallery.index] ?? null) : null;
  });
  const fileClient = (target: { origin: FileOrigin } | null | undefined) => {
    if (!target) return null;
    const hostId = fileReadHostId(target.origin);
    return hostId ? app.daemon.getClientForHost(hostId) : app.daemon.getClient();
  };
  const lightboxReadFile = createMemo(() => {
    const file = lightboxImage()?.file;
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
  const offlineTerminalHostId = createMemo(() => {
    const terminals = app.threadDialogs.terminals;
    if (!terminals.isOpen()) return null;
    const activeId = terminals.activeId();
    const hostId = activeId ? hostIdFromKey(activeId) : null;
    return hostId &&
      app.daemon.connState() === "connected" &&
      app.daemon.hostPool.getChannel(hostId) === null
      ? hostId
      : null;
  });
  const offlineTerminalPeer = createMemo(() => {
    const id = offlineTerminalHostId();
    return id ? (app.daemon.hostPool.hostById().get(id) ?? null) : null;
  });
  const offlineTerminalNowMs = createOfflineRetryClock(offlineTerminalPeer);
  const terminalOfflineHost = createMemo(() => {
    const id = offlineTerminalHostId();
    if (!id) return null;
    return describeOfflineHost(
      app.daemon.hostPool.hostLabelFor(id),
      offlineTerminalPeer(),
      offlineTerminalNowMs(),
      true,
    );
  });
  const terminalConnection: TerminalConnectionState = {
    connState: () => app.daemon.connState(),
    error: () => app.daemon.error(),
    reconnecting: () => app.notices.reconnecting(),
    reconnectAction: () => app.notices.reconnectAction(),
    onRetryConnection: () => {
      if (app.daemon.connState() !== "error") {
        app.notices.noteReconnectRetry();
      }
      void app.daemon.connect();
    },
    onReload: () => window.location.reload(),
    offlineHost: terminalOfflineHost,
    onOpenHosts: () => app.settings.openSettings("hosts", app.threadDialogs.terminalReturnFocus()),
  };
  const quickSwitcherItems = createMemo(() => {
    if (!app.overlays.quickSwitcherOpen()) return [];
    const { daemon } = app;
    return buildQuickSwitcherItems({
      sections: app.navigation.sidebarSections(),
      threadFolders: app.newThread.effectiveSidebarState().agentFolders,
      catalog: app.newThread.primaryCatalog(),
      remoteCatalogs: daemon.hostPool.multiHost()
        ? daemon.hostPool.connectedChannels().map((channel) => ({
            serverId: channel.hostId,
            hostLabel: daemon.hostPool.hostLabelFor(channel.hostId),
            catalog: buildNewThreadCatalog(
              channel.projects(),
              daemon.locations().filter((w) => hostIdFromKey(w.id) === channel.hostId),
              daemon.threads().filter((a) => hostIdFromKey(a.id) === channel.hostId),
              channel.hostId,
            ),
          }))
        : undefined,
      hostLabelFor: daemon.hostPool.multiHost()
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
    });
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
  const focusDetailsPane = () => {
    const { layout } = app;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.openRightSidebar("shortcut");
    if (layout.rightSidebarDockable()) {
      frames.schedule(() => {
        const right = layout.rightAside();
        if (!right) return;
        focusFirstAvailable(focusablesInScope(right), { reveal: true });
      });
    }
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
    else if (item.action === "openTerminals")
      app.threadDialogs.openTerminal(null, null, byKeyboard);
    else if (item.action === "newThread") app.navigation.openNewThread();
    else if (item.action === "focusThreads") focusThreadsPane();
    else if (item.action === "focusTimeline") focusTimelinePane();
    else if (item.action === "focusComposer") focusComposerPane();
    else if (item.action === "focusDetails") focusDetailsPane();
    else if (item.action === "toggleLeftSidebar") app.layout.toggleLeftSidebar();
    else if (item.action === "toggleRightSidebar") app.layout.toggleRightSidebar();
    else if (item.action === "openGitChanges") app.locationGit.openGit("changes", null, byKeyboard);
    else if (item.action === "openSchedules")
      app.settings.openSettings("schedules", null, undefined, byKeyboard);
    else if (item.action === "openShortcuts")
      app.settings.openSettings("shortcuts", null, undefined, byKeyboard);
    else if (item.action === "openWhatsNew") app.onOpenWhatsNew(null, byKeyboard);
    else if (item.action === "checkForUpdates") app.onCheckForUpdates();
    else if (item.action === "openSettings")
      app.settings.openSettings(null, null, undefined, byKeyboard);
    else {
      const nextId = app.navigation.nextAttentionThreadId();
      if (nextId) app.navigation.selectThread(nextId, true);
    }
  };

  const gitBranch = createMemo(() => app.locationGit.location()?.branch ?? null);
  const aheadCount = createMemo(() => app.locationGit.location()?.aheadCount ?? 0);
  const behindCount = createMemo(() => app.locationGit.location()?.behindCount ?? 0);
  const historyBinding = {
    get client() {
      return app.daemon.getClient();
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
      return app.daemon.hostPool.multiHost() ? app.daemon.hostPool.hostLabelFor(null) : null;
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
      <ImageLightbox
        image={lightboxImage()}
        items={app.overlays.lightboxGallery()?.items}
        index={app.overlays.lightboxGallery()?.index}
        readFile={lightboxReadFile()}
        onIndexChange={app.overlays.showLightboxImage}
        onClose={app.overlays.closeLightbox}
      />
      <FilePreviewDialog
        target={app.overlays.filePreview()}
        isMobile={app.layout.isMobile()}
        byKeyboard={app.overlays.filePreviewByKeyboard()}
        readFile={filePreviewReadFile()}
        listDirectory={filePreviewListDirectory()}
        connected={filePreviewConnected()}
        getReturnFocusEl={app.overlays.filePreviewReturnFocus}
        onOpenLightbox={app.overlays.openLightbox}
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
        onClick={app.onDialogClick}
        onDisplayed={app.onWhatsNewViewed}
        onClose={app.overlays.closeWhatsNew}
      />
      <QuickSwitcher
        open={app.overlays.quickSwitcherOpen()}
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
      <GitDialog
        view={app.locationGit.changesView()}
        diff={app.locationGit.locationDiff}
        history={app.locationGit.gitHistory}
        branch={gitBranch()}
        ahead={aheadCount()}
        behind={behindCount()}
        isMobile={app.layout.isMobile()}
        motion={app.locationGit.changesMotion()}
        getReturnFocusEl={app.locationGit.changesReturnFocus}
        onViewChange={app.locationGit.setChangesView}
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
            isMobile={app.layout.isMobile()}
            byKeyboard={app.overlays.worktreeSetupByKeyboard()}
            getReturnFocusEl={worktreeSetupReturnFocus}
            onClose={app.overlays.closeWorktreeSetup}
          />
        )}
      </Show>
      <TerminalDialog
        store={app.threadDialogs.terminals}
        connection={terminalConnection}
        isMobile={app.layout.isMobile()}
        motion={app.threadDialogs.terminalMotion()}
        signInSession={app.threadDialogs.pendingSignIn()}
        onRetrySignIn={app.threadDialogs.retrySignIn}
        getReturnFocusEl={app.threadDialogs.terminalReturnFocus}
        onClose={app.threadDialogs.closeTerminal}
      />
      <ThreadPeekDialog
        peek={app.peek}
        lookup={app.threadLookup}
        scope={app.peekScope}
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
        onClick={app.onDialogClick}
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
        usageReports={app.usage.reports()}
        apiKeys={app.apiKeys}
        hosts={app.settings.hosts}
        hostScope={app.settings.hostScope()}
        primaryClient={app.settings.primaryClient()}
        primaryConnected={primaryConnected()}
        onSignInAccount={(request) => {
          const scopeHost = app.settings.hostScope();
          const targetHostId = scopeHost?.isRemote ? scopeHost.value : null;
          batch(() => {
            app.settings.close();
            app.threadDialogs.startSignIn(request, targetHostId);
          });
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
        onClick={app.onDialogClick}
        schedulesForHost={app.settings.schedulesForHost}
        profiles={app.settings.profiles}
      />
      <NameDialogHost sheet={app.layout.isMobile()} />
      <ArchiveWarningDialogHost sheet={app.layout.isMobile()} />
      <Portal>
        <Show when={copiedNoticePresence.value()} keyed>
          {(message) => (
            <div class={styles.copyOverlay}>
              <FloatingNotice
                state={copiedNoticePresence.visible() ? "open" : "closed"}
                animated={copiedNoticePresence.animated()}
                inert={copiedNoticePresence.exiting()}
              >
                {message}
              </FloatingNotice>
            </div>
          )}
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
