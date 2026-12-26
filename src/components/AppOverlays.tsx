import { batch, createMemo, Show, type Accessor } from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { BootPhase } from "../lib/boot";
import type { SkillCache } from "../lib/composer/skills";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import type { LocationGitStore } from "../lib/git/locationGitStore";
import {
  createOfflineRetryClock,
  describeOfflineHost,
  type HostScope,
} from "../lib/harnesses/hostScope";
import { t } from "../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  queryComposerInput,
} from "../lib/interaction/focusHandoff";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import type { WorktreeSetupStore } from "../lib/locations/worktreeSetup";
import { fileReadHostId, type FileOrigin } from "../lib/media/filePreview";
import type { AppUpdatesStore } from "../lib/platform/appUpdates";
import type { ReleaseMetadata } from "../lib/platform/changelog";
import { createAnimationFrames } from "../lib/platform/clock";
import type {
  createHarnessCatalogSync,
  SettingsController,
} from "../lib/settings/settingsController";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import type { createAppNotices } from "../lib/shell/appNotices";
import type { AppOverlayStore } from "../lib/shell/appOverlays";
import { buildQuickSwitcherItems, type QuickSwitcherItem } from "../lib/shell/quickSwitcher";
import type { ShellLayout } from "../lib/shell/shellLayout";
import type { createSidebarStore } from "../lib/sidebar/sidebarStore";
import type { HarnessSubagentStore } from "../lib/threads/harnessSubagents";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { createThreadAttention } from "../lib/threads/threadAttention";
import type { ThreadDialogs } from "../lib/threads/threadDialogs";
import type { ThreadNavigation } from "../lib/threads/threadNavigation";
import type { ThreadLookup, ThreadPeek } from "../lib/threads/threadPeek";
import type { ApiKeyStore } from "../lib/usage/apiKeyStore";
import type { createUsageStore } from "../lib/usage/usageStore";
import { GitDialog } from "./git/GitDialog";
import { SettingsDialog } from "./settings/SettingsDialog";
import { QuickSwitcher } from "./sidebar/QuickSwitcher";
import { TerminalDialog, type TerminalConnectionState } from "./terminals/TerminalDialog";
import { ArchiveWarningDialogHost } from "./thread/ArchiveWarningDialog";
import { ThreadPeekDialog, type ThreadPeekSummary } from "./thread/ThreadPeekDialog";
import { WorktreeSetupDialog } from "./thread/WorktreeSetupDialog";
import { FilePreviewDialog } from "./timeline/FilePreviewDialog";
import { VisualDialog } from "./timeline/VisualDialog";
import { ContextMenuHost } from "./ui/ContextMenu";
import { ImageLightbox } from "./ui/ImageLightbox";
import { LinkPreview } from "./ui/LinkPreview";
import { NameDialogHost } from "./ui/NameDialog";
import { SplashScreen } from "./ui/SplashScreen";
import { TooltipHost } from "./ui/TooltipHost";
import { WhatsNewDialog } from "./whatsNew/WhatsNewDialog";

type ThreadAttention = ReturnType<typeof createThreadAttention>;
type NewThreadStore = ReturnType<typeof createNewThreadStore>;
type HarnessCatalogSync = ReturnType<typeof createHarnessCatalogSync>;
type UsageStore = ReturnType<typeof createUsageStore>;

interface AppOverlaysShell {
  daemon: AppDaemonStore;
  sidebar: Pick<ReturnType<typeof createSidebarStore>, "expandFolder">;
  layout: ShellLayout;
  navigation: ThreadNavigation;
  newThread: NewThreadStore;
  locationGit: LocationGitStore;
  worktreeSetup?: WorktreeSetupStore;
  worktreeName?: Accessor<string | null>;
  worktreeHostId?: Accessor<string | undefined>;
  threadDialogs: ThreadDialogs;
  settings: SettingsController;
  attention: ThreadAttention;
  overlays: AppOverlayStore;
  notices: Pick<
    ReturnType<typeof createAppNotices>,
    "reconnecting" | "reconnectAction" | "noteReconnectRetry"
  >;
}

