import { batch, createMemo, Show, untrack, type Accessor } from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { ApiKeyStore } from "../lib/usage/apiKeyStore";
import type { AppOverlayStore } from "../lib/interaction/appOverlays";
import type { AppUpdatesStore } from "../lib/platform/appUpdates";
import type { CurrentReleaseNotes } from "../lib/platform/changelog";
import type { BootPhase } from "../lib/boot";
import type { HarnessSubagentStore } from "../lib/threads/harnessSubagents";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { fileReadHostId, type FileOrigin } from "../lib/media/filePreview";
import { createHostScope, type HostScope } from "../lib/daemon/hostScope";
import type { LocationGitStore } from "../lib/git/locationGitStore";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { createDaemonStore } from "../lib/daemon/daemon";
import { buildQuickSwitcherItems, type QuickSwitcherItem } from "../lib/sidebar/quickSwitcher";
import {
  focusablesInScope,
  focusFirstAvailable,
  queryComposerInput,
} from "../lib/interaction/focusHandoff";
import type {
  createHarnessCatalogSync,
  SettingsController,
} from "../lib/settings/settingsController";
import type { ShellLayout } from "../lib/shell/shellLayout";
import type { createSidebarStore } from "../lib/sidebar/sidebarStore";
import type { SkillCache } from "../lib/composer/skills";
import type { createThreadAttention } from "../lib/threads/threadAttention";
import type { ThreadNavigation } from "../lib/threads/threadNavigation";
import type { ThreadLookup, ThreadPeek } from "../lib/threads/threadPeek";
import type { createUsageStore } from "../lib/usage/usageStore";
import type { ThreadDialogs } from "../lib/threads/threadDialogs";
import { QuickSwitcher } from "./sidebar/QuickSwitcher";
import { SettingsDialog } from "./settings/SettingsDialog";
import { GitDialog } from "./git/GitDialog";
import { NameDialogHost } from "./ui/NameDialog";
import { ArchiveWarningDialogHost } from "./thread/ArchiveWarningDialog";
import { SubagentDialog } from "./thread/SubagentDialog";
import { TerminalDialog } from "./terminals/TerminalDialog";
import { ThreadPeekDialog, type ThreadPeekSummary } from "./thread/ThreadPeekDialog";
import { FilePreviewDialog } from "./timeline/FilePreviewDialog";
import { VisualDialog } from "./timeline/VisualDialog";
import { ContextMenuHost } from "./ui/ContextMenu";
import { ImageLightbox } from "./ui/ImageLightbox";
import { SplashScreen } from "./ui/SplashScreen";
import { TooltipHost } from "./ui/TooltipHost";
import { WhatsNewDialog } from "./whatsNew/WhatsNewDialog";

type ThreadAttention = ReturnType<typeof createThreadAttention>;
type DaemonStore = ReturnType<typeof createDaemonStore>;
type NewThreadStore = ReturnType<typeof createNewThreadStore>;
type HarnessCatalogSync = ReturnType<typeof createHarnessCatalogSync>;
type UsageStore = ReturnType<typeof createUsageStore>;

interface AppOverlaysProps {
  daemon: DaemonStore;
  sidebar: Pick<ReturnType<typeof createSidebarStore>, "expandFolder">;
  layout: ShellLayout;
  navigation: ThreadNavigation;
  newThread: NewThreadStore;
  locationGit: LocationGitStore;
  threadDialogs: ThreadDialogs;
  settings: SettingsController;
  attention: ThreadAttention;
  peek: ThreadPeek;
  peekScope: HostScope;
  threadLookup: ThreadLookup;
  archivedThreads?: Accessor<readonly RenAgent[]>;
  harnessSubagents: HarnessSubagentStore;
  harnessCatalog: HarnessCatalogSync;
  usage: UsageStore;
  apiKeys: Record<ApiKeyHarness, ApiKeyStore>;
  skillCache: SkillCache;
  appUpdates: AppUpdatesStore;
  whatsNew: CurrentReleaseNotes | null;
  onCheckForUpdates: () => void;
  onShowUpdateInSidebar: () => void;
  onOpenWhatsNew: (returnFocusEl: HTMLElement | null) => void;
  getWhatsNewReturnFocus: () => HTMLElement | null;
  readyThread: Accessor<RenAgent | null>;
  selectedThread: Accessor<RenAgent | null>;
  overlays: AppOverlayStore;
  bootPhase: Accessor<BootPhase>;
  splashError: Accessor<{ title: string | null; command: string | null; hint: string | null }>;
  summarizeThread: (thread: RenAgent) => ThreadPeekSummary;
  onOpenPeekedThread: (id: string) => void;
  onDialogClick: (e: MouseEvent) => void;
}

