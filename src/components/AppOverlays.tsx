import { batch, createMemo, Show, type Accessor } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { ApiKeyStore } from "../lib/usage/apiKeyStore";
import type { AppOverlayStore } from "../lib/interaction/appOverlays";
import type { AppUpdatesStore } from "../lib/platform/appUpdates";
import type { CurrentReleaseNotes } from "../lib/platform/changelog";
import type { BootPhase } from "../lib/boot";
import type { HarnessSubagentStore } from "../lib/threads/harnessSubagents";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { createHostScope, type HostScope } from "../lib/daemon/hostScope";
import type { LocationGitStore } from "../lib/git/locationGitStore";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { createDaemonStore } from "../lib/daemon/daemon";
import { buildQuickSwitcherItems, type QuickSwitcherItem } from "../lib/sidebar/quickSwitcher";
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
  const {
    daemon,
    sidebar,
    layout,
    navigation,
    newThread,
    locationGit,
    threadDialogs,
    settings,
    attention,
    peek,
    overlays,
  } = props;

  const lightboxImage = createMemo(() => {
    const gallery = overlays.lightboxGallery();
    return gallery ? (gallery.items[gallery.index] ?? null) : null;
  });
  const fileClient = (target: { hostId?: string | null } | null | undefined) => {
    if (!target) return null;
    return target.hostId ? daemon.getClientForHost(target.hostId) : daemon.getClient();
  };
  const lightboxReadFile = createMemo(() => {
    const file = lightboxImage()?.file;
    if (!file?.hostId && daemon.connState() !== "connected") return null;
    return fileClient(file)?.readFile ?? null;
  });
  const filePreviewClient = createMemo(() => fileClient(overlays.filePreview()));
  const filePreviewReadFile = createMemo(() => filePreviewClient()?.readFile ?? null);
  const filePreviewListDirectory = createMemo(() => filePreviewClient()?.listDirectory ?? null);
  const filePreviewConnected = createMemo(
    () =>
      daemon.connState() === "connected" &&
      (!overlays.filePreview()?.hostId || filePreviewClient() !== null),
  );
  const primaryConnected = createMemo(() => daemon.connState() === "connected");
  const selectedCwd = createMemo(() => props.selectedThread()?.cwd ?? null);
  const reconnecting = createMemo(() => daemon.connState() === "reconnecting");
  const quickSwitcherItems = createMemo(() => {
    if (!overlays.quickSwitcherOpen()) return [];
    return buildQuickSwitcherItems({
      sections: navigation.sidebarSections(),
      threadFolders: newThread.effectiveSidebarState().agentFolders,
      catalog: newThread.primaryCatalog(),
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
      terminals: threadDialogs.terminals.list().map((terminal) => ({
        terminal,
        location: threadDialogs.terminals.summarizeLocation(terminal),
      })),
      hasRightSidebarContent: Boolean(props.readyThread()) || locationGit.draft() !== null,
      hasGit: locationGit.hasGit(),
    });
  });
  const runSwitcherItem = (item: QuickSwitcherItem, byKeyboard = false) => {
    if (item.kind === "thread") {
      navigation.selectThread(item.threadId, true);
    } else if (item.kind === "folder") {
      sidebar.expandFolder(item.folderId);
      layout.revealFolder(item.folderId);
    } else if (item.kind === "project") navigation.openLocation(item.location);
    else if (item.kind === "terminal")
      threadDialogs.openTerminal(item.terminalId, null, byKeyboard);
    else if (item.action === "openTerminals") threadDialogs.openTerminal(null, null, byKeyboard);
    else if (item.action === "newThread") navigation.openNewThread();
    else if (item.action === "toggleLeftSidebar") layout.toggleLeftSidebar();
    else if (item.action === "toggleRightSidebar") layout.toggleRightSidebar();
    else if (item.action === "openGitChanges") locationGit.openGit("changes", null, byKeyboard);
    else if (item.action === "openSchedules")
      settings.openSettings("schedules", null, undefined, byKeyboard);
    else if (item.action === "openShortcuts")
      settings.openSettings("shortcuts", null, undefined, byKeyboard);
    else if (item.action === "checkForUpdates") props.onCheckForUpdates();
    else if (item.action === "openSettings")
      settings.openSettings(null, null, undefined, byKeyboard);
    else {
      const nextId = navigation.nextAttentionThreadId();
      if (nextId) navigation.selectThread(nextId, true);
    }
  };
  const gitBranch = createMemo(() => locationGit.location()?.branch ?? null);
  const subagentHostId = createMemo(() => hostIdFromKey(threadDialogs.subagentParentThreadId()));
  const subagentOpen = createMemo(() => threadDialogs.selectedSubagent() !== null);
  const subagentScope = createHostScope({
    daemon,
    hostId: subagentHostId,
    client: threadDialogs.subagentClient,
    primaryCatalog: props.harnessCatalog.catalog,
    enabled: subagentOpen,
  });
  const aheadCount = createMemo(() => locationGit.location()?.aheadCount ?? 0);
  const behindCount = createMemo(() => locationGit.location()?.behindCount ?? 0);
  const historyBinding = {
    get client() {
      return daemon.getClient();
    },
    onResume: daemon.resumeThread,
    onRestore: daemon.restoreWorktree,
    onImport: daemon.importSession,
    onOpenThread: (id: string) => navigation.selectThread(id, true),
    onOpenWorktree: (worktree: { id: string }) =>
      navigation.openLocation({ kind: "workspace", workspaceId: worktree.id }),
    get hostLabel() {
      return daemon.hostPool.multiHost() ? daemon.hostPool.hostLabelFor(null) : null;
    },
  };

  return (
    <>
      <ContextMenuHost />
      <TooltipHost />
      <ImageLightbox
        image={lightboxImage()}
        items={overlays.lightboxGallery()?.items}
        index={overlays.lightboxGallery()?.index}
        readFile={lightboxReadFile()}
        onIndexChange={overlays.showLightboxImage}
        onClose={overlays.closeLightbox}
      />
      <FilePreviewDialog
        target={overlays.filePreview()}
        isMobile={layout.isMobile()}
        readFile={filePreviewReadFile()}
        listDirectory={filePreviewListDirectory()}
        connected={filePreviewConnected()}
        getReturnFocusEl={overlays.filePreviewReturnFocus}
        onOpenLightbox={overlays.openLightbox}
        onClose={overlays.closeFilePreview}
      />
      <VisualDialog
        target={overlays.visualDialog()}
        isMobile={layout.isMobile()}
        onClose={overlays.closeVisualDialog}
      />
      <WhatsNewDialog
        open={overlays.whatsNewOpen()}
        notes={props.whatsNew}
        isMobile={layout.isMobile()}
        getReturnFocusEl={props.getWhatsNewReturnFocus}
        onClick={props.onDialogClick}
        onClose={overlays.closeWhatsNew}
      />
      <QuickSwitcher
        open={overlays.quickSwitcherOpen()}
        isMobile={layout.isMobile()}
        items={quickSwitcherItems()}
        currentThreadId={navigation.routeThreadId()}
        history={historyBinding}
        onClose={(promoted) => {
          overlays.setQuickSwitcherOpen(false);
          if (promoted && newThread.newThreadOpen()) newThread.focusComposer();
        }}
        onSelect={runSwitcherItem}
      />
      <GitDialog
        view={locationGit.changesView()}
        diff={locationGit.locationDiff}
        history={locationGit.gitHistory}
        branch={gitBranch()}
        ahead={aheadCount()}
        behind={behindCount()}
        isMobile={layout.isMobile()}
        motion={locationGit.changesMotion()}
        getReturnFocusEl={locationGit.changesReturnFocus}
        onViewChange={locationGit.setChangesView}
        onClose={locationGit.closeChanges}
      />
      <TerminalDialog
        store={threadDialogs.terminals}
        isMobile={layout.isMobile()}
        motion={threadDialogs.terminalMotion()}
        signInSession={threadDialogs.pendingSignIn()}
        onRetrySignIn={threadDialogs.retrySignIn}
        getReturnFocusEl={threadDialogs.terminalReturnFocus}
        onClose={threadDialogs.closeTerminal}
      />
      <SubagentDialog
        client={threadDialogs.subagentClient()}
        subscription={props.harnessSubagents.subscription(threadDialogs.subagentParentThreadId())}
        onRecover={props.harnessSubagents.recover}
        parentThreadId={threadDialogs.subagentParentThreadId()}
        subagent={threadDialogs.selectedSubagent()}
        cwd={selectedCwd()}
        threads={daemon.threads()}
        catalog={subagentScope.catalog()}
        alternateAccounts={subagentScope.alternateAccounts()}
        isMobile={layout.isMobile()}
        getReturnFocusEl={threadDialogs.subagentReturnFocus}
        restoreFocus={threadDialogs.subagentRestoreFocus()}
        onTimeline={props.harnessSubagents.onTimeline}
        onClick={props.onDialogClick}
        onClose={threadDialogs.closeSubagent}
      />
      <ThreadPeekDialog
        peek={peek}
        lookup={props.threadLookup}
        scope={props.peekScope}
        connState={daemon.connState()}
        threads={daemon.threads()}
        skillCache={props.skillCache}
        isMobile={layout.isMobile()}
        summarize={props.summarizeThread}
        canOpen={navigation.isSelectable}
        onOpen={props.onOpenPeekedThread}
        onTurnStatusChange={(id, status) => {
          if (!newThread.pendingThreadIds().has(id)) daemon.patchThreadStatus(id, status);
        }}
        onRespond={async (id, requestId, response) => {
          const client = daemon.getClientForThread(id);
          if (!client) throw new Error("Host is offline.");
          attention.markThreadRead(id);
          await client.respondToPermission(id, requestId, response);
        }}
        onRestore={async (thread) => {
          await daemon.resumeThread(thread);
        }}
        onClick={props.onDialogClick}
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
        primaryHarnessCatalog={props.harnessCatalog.catalog()}
        alternateAccounts={settings.alternateAccounts()}
        usageReports={props.usage.reports()}
        apiKeys={props.apiKeys}
        hosts={settings.hosts}
        hostScope={settings.hostScope()}
        primaryClient={settings.primaryClient()}
        primaryConnected={primaryConnected()}
        onSignInAccount={(request) => {
          const scopeHost = settings.hostScope();
          const targetHostId = scopeHost?.isRemote ? scopeHost.value : null;
          batch(() => {
            settings.close();
            threadDialogs.startSignIn(request, targetHostId);
          });
        }}
        onAccountsChanged={async () => {
          props.harnessCatalog.refresh();
          await Promise.allSettled([daemon.profiles.refresh(), props.usage.refreshAll()]);
        }}
        entryPage={settings.entryPage()}
        onEntryPageShown={settings.clearEntryPage}
        projectDefaults={settings.projectDefaults}
        client={settings.client()}
        connected={settings.connected()}
        onRegisterCloseGuard={settings.registerCloseGuard}
        appUpdates={props.appUpdates}
        onShowUpdateInSidebar={props.onShowUpdateInSidebar}
        onOpenWhatsNew={() => {
          const opener = settings.returnFocus();
          batch(() => {
            settings.close();
            props.onOpenWhatsNew(opener);
          });
        }}
        onClick={props.onDialogClick}
        schedulesForHost={settings.schedulesForHost}
        profiles={settings.profiles}
      />
      <NameDialogHost sheet={layout.isMobile()} />
      <ArchiveWarningDialogHost sheet={layout.isMobile()} />
      <Show when={overlays.splashMounted()}>
        <SplashScreen
          phase={props.bootPhase()}
          error={props.splashError().title}
          command={props.splashError().command}
          hint={props.splashError().hint}
          retrying={reconnecting()}
          onRetry={() => void daemon.connect()}
          onExited={overlays.removeSplash}
        />
      </Show>
    </>
  );
}