interface AppOverlaysThreads {
  peek: ThreadPeek;
  peekScope: HostScope;
  threadLookup: ThreadLookup;
  archivedThreads?: Accessor<readonly RenAgent[]>;
  harnessSubagents: HarnessSubagentStore;
  harnessCatalog: HarnessCatalogSync;
  usage: UsageStore;
  apiKeys: Record<ApiKeyHarness, ApiKeyStore>;
  skillCache: SkillCache;
  readyThread: Accessor<RenAgent | null>;
  selectedThread: Accessor<RenAgent | null>;
  summarizeThread: (thread: RenAgent) => ThreadPeekSummary;
  onOpenPeekedThread: (id: string) => void;
}

interface AppOverlaysUpdates {
  appUpdates: AppUpdatesStore;
  whatsNew: ReleaseMetadata | null;
  onCheckForUpdates: () => void;
  onShowUpdateInSidebar: () => void;
  onWhatsNewViewed: () => void;
  getWhatsNewReturnFocus: () => HTMLElement | null;
}

interface AppOverlaysBoot {
  phase: Accessor<BootPhase>;
  splashError: Accessor<{ title: string | null; command: string | null; hint: string | null }>;
}

interface AppOverlaysProps {
  shell: AppOverlaysShell;
  threads: AppOverlaysThreads;
  updates: AppOverlaysUpdates;
  boot: AppOverlaysBoot;
  onDialogClick: (e: MouseEvent) => void;
}