export function AppOverlays(props: AppOverlaysProps) {
  const lightboxImage = createMemo(() => {
    const gallery = props.overlays.lightboxGallery();
    return gallery ? (gallery.items[gallery.index] ?? null) : null;
  });
  const fileClient = (target: { origin: FileOrigin } | null | undefined) => {
    if (!target) return null;
    const hostId = fileReadHostId(target.origin);
    return hostId ? props.daemon.getClientForHost(hostId) : props.daemon.getClient();
  };
  const lightboxReadFile = createMemo(() => {
    const file = lightboxImage()?.file;
    if (!fileReadHostId(file?.origin) && props.daemon.connState() !== "connected") return null;
    return fileClient(file)?.readFile ?? null;
  });
  const filePreviewClient = createMemo(() => fileClient(props.overlays.filePreview()));
  const filePreviewReadFile = createMemo(() => filePreviewClient()?.readFile ?? null);
  const filePreviewListDirectory = createMemo(() => filePreviewClient()?.listDirectory ?? null);
  const filePreviewConnected = createMemo(
    () =>
      props.daemon.connState() === "connected" &&
      (!fileReadHostId(props.overlays.filePreview()?.origin) || filePreviewClient() !== null),
  );
  const primaryConnected = createMemo(() => props.daemon.connState() === "connected");
  const selectedCwd = createMemo(() => props.selectedThread()?.cwd ?? null);
  const reconnecting = createMemo(() => props.daemon.connState() === "reconnecting");
  const quickSwitcherItems = createMemo(() => {
    if (!props.overlays.quickSwitcherOpen()) return [];
    return buildQuickSwitcherItems({
      sections: props.navigation.sidebarSections(),
      threadFolders: props.newThread.effectiveSidebarState().agentFolders,
      catalog: props.newThread.primaryCatalog(),
      remoteCatalogs: props.daemon.hostPool.multiHost()
        ? props.daemon.hostPool.connectedChannels().map((channel) => ({
            serverId: channel.hostId,
            hostLabel: props.daemon.hostPool.hostLabelFor(channel.hostId),
            catalog: buildNewThreadCatalog(
              channel.projects(),
              props.daemon.locations().filter((w) => hostIdFromKey(w.id) === channel.hostId),
              props.daemon.threads().filter((a) => hostIdFromKey(a.id) === channel.hostId),
              channel.hostId,
            ),
          }))
        : undefined,
      hostLabelFor: props.daemon.hostPool.multiHost()
        ? (key) => {
            const hostId = hostIdFromKey(key);
            return hostId ? props.daemon.hostPool.hostLabelFor(hostId) : null;
          }
        : undefined,
      harnessSubagentsFor: props.harnessSubagents.forThread,
      terminals: props.threadDialogs.terminals.list().map((terminal) => ({
        terminal,
        location: props.threadDialogs.terminals.summarizeLocation(terminal),
      })),
      hasRightSidebarContent: Boolean(props.readyThread()) || props.locationGit.draft() !== null,
      hasGit: props.locationGit.hasGit(),
      hasThread: Boolean(props.readyThread()),
      canFocusComposer: queryComposerInput(props.layout.main()) !== null,
    });
  });
  const focusThreadsPane = () => {
    if (props.layout.isMobile() && !props.layout.mobileLeftSidebarOpen()) {
      props.layout.toggleLeftSidebar("shortcut");
    } else if (!props.layout.isMobile() && !props.layout.leftSidebarOpen()) {
      props.layout.openLeftSidebar("shortcut");
    }
    requestAnimationFrame(() => {
      const aside = props.layout.aside();
      if (!aside) return;
      const current = aside.querySelector<HTMLElement>('[aria-current="page"]');
      focusFirstAvailable([current, ...focusablesInScope(aside)], { reveal: true });
    });
  };
  const focusTimelinePane = () => {
    const layout = props.layout;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      const timeline = main?.querySelector<HTMLElement>("[data-timeline-scroll]");
      focusFirstAvailable([timeline, main]);
    });
  };
  const focusComposerPane = () => {
    const layout = props.layout;
    const newThread = props.newThread;
    layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    layout.runWhenMainInteractive(() => {
      if (newThread.newThreadOpen()) newThread.focusComposer();
      const main = layout.main();
      const input = queryComposerInput(main);
      focusFirstAvailable([input, ...focusablesInScope(main), main]);
    });
  };
  const focusDetailsPane = () => {
    props.layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    props.layout.openRightSidebar("shortcut");
    if (props.layout.rightSidebarDockable()) {
      requestAnimationFrame(() => {
        const right = props.layout.rightAside();
        if (!right) return;
        focusFirstAvailable(focusablesInScope(right), { reveal: true });
      });
    }
  };
  const runSwitcherItem = (item: QuickSwitcherItem, byKeyboard = false) => {
    if (item.kind === "thread") {
      props.navigation.selectThread(item.threadId, true);
    } else if (item.kind === "harnessSubagent") {
      props.peek.peekHarness(item.parentThreadId, item.subagentId, byKeyboard, null);
    } else if (item.kind === "folder") {
      props.sidebar.expandFolder(item.folderId);
      props.layout.revealFolder(item.folderId, { focus: true });
    } else if (item.kind === "project") props.navigation.openLocation(item.location);
    else if (item.kind === "terminal")
      props.threadDialogs.openTerminal(item.terminalId, null, byKeyboard);
    else if (item.action === "openTerminals")
      props.threadDialogs.openTerminal(null, null, byKeyboard);
    else if (item.action === "newThread") props.navigation.openNewThread();
    else if (item.action === "focusThreads") focusThreadsPane();
    else if (item.action === "focusTimeline") focusTimelinePane();
    else if (item.action === "focusComposer") focusComposerPane();
    else if (item.action === "focusDetails") focusDetailsPane();
    else if (item.action === "toggleLeftSidebar") props.layout.toggleLeftSidebar();
    else if (item.action === "toggleRightSidebar") props.layout.toggleRightSidebar();
    else if (item.action === "openGitChanges")
      props.locationGit.openGit("changes", null, byKeyboard);
    else if (item.action === "openSchedules")
      props.settings.openSettings("schedules", null, undefined, byKeyboard);
    else if (item.action === "openShortcuts")
      props.settings.openSettings("shortcuts", null, undefined, byKeyboard);
    else if (item.action === "checkForUpdates") props.onCheckForUpdates();
    else if (item.action === "openSettings")
      props.settings.openSettings(null, null, undefined, byKeyboard);
    else {
      const nextId = props.navigation.nextAttentionThreadId();
      if (nextId) props.navigation.selectThread(nextId, true);
    }
  };
  const gitBranch = createMemo(() => props.locationGit.location()?.branch ?? null);
  const subagentHostId = createMemo(() =>
    hostIdFromKey(props.threadDialogs.subagentParentThreadId()),
  );
  const subagentOpen = createMemo(() => props.threadDialogs.selectedSubagent() !== null);
  const subagentScope = createHostScope({
    daemon: untrack(() => props.daemon),
    hostId: subagentHostId,
    client: () => props.threadDialogs.subagentClient(),
    primaryCatalog: () => props.harnessCatalog.catalog(),
    enabled: subagentOpen,
  });
  const aheadCount = createMemo(() => props.locationGit.location()?.aheadCount ?? 0);
  const behindCount = createMemo(() => props.locationGit.location()?.behindCount ?? 0);
  const historyBinding = {
    get client() {
      return props.daemon.getClient();
    },
    onResume: (thread: Parameters<DaemonStore["resumeThread"]>[0]) =>
      props.daemon.resumeThread(thread),
    onRestore: (worktree: Parameters<DaemonStore["restoreWorktree"]>[0]) =>
      props.daemon.restoreWorktree(worktree),
    onImport: (session: Parameters<DaemonStore["importSession"]>[0]) =>
      props.daemon.importSession(session),
    onOpenThread: (id: string) => props.navigation.selectThread(id, true),
    onOpenWorktree: (worktree: { id: string }) =>
      props.navigation.openLocation({ kind: "workspace", workspaceId: worktree.id }),
    get hostLabel() {
      return props.daemon.hostPool.multiHost() ? props.daemon.hostPool.hostLabelFor(null) : null;
    },
  };
  const daemon = createMemo(() => props.daemon);
  const attention = createMemo(() => props.attention);
  const harnessCatalog = createMemo(() => props.harnessCatalog);
  const usage = createMemo(() => props.usage);
  const respondToPeekPermission = async (
    id: string,
    requestId: string,
    response: RenAgentPermissionResponse,
  ) => {
    const client = daemon().getClientForThread(id);
    if (!client) throw new Error("Host is offline.");
    attention().markThreadRead(id);
    await client.respondToPermission(id, requestId, response);
  };
  const restorePeekThread = async (thread: Parameters<DaemonStore["resumeThread"]>[0]) => {
    await daemon().resumeThread(thread);
  };
  const refreshAccounts = async () => {
    harnessCatalog().refresh();
    await Promise.allSettled([daemon().profiles.refresh(), usage().refreshAll()]);
  };

  return (
    <>
      <ContextMenuHost />
      <TooltipHost />
      <ImageLightbox
        image={lightboxImage()}
        items={props.overlays.lightboxGallery()?.items}
        index={props.overlays.lightboxGallery()?.index}
        readFile={lightboxReadFile()}
        onIndexChange={props.overlays.showLightboxImage}
        onClose={props.overlays.closeLightbox}
      />
      <FilePreviewDialog
        target={props.overlays.filePreview()}
        isMobile={props.layout.isMobile()}
        byKeyboard={props.overlays.filePreviewByKeyboard()}
        readFile={filePreviewReadFile()}
        listDirectory={filePreviewListDirectory()}
        connected={filePreviewConnected()}
        getReturnFocusEl={props.overlays.filePreviewReturnFocus}
        onOpenLightbox={props.overlays.openLightbox}
        onClose={props.overlays.closeFilePreview}
      />
      <VisualDialog
        target={props.overlays.visualDialog()}
        isMobile={props.layout.isMobile()}
        onClose={props.overlays.closeVisualDialog}
      />
      <WhatsNewDialog
        open={props.overlays.whatsNewOpen()}
        notes={props.whatsNew}
        isMobile={props.layout.isMobile()}
        getReturnFocusEl={props.getWhatsNewReturnFocus}
        onClick={props.onDialogClick}
        onClose={props.overlays.closeWhatsNew}
      />
      <QuickSwitcher
        open={props.overlays.quickSwitcherOpen()}
        isMobile={props.layout.isMobile()}
        items={quickSwitcherItems()}
        currentThreadId={props.navigation.routeThreadId()}
        history={historyBinding}
        onClose={(promoted) => {
          props.overlays.setQuickSwitcherOpen(false);
          if (promoted && props.newThread.newThreadOpen()) props.newThread.focusComposer();
        }}
        onSelect={runSwitcherItem}
        onPeekThread={(threadId, byKeyboard, returnFocusEl) =>
          props.peek.peek(threadId, byKeyboard, returnFocusEl)
        }
      />
      <GitDialog
        view={props.locationGit.changesView()}
        diff={props.locationGit.locationDiff}
        history={props.locationGit.gitHistory}
        branch={gitBranch()}
        ahead={aheadCount()}
        behind={behindCount()}
        isMobile={props.layout.isMobile()}
        motion={props.locationGit.changesMotion()}
        getReturnFocusEl={props.locationGit.changesReturnFocus}
        onViewChange={props.locationGit.setChangesView}
        onClose={props.locationGit.closeChanges}
      />
      <TerminalDialog
        store={props.threadDialogs.terminals}
        isMobile={props.layout.isMobile()}
        motion={props.threadDialogs.terminalMotion()}
        signInSession={props.threadDialogs.pendingSignIn()}
        onRetrySignIn={props.threadDialogs.retrySignIn}
        getReturnFocusEl={props.threadDialogs.terminalReturnFocus}
        onClose={props.threadDialogs.closeTerminal}
      />
      <SubagentDialog
        client={props.threadDialogs.subagentClient()}
        subscription={props.harnessSubagents.subscription(
          props.threadDialogs.subagentParentThreadId(),
        )}
        onRecover={props.harnessSubagents.recover}
        parentThreadId={props.threadDialogs.subagentParentThreadId()}
        subagent={props.threadDialogs.selectedSubagent()}
        cwd={selectedCwd()}
        threads={props.daemon.threads()}
        catalog={subagentScope.catalog()}
        alternateAccounts={subagentScope.alternateAccounts()}
        isMobile={props.layout.isMobile()}
        byKeyboard={props.threadDialogs.subagentOpenedByKeyboard()}
        getReturnFocusEl={props.threadDialogs.subagentReturnFocus}
        restoreFocus={props.threadDialogs.subagentRestoreFocus()}
        onTimeline={props.harnessSubagents.onTimeline}
        onClick={props.onDialogClick}
        onClose={props.threadDialogs.closeSubagent}
      />
      <ThreadPeekDialog
        peek={props.peek}
        lookup={props.threadLookup}
        scope={props.peekScope}
        connState={props.daemon.connState()}
        threads={props.daemon.threads()}
        skillCache={props.skillCache}
        isMobile={props.layout.isMobile()}
        summarize={props.summarizeThread}
        harness={{
          resolve: (parentThreadId, subagentId) =>
            props.harnessSubagents.forThread(parentThreadId).find((s) => s.id === subagentId) ??
            null,
          clientFor: (parentThreadId) => props.daemon.getClientForThread(parentThreadId),
          cwdFor: (parentThreadId) =>
            props.daemon.threads().find((t) => t.id === parentThreadId)?.cwd ??
            props.archivedThreads?.().find((t) => t.id === parentThreadId)?.cwd ??
            selectedCwd(),
          subscriptionFor: (parentThreadId) => props.harnessSubagents.subscription(parentThreadId),
          onTimeline: props.harnessSubagents.onTimeline,
          onRecover: props.harnessSubagents.recover,
        }}
        canOpen={props.navigation.isSelectable}
        onOpen={props.onOpenPeekedThread}
        onTurnStatusChange={(id, status) => {
          if (!props.newThread.pendingThreadIds().has(id))
            props.daemon.patchThreadStatus(id, status);
        }}
        onRespond={respondToPeekPermission}
        onRestore={restorePeekThread}
        onClick={props.onDialogClick}
      />
      <SettingsDialog
        open={props.settings.open()}
        isMobile={props.layout.isMobile()}
        motion={props.settings.motion()}
        tab={props.settings.tab()}
        onTabChange={props.settings.setTab}
        onClose={props.settings.close}
        getReturnFocusEl={props.settings.returnFocus}
        restoreFocus={props.settings.restoreFocus()}
        onBeforeClose={props.settings.guard}
        onRequestDialogClose={props.settings.completeDiscard}
        harnessCatalog={props.settings.harnessCatalog()}
        primaryHarnessCatalog={props.harnessCatalog.catalog()}
        alternateAccounts={props.settings.alternateAccounts()}
        usageReports={props.usage.reports()}
        apiKeys={props.apiKeys}
        hosts={props.settings.hosts}
        hostScope={props.settings.hostScope()}
        primaryClient={props.settings.primaryClient()}
        primaryConnected={primaryConnected()}
        onSignInAccount={(request) => {
          const scopeHost = props.settings.hostScope();
          const targetHostId = scopeHost?.isRemote ? scopeHost.value : null;
          batch(() => {
            props.settings.close();
            props.threadDialogs.startSignIn(request, targetHostId);
          });
        }}
        onAccountsChanged={refreshAccounts}
        entryPage={props.settings.entryPage()}
        onEntryPageShown={props.settings.clearEntryPage}
        projectDefaults={props.settings.projectDefaults}
        client={props.settings.client()}
        connected={props.settings.connected()}
        onRegisterCloseGuard={props.settings.registerCloseGuard}
        appUpdates={props.appUpdates}
        onShowUpdateInSidebar={props.onShowUpdateInSidebar}
        onOpenWhatsNew={() => {
          const opener = props.settings.returnFocus();
          batch(() => {
            props.settings.close();
            props.onOpenWhatsNew(opener);
          });
        }}
        onClick={props.onDialogClick}
        schedulesForHost={props.settings.schedulesForHost}
        profiles={props.settings.profiles}
      />
      <NameDialogHost sheet={props.layout.isMobile()} />
      <ArchiveWarningDialogHost sheet={props.layout.isMobile()} />
      <Show when={props.overlays.splashMounted()}>
        <SplashScreen
          phase={props.bootPhase()}
          error={props.splashError().title}
          command={props.splashError().command}
          hint={props.splashError().hint}
          retrying={reconnecting()}
          onRetry={() => void props.daemon.connect()}
          onExited={props.overlays.removeSplash}
        />
      </Show>
    </>
  );
}
