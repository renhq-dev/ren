import { createMemo, Show } from "solid-js";
import Search from "lucide-solid/icons/search";
import Settings from "lucide-solid/icons/settings";
import type { HarnessKeyView } from "@ren/protocol/ren/credentials";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import type { createNewThreadStore } from "../../lib/threads/newThreadStore";
import type { createDaemonStore } from "../../lib/daemon/daemon";
import { chromeDragRegion } from "../../lib/platform/platform";
import { createDelayedPending } from "../../lib/pending";
import {
  formatBuildTooltip,
  type AppUpdatesStore,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdates";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  deleteSidebarFolder,
  renameSidebarFolder,
  reorderSidebarFolder,
  setSidebarSortMode,
  setThreadPinned,
} from "../../lib/sidebar/sidebar";
import type { createSidebarStore } from "../../lib/sidebar/sidebarStore";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import {
  moveUsageReport,
  reorderUsageReport,
  toggleUsageHidden,
  toggleUsagePin,
} from "../../lib/usage/usagePrefs";
import type { createUsageStore } from "../../lib/usage/usageStore";
import { SidebarUpdateCard } from "./SidebarUpdateCard";
import { ThreadList } from "./ThreadList";
import { UsageMenu } from "./UsageMenu";
import { preloadSettings } from "../settings/settingsTabs";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { LeftSidebarToggleButton, NewThreadButton } from "../topBar/topBarControls";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import styles from "../../App.module.css";

interface LeftSidebarProps {
  layout: ShellLayout;
  navigation: ThreadNavigation;
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    | "selectedId"
    | "connState"
    | "error"
    | "connect"
    | "initialLoaded"
    | "alternateAccounts"
    | "hostPool"
  >;
  sidebar: ReturnType<typeof createSidebarStore>;
  newThread: Pick<
    ReturnType<typeof createNewThreadStore>,
    | "newThreadOpen"
    | "hasContent"
    | "forkSourceTitle"
    | "creatingThreadIds"
    | "pendingThreadIds"
    | "effectiveSidebarState"
    | "discardDraft"
    | "folderId"
    | "setDraftFolder"
  >;
  usage: ReturnType<typeof createUsageStore>;
  appUpdates: AppUpdatesStore;
  updateFeedback: ManualCheckFeedback;
  onCheckForUpdates: () => void;
  onDismissUpdateError: () => void;
  antigravityKeyView: HarnessKeyView | null;
  claudeKeyView?: HarnessKeyView | null;
  reconnecting: boolean;
  listVisible: boolean;
  searchActive: boolean;
  findInThreadId: string | null;
  threadActions: ThreadActionHandlers;
  onRegisterFlip: (run: (<T>(mutate: () => T) => T) | null) => void;
  onFindInThread: () => void;
  onPeekThread: (threadId: string) => void;
  onOpenQuickSwitcher: () => void;
  onOpenSettings: (returnFocusEl: HTMLElement) => void;
  onClick: (e: MouseEvent) => void;
}