export function AppOverlays(props: AppOverlaysProps) {
  const frames = createAnimationFrames();
  const lightboxImage = createMemo(() => {
    const gallery = props.shell.overlays.lightboxGallery();
    return gallery ? (gallery.items[gallery.index] ?? null) : null;
  });
  const fileClient = (target: { origin: FileOrigin } | null | undefined) => {
    if (!target) return null;
    const hostId = fileReadHostId(target.origin);
    return hostId ? props.shell.daemon.getClientForHost(hostId) : props.shell.daemon.getClient();
  };
  const lightboxReadFile = createMemo(() => {
    const file = lightboxImage()?.file;
    if (!fileReadHostId(file?.origin) && props.shell.daemon.connState() !== "connected") {
      return null;
    }
    return fileClient(file)?.readFile ?? null;
  });
  const filePreviewClient = createMemo(() => fileClient(props.shell.overlays.filePreview()));
  const filePreviewReadFile = createMemo(() => filePreviewClient()?.readFile ?? null);
  const filePreviewListDirectory = createMemo(() => filePreviewClient()?.listDirectory ?? null);
  const filePreviewConnected = createMemo(
    () =>
      props.shell.daemon.connState() === "connected" &&
      (!fileReadHostId(props.shell.overlays.filePreview()?.origin) || filePreviewClient() !== null),
  );
  const primaryConnected = createMemo(() => props.shell.daemon.connState() === "connected");
  const selectedCwd = createMemo(() => props.threads.selectedThread()?.cwd ?? null);
  const reconnecting = createMemo(() => props.shell.daemon.connState() === "reconnecting");
  const offlineTerminalHostId = createMemo(() => {
    const terminals = props.shell.threadDialogs.terminals;
    if (!terminals.isOpen()) return null;
    const activeId = terminals.activeId();
    const hostId = activeId ? hostIdFromKey(activeId) : null;
    const daemon = props.shell.daemon;
    return hostId &&
      daemon.connState() === "connected" &&
      daemon.hostPool.getChannel(hostId) === null
      ? hostId
      : null;
  });
  const offlineTerminalPeer = createMemo(() => {
    const id = offlineTerminalHostId();
    return id ? (props.shell.daemon.hostPool.hostById().get(id) ?? null) : null;
  });
  const offlineTerminalNowMs = createOfflineRetryClock(offlineTerminalPeer);
  const terminalOfflineHost = createMemo(() => {
    const id = offlineTerminalHostId();
    if (!id) return null;
    return describeOfflineHost(
      props.shell.daemon.hostPool.hostLabelFor(id),
      offlineTerminalPeer(),
      offlineTerminalNowMs(),
      true,
    );
  });
  const terminalConnection: TerminalConnectionState = {
    connState: () => props.shell.daemon.connState(),
    error: () => props.shell.daemon.error(),
    reconnecting: () => props.shell.notices.reconnecting(),
    reconnectAction: () => props.shell.notices.reconnectAction(),
    onRetryConnection: () => {
      if (props.shell.daemon.connState() !== "error") {
        props.shell.notices.noteReconnectRetry();
      }
      void props.shell.daemon.connect();
    },
    onReload: () => window.location.reload(),
    offlineHost: terminalOfflineHost,
    onOpenHosts: () =>
      props.shell.settings.openSettings("hosts", props.shell.threadDialogs.terminalReturnFocus()),
  };
  const quickSwitcherItems = createMemo(() => {
    if (!props.shell.overlays.quickSwitcherOpen()) return [];
    const daemon = props.shell.daemon;
    return buildQuickSwitcherItems({
      sections: props.shell.navigation.sidebarSections(),
      threadFolders: props.shell.newThread.effectiveSidebarState().agentFolders,
      catalog: props.shell.newThread.primaryCatalog(),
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
      harnessSubagentsFor: props.threads.harnessSubagents.forThread,
      terminals: props.shell.threadDialogs.terminals.list().map((terminal) => ({
        terminal,
        location: props.shell.threadDialogs.terminals.summarizeLocation(terminal),
      })),
      hasRightSidebarContent:
        Boolean(props.threads.readyThread()) || props.shell.locationGit.draft() !== null,
      canToggleRightSidebar: props.shell.layout.rightSidebarAvailable(),
      hasGit: props.shell.locationGit.hasGit(),
      hasThread: Boolean(props.threads.readyThread()),
      canFocusComposer: queryComposerInput(props.shell.layout.main()) !== null,
    });
  });

  const focusThreadsPane = () => {
    const layout = props.shell.layout;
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
    const layout = props.shell.layout;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      const timeline = main?.querySelector<HTMLElement>("[data-timeline-scroll]");
      focusFirstAvailable([timeline, main]);
    });
  };
  const focusComposerPane = () => {
    const layout = props.shell.layout;
    const newThread = props.shell.newThread;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      if (newThread.newThreadOpen()) newThread.focusComposer();
      const main = layout.main();
      const input = queryComposerInput(main);
      focusFirstAvailable([input, ...focusablesInScope(main), main]);
    });
  };
  const focusDetailsPane = () => {
    const layout = props.shell.layout;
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
      props.shell.navigation.selectThread(item.threadId, true);
    } else if (item.kind === "harnessSubagent") {
      props.threads.peek.peekHarness(item.parentThreadId, item.subagentId, byKeyboard, null);
    } else if (item.kind === "folder") {
      props.shell.sidebar.expandFolder(item.folderId);
      props.shell.layout.revealFolder(item.folderId, { focus: true });
    } else if (item.kind === "project") props.shell.navigation.openLocation(item.location);
    else if (item.kind === "terminal")
      props.shell.threadDialogs.openTerminal(item.terminalId, null, byKeyboard);
    else if (item.action === "openTerminals")
      props.shell.threadDialogs.openTerminal(null, null, byKeyboard);
    else if (item.action === "newThread") props.shell.navigation.openNewThread();
    else if (item.action === "focusThreads") focusThreadsPane();
    else if (item.action === "focusTimeline") focusTimelinePane();
    else if (item.action === "focusComposer") focusComposerPane();
    else if (item.action === "focusDetails") focusDetailsPane();
    else if (item.action === "toggleLeftSidebar") props.shell.layout.toggleLeftSidebar();
    else if (item.action === "toggleRightSidebar") props.shell.layout.toggleRightSidebar();
    else if (item.action === "openGitChanges")
      props.shell.locationGit.openGit("changes", null, byKeyboard);
    else if (item.action === "openSchedules")
      props.shell.settings.openSettings("schedules", null, undefined, byKeyboard);
    else if (item.action === "openShortcuts")
      props.shell.settings.openSettings("shortcuts", null, undefined, byKeyboard);
    else if (item.action === "checkForUpdates") props.updates.onCheckForUpdates();
    else if (item.action === "openSettings")
      props.shell.settings.openSettings(null, null, undefined, byKeyboard);
    else {
      const nextId = props.shell.navigation.nextAttentionThreadId();
      if (nextId) props.shell.navigation.selectThread(nextId, true);
    }
  };

  const gitBranch = createMemo(() => props.shell.locationGit.location()?.branch ?? null);
  const aheadCount = createMemo(() => props.shell.locationGit.location()?.aheadCount ?? 0);
  const behindCount = createMemo(() => props.shell.locationGit.location()?.behindCount ?? 0);
  const historyBinding = {
    get client() {
      return props.shell.daemon.getClient();
    },
    onResume: (thread: Parameters<AppDaemonStore["resumeThread"]>[0]) =>
      props.shell.daemon.resumeThread(thread),
    onRestore: (worktree: Parameters<AppDaemonStore["restoreWorktree"]>[0]) =>
      props.shell.daemon.restoreWorktree(worktree),
    onImport: (session: Parameters<AppDaemonStore["importSession"]>[0]) =>
      props.shell.daemon.importSession(session),
    onOpenThread: (id: string) => props.shell.navigation.selectThread(id, true),
    onOpenWorktree: (worktree: { id: string }) =>
      props.shell.navigation.openLocation({ kind: "workspace", workspaceId: worktree.id }),
    get hostLabel() {
      return props.shell.daemon.hostPool.multiHost()
        ? props.shell.daemon.hostPool.hostLabelFor(null)
        : null;
    },
  };

  const daemon = createMemo(() => props.shell.daemon);
  const attention = createMemo(() => props.shell.attention);
  const harnessCatalog = createMemo(() => props.threads.harnessCatalog);
  const usage = createMemo(() => props.threads.usage);
  const respondToPeekPermission = async (
    id: string,
    requestId: string,
    response: RenAgentPermissionResponse,
  ) => {
    const client = daemon().getClientForThread(id);
    if (!client) throw new Error(t("errors.common.hostOffline"));
    attention().markThreadRead(id);
    await client.respondToPermission(id, requestId, response);
  };
  const restorePeekThread = async (thread: Parameters<AppDaemonStore["resumeThread"]>[0]) => {
    await daemon().resumeThread(thread);
  };
  const refreshAccounts = async () => {
    harnessCatalog().refresh();
    await Promise.allSettled([daemon().profiles.refresh(), usage().refreshAll()]);
  };
  const worktreeSetupReturnFocus = () => {
    const origin = props.shell.overlays.worktreeSetupReturnFocus();
    if (origin?.isConnected) return origin;
    const rightAside = props.shell.layout.rightAside();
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
        items={props.shell.overlays.lightboxGallery()?.items}
        index={props.shell.overlays.lightboxGallery()?.index}
        readFile={lightboxReadFile()}
        onIndexChange={props.shell.overlays.showLightboxImage}
        onClose={props.shell.overlays.closeLightbox}
      />
      <FilePreviewDialog
        target={props.shell.overlays.filePreview()}
        isMobile={props.shell.layout.isMobile()}
        byKeyboard={props.shell.overlays.filePreviewByKeyboard()}
        readFile={filePreviewReadFile()}
        listDirectory={filePreviewListDirectory()}
        connected={filePreviewConnected()}
        getReturnFocusEl={props.shell.overlays.filePreviewReturnFocus}
        onOpenLightbox={props.shell.overlays.openLightbox}
        onClose={props.shell.overlays.closeFilePreview}
      />
      <VisualDialog
        target={props.shell.overlays.visualDialog()}
        isMobile={props.shell.layout.isMobile()}
        onClose={props.shell.overlays.closeVisualDialog}
      />
      <WhatsNewDialog
        open={props.shell.overlays.whatsNewOpen()}
        meta={props.updates.whatsNew}
        isMobile={props.shell.layout.isMobile()}
        getReturnFocusEl={props.updates.getWhatsNewReturnFocus}
        onClick={props.onDialogClick}
        onDisplayed={props.updates.onWhatsNewViewed}
        onClose={props.shell.overlays.closeWhatsNew}
      />
      <QuickSwitcher
        open={props.shell.overlays.quickSwitcherOpen()}
        isMobile={props.shell.layout.isMobile()}
        items={quickSwitcherItems()}
        currentThreadId={props.shell.navigation.routeThreadId()}
        history={historyBinding}
        onClose={(promoted) => {
          props.shell.overlays.setQuickSwitcherOpen(false);
          if (promoted && props.shell.newThread.newThreadOpen()) {
            props.shell.newThread.focusComposer();
          }
        }}
        onSelect={runSwitcherItem}
        onPeekThread={(threadId, byKeyboard, returnFocusEl) =>
          props.threads.peek.peek(threadId, byKeyboard, returnFocusEl)
        }
      />
      <GitDialog
        view={props.shell.locationGit.changesView()}
        diff={props.shell.locationGit.locationDiff}
        history={props.shell.locationGit.gitHistory}
        branch={gitBranch()}
        ahead={aheadCount()}
        behind={behindCount()}
        isMobile={props.shell.layout.isMobile()}
        motion={props.shell.locationGit.changesMotion()}
        getReturnFocusEl={props.shell.locationGit.changesReturnFocus}
        onViewChange={props.shell.locationGit.setChangesView}
        onClose={props.shell.locationGit.closeChanges}
      />
      <Show when={props.shell.worktreeSetup}>
        {(setup) => (
          <WorktreeSetupDialog
            open={props.shell.overlays.worktreeSetupOpen()}
            setup={setup()}
            worktreeName={props.shell.worktreeName?.() ?? null}
            hostId={props.shell.worktreeHostId?.()}
            isMobile={props.shell.layout.isMobile()}
            byKeyboard={props.shell.overlays.worktreeSetupByKeyboard()}
            getReturnFocusEl={worktreeSetupReturnFocus}
            onClose={props.shell.overlays.closeWorktreeSetup}
          />
        )}
      </Show>
      <TerminalDialog
        store={props.shell.threadDialogs.terminals}
        connection={terminalConnection}
        isMobile={props.shell.layout.isMobile()}
        motion={props.shell.threadDialogs.terminalMotion()}
        signInSession={props.shell.threadDialogs.pendingSignIn()}
        onRetrySignIn={props.shell.threadDialogs.retrySignIn}
        getReturnFocusEl={props.shell.threadDialogs.terminalReturnFocus}
        onClose={props.shell.threadDialogs.closeTerminal}
      />
      <ThreadPeekDialog
        peek={props.threads.peek}
        lookup={props.threads.threadLookup}
        scope={props.threads.peekScope}
        connState={props.shell.daemon.connState()}
        threads={props.shell.daemon.threads()}
        skillCache={props.threads.skillCache}
        isMobile={props.shell.layout.isMobile()}
        summarize={props.threads.summarizeThread}
        harness={{
          resolve: (parentThreadId, subagentId) =>
            props.threads.harnessSubagents
              .forThread(parentThreadId)
              .find((s) => s.id === subagentId) ?? null,
          clientFor: (parentThreadId) => props.shell.daemon.getClientForThread(parentThreadId),
          cwdFor: (parentThreadId) =>
            props.shell.daemon.threads().find((t) => t.id === parentThreadId)?.cwd ??
            props.threads.archivedThreads?.().find((t) => t.id === parentThreadId)?.cwd ??
            selectedCwd(),
          subscriptionFor: (parentThreadId) =>
            props.threads.harnessSubagents.subscription(parentThreadId),
          onTimeline: props.threads.harnessSubagents.onTimeline,
          onRecover: props.threads.harnessSubagents.recover,
        }}
        canOpen={props.shell.navigation.isSelectable}
        onOpen={props.threads.onOpenPeekedThread}
        onTurnStatusChange={(id, status) => {
          if (!props.shell.newThread.pendingThreadIds().has(id))
            props.shell.daemon.patchThreadStatus(id, status);
        }}
        onRespond={respondToPeekPermission}
        onRestore={restorePeekThread}
        onClick={props.onDialogClick}
      />
      <SettingsDialog
        open={props.shell.settings.open()}
        isMobile={props.shell.layout.isMobile()}
        motion={props.shell.settings.motion()}
        tab={props.shell.settings.tab()}
        onTabChange={props.shell.settings.setTab}
        onClose={props.shell.settings.close}
        getReturnFocusEl={props.shell.settings.returnFocus}
        restoreFocus={props.shell.settings.restoreFocus()}
        onBeforeClose={props.shell.settings.guard}
        onRequestDialogClose={props.shell.settings.completeDiscard}
        harnessCatalog={props.shell.settings.harnessCatalog()}
        primaryHarnessCatalog={props.threads.harnessCatalog.catalog()}
        alternateAccounts={props.shell.settings.alternateAccounts()}
        usageReports={props.threads.usage.reports()}
        apiKeys={props.threads.apiKeys}
        hosts={props.shell.settings.hosts}
        hostScope={props.shell.settings.hostScope()}
        primaryClient={props.shell.settings.primaryClient()}
        primaryConnected={primaryConnected()}
        onSignInAccount={(request) => {
          const scopeHost = props.shell.settings.hostScope();
          const targetHostId = scopeHost?.isRemote ? scopeHost.value : null;
          batch(() => {
            props.shell.settings.close();
            props.shell.threadDialogs.startSignIn(request, targetHostId);
          });
        }}
        onAccountsChanged={refreshAccounts}
        entryPage={props.shell.settings.entryPage()}
        onEntryPageShown={props.shell.settings.clearEntryPage}
        projectDefaults={props.shell.settings.projectDefaults}
        client={props.shell.settings.client()}
        connected={props.shell.settings.connected()}
        onRegisterCloseGuard={props.shell.settings.registerCloseGuard}
        appUpdates={props.updates.appUpdates}
        onShowUpdateInSidebar={props.updates.onShowUpdateInSidebar}
        onWhatsNewViewed={props.updates.onWhatsNewViewed}
        onClick={props.onDialogClick}
        schedulesForHost={props.shell.settings.schedulesForHost}
        profiles={props.shell.settings.profiles}
      />
      <NameDialogHost sheet={props.shell.layout.isMobile()} />
      <ArchiveWarningDialogHost sheet={props.shell.layout.isMobile()} />
      <Show when={props.shell.overlays.splashMounted()}>
        <SplashScreen
          phase={props.boot.phase()}
          error={props.boot.splashError().title}
          command={props.boot.splashError().command}
          hint={props.boot.splashError().hint}
          retrying={reconnecting()}
          onRetry={() => void props.shell.daemon.connect()}
          onExited={props.shell.overlays.removeSplash}
        />
      </Show>
    </>
  );
}