export function LeftSidebar(props: LeftSidebarProps) {
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const { layout, navigation, daemon, sidebar, newThread, usage, appUpdates } = props;
  let scrollEl: HTMLDivElement | undefined;
  const loaded = createMemo(() => daemon.initialLoaded() && sidebar.initialSettled());
  const checkSlow = createDelayedPending(() => appUpdates.manualChecking());
  const nativeBusy = createMemo(() => appUpdates.nativeBusy());
  const nativeSlow = createDelayedPending(nativeBusy);
  const hostLabel = createMemo(() => daemon.hostPool.primaryHost()?.label?.trim() || null);
  const buildTooltip = formatBuildTooltip(appUpdates.current.bundleId, appUpdates.current.builtAt);
  const onCheckForUpdates = createMemo(() => props.onCheckForUpdates);
  const onDismissUpdateError = createMemo(() => props.onDismissUpdateError);
  const draft = createMemo(() => {
    if (!newThread.newThreadOpen() && !newThread.hasContent()) return null;
    const forkSource = newThread.forkSourceTitle();
    return {
      active: newThread.newThreadOpen(),
      label: forkSource ? `Fork of ${forkSource}` : "New thread",
      forked: Boolean(forkSource),
      hasContent: newThread.hasContent(),
      folderId: newThread.folderId(),
    };
  });

  const hostLabelFor = (threadId: string): string | null => {
    if (!daemon.hostPool.multiHost()) return null;
    const hostId = hostIdFromKey(threadId);
    if (!hostId) return null;
    return daemon.hostPool.hostLabelFor(hostId);
  };

  return (
    <aside
      ref={layout.refs.aside}
      class={`${styles.pane} ${styles.leftSidebar} ${layout.isMobile() ? styles.isDrawer : ""} ${layout.leftSidebarVisible() ? styles.isOpen : ""}`}
      data-glide={
        layout.leftSidebarGliding() ? (layout.leftSidebarOpen() ? "in" : "out") : undefined
      }
      aria-hidden={!layout.leftSidebarPresent()}
      onClick={(e) => props.onClick(e)}
    >
      <div class={styles.paneHeader} data-tauri-drag-region={chromeDrag}>
        <Show
          when={layout.isMobile()}
          fallback={<span class={styles.barSlot} aria-hidden="true" />}
        >
          <LeftSidebarToggleButton layout={layout} open={layout.leftSidebarVisible()} />
        </Show>
        <div class={styles.paneHeaderMain}>
          <span class={styles.brand} data-reconnecting={props.reconnecting ? "true" : undefined}>
            ren
            <span class={styles.brandBloom} aria-hidden="true">
              ren
            </span>
          </span>
          <div class={styles.paneHeaderEnd}>
            <Show
              when={layout.isMobile()}
              fallback={<span class={styles.barPair} aria-hidden="true" />}
            >
              <Button
                icon
                size="lg"
                variant="ghost"
                onClick={() => props.onOpenQuickSwitcher()}
                aria-label="Open quick switcher"
                data-tooltip="Quick switcher"
              >
                <Search size={20} strokeWidth={1.75} />
              </Button>
              <NewThreadButton navigation={navigation} />
            </Show>
          </div>
        </div>
      </div>

      <div
        ref={(el) => {
          scrollEl = el;
          layout.refs.paneScroll(el);
          attachScrollFade(el);
        }}
        class={styles.paneScroll}
      >
        <ThreadList
          sections={navigation.displayedSections()}
          nodeById={navigation.sidebarNodeMap()}
          creatingThreadIds={newThread.creatingThreadIds()}
          pendingThreadIds={newThread.pendingThreadIds()}
          selectedId={daemon.selectedId()}
          connState={daemon.connState()}
          initialLoaded={loaded()}
          error={layout.isMobile() ? daemon.error() : null}
          onRetry={() => void daemon.connect()}
          sidebarState={newThread.effectiveSidebarState()}
          collapsedFolders={sidebar.collapsedFolders()}
          collapsedSections={sidebar.collapsedSections()}
          visible={props.listVisible}
          draft={draft()}
          draftActive={newThread.newThreadOpen()}
          onSelectDraft={navigation.returnToDraft}
          onDiscardDraft={newThread.discardDraft}
          onMoveDraftToFolder={(folderId) => newThread.setDraftFolder(folderId)}
          onSortChange={(mode) => sidebar.mutate((s) => setSidebarSortMode(s, mode))}
          onSelect={(id) => navigation.selectThread(id, true)}
          onPeek={props.onPeekThread}
          onPinThread={(threadId) => {
            sidebar.mutate((s) => setThreadPinned(s, threadId, true));
            sidebar.expandSection("pinned");
          }}
          onRenameFolder={(folderId, name) =>
            sidebar.mutate((s) => renameSidebarFolder(s, folderId, name))
          }
          onReorderFolder={(folderId, toIndex) =>
            sidebar.mutate((s) => reorderSidebarFolder(s, folderId, toIndex))
          }
          onDeleteFolder={(folderId) => sidebar.mutate((s) => deleteSidebarFolder(s, folderId))}
          onToggleFolderCollapsed={(folderId) => sidebar.toggleFolderCollapsed(folderId)}
          onToggleSectionCollapsed={(section) => sidebar.toggleSectionCollapsed(section)}
          onExpandFolder={(folderId) => sidebar.expandFolder(folderId)}
          onExpandSection={(section) => sidebar.expandSection(section)}
          onNewThreadIn={(folderId) => navigation.openNewThread("", folderId)}
          threadActions={props.threadActions}
          findInThreadId={props.findInThreadId}
          onFindInThread={props.onFindInThread}
          searchActive={props.searchActive}
          onRegisterFlip={props.onRegisterFlip}
          hostLabelFor={hostLabelFor}
          scrollContainer={() => scrollEl}
        />
      </div>

      <SidebarUpdateCard
        notice={appUpdates.notice()}
        shell={appUpdates.shell}
        feedback={props.updateFeedback}
        latestVersion={appUpdates.latestVersion()}
        hostVersion={appUpdates.hostManifest()?.appVersion ?? null}
        hostLabel={hostLabel()}
        nativeStatus={appUpdates.nativeUpdateStatus()}
        nativeVersion={appUpdates.nativeVersion()}
        nativeBusy={nativeBusy()}
        nativePending={nativeSlow()}
        nativeError={appUpdates.nativeError()}
        checking={appUpdates.manualChecking()}
        checkPending={checkSlow()}
        onReload={() => void appUpdates.reload()}
        onCheckAgain={() => void appUpdates.checkNow()}
        onRetryCheck={() => onCheckForUpdates()()}
        onRelaunch={() => void appUpdates.relaunchApp()}
        onInstallNative={() => void appUpdates.installNativeUpdate()}
        onDismiss={() => appUpdates.dismiss()}
        onDismissError={() => onDismissUpdateError()()}
      />

      <div class={styles.paneFooter}>
        <div class={styles.paneFooterUsage}>
          <UsageMenu
            reports={usage.reports()}
            alternateAccounts={daemon.alternateAccounts()}
            antigravityKeyView={props.antigravityKeyView}
            claudeKeyView={props.claudeKeyView}
            loaded={usage.loaded()}
            refreshingAll={usage.refreshingAll()}
            refreshingIds={usage.refreshingIds()}
            error={usage.error()}
            nowMs={usage.nowMs()}
            isMobile={layout.isMobile()}
            leftSidebarVisible={layout.leftSidebarVisible()}
            onOpenChange={(isOpen) => usage.setClockActive(isOpen)}
            onSyncClock={() => usage.syncClock()}
            onEnsureFresh={() => usage.ensureFresh()}
            onRefreshAll={() => usage.refreshAll()}
            onRefreshReport={(id) => usage.refreshReport(id)}
            pins={sidebar.state().usagePins}
            unpinned={sidebar.state().usageUnpinned}
            order={sidebar.state().usageOrder}
            hidden={sidebar.state().usageHidden}
            onTogglePin={(key, defaults, nextPinned, hideKey) =>
              toggleUsagePin(sidebar, key, defaults, nextPinned, hideKey)
            }
            onMoveReport={(id, delta, reports) => moveUsageReport(sidebar, id, delta, reports)}
            onReorderReport={(id, toIndex, reports) =>
              reorderUsageReport(sidebar, id, toIndex, reports)
            }
            onToggleHidden={(key) => toggleUsageHidden(sidebar, key)}
          />
        </div>
        <BaseButton
          class={styles.footerVersion}
          disabled={appUpdates.manualChecking()}
          aria-label={`v${__REN_VERSION__}, check for updates`}
          data-tooltip="Check for updates"
          data-tooltip-detail={buildTooltip}
          onClick={() => onCheckForUpdates()()}
        >
          {`v${__REN_VERSION__}`}
        </BaseButton>
        <Show when={layout.isMobile()}>
          <Button
            icon
            size="md"
            class={styles.footerSettings}
            data-focus-key="settings"
            onClick={(e) => props.onOpenSettings(e.currentTarget)}
            onPointerEnter={() => void preloadSettings().catch(() => {})}
            aria-label="Settings"
            data-tooltip="Settings"
          >
            <Settings size={18} strokeWidth={2} />
          </Button>
        </Show>
      </div>
    </aside>
  );
}
