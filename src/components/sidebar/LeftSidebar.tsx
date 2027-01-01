import { createMemo, createSignal, Show, untrack } from "solid-js";
import Settings from "@lucide/solid/icons/settings";
import type { HarnessKeyView } from "@ren/protocol/ren/credentials";
import { hostIdFromKey, type HostKeyInput } from "../../lib/daemon/hostRef";
import type { NewThreadStore } from "../../lib/threads/newThreadStore";
import type { DaemonStore } from "../../lib/daemon/daemon";
import { chromeDragRegion } from "../../lib/platform/platform";
import type { ThreadPeek } from "../../lib/threads/threadPeek";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import type { AppUpdatesStore, ManualCheckFeedback } from "../../lib/platform/appUpdates";
import type { ReleaseMetadata } from "../../lib/platform/changelog";
import { bindObserver } from "../../lib/interaction/reactive";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SidebarStore } from "../../lib/sidebar/sidebarStore";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import {
  moveUsageReport,
  reorderUsageReport,
  toggleUsageHidden,
  toggleUsagePin,
} from "../../lib/usage/usageSidebar";
import type { createUsageStore } from "../../lib/usage/usageStore";
import { SidebarUpdateCard } from "./SidebarUpdateCard";
import { ThreadList } from "./ThreadList";
import { UsageMenu } from "./UsageMenu";
import { preloadSettings } from "../settings/SettingsDialog";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import {
  LeftSidebarToggleButton,
  NewThreadButton,
  QuickSwitcherButton,
} from "../topBar/topBarControls";
import { Button } from "../ui/Button";
import { IconBadge } from "../ui/IconBadge";
import { StatusDot } from "../ui/StatusDot";
import styles from "../../App.module.css";

interface LeftSidebarProps {
  layout: Pick<
    ShellLayout,
    | "isMobile"
    | "leftSidebarPresent"
    | "leftSidebarVisible"
    | "leftSidebarOpen"
    | "leftSidebarGliding"
    | "mobileLeftSidebarMotion"
    | "toggleLeftSidebar"
    | "runWhenMainInteractive"
  > & { refs: Pick<ShellLayout["refs"], "aside" | "paneScroll"> };
  navigation: Pick<
    ThreadNavigation,
    "displayedSections" | "sidebarNodeMap" | "selectThread" | "openNewThread"
  >;
  daemon: Pick<
    DaemonStore,
    | "selectedId"
    | "connState"
    | "error"
    | "connect"
    | "initialLoaded"
    | "alternateAccounts"
    | "hostPool"
  >;
  sidebar: Pick<
    SidebarStore,
    | "initialSettled"
    | "collapsedFolders"
    | "collapsedSections"
    | "setSortMode"
    | "setThreadPinned"
    | "expandSection"
    | "renameFolder"
    | "moveFolder"
    | "deleteFolder"
    | "toggleFolderCollapsed"
    | "toggleSectionCollapsed"
    | "expandFolder"
    | "state"
    | "setUsagePinned"
    | "reorderUsage"
    | "setUsageHidden"
  >;
  newThread: Pick<
    NewThreadStore,
    | "newThreadOpen"
    | "hasContent"
    | "creatingThreadIds"
    | "pendingThreadIds"
    | "effectiveSidebarState"
  >;
  usage: Pick<
    ReturnType<typeof createUsageStore>,
    | "reports"
    | "loaded"
    | "refreshingAll"
    | "refreshingIds"
    | "error"
    | "nowMs"
    | "setClockActive"
    | "syncClock"
    | "ensureFresh"
    | "refreshAll"
    | "refreshReport"
  >;
  appUpdates: Pick<
    AppUpdatesStore,
    | "remoteHostUpdate"
    | "manualChecking"
    | "nativeBusy"
    | "notice"
    | "hostUpdate"
    | "shell"
    | "latestVersion"
    | "hostManifest"
    | "nativeUpdateStatus"
    | "nativeVersion"
    | "nativeAvailableVersion"
    | "nativeError"
    | "reload"
    | "relaunchApp"
    | "installNativeUpdate"
    | "dismiss"
  >;
  updateFeedback: ManualCheckFeedback;
  postUpdateNotes?: ReleaseMetadata | null;
  onCheckForUpdates: () => void;
  onDismissUpdateError: () => void;
  onOpenWhatsNew?: (returnFocusEl: HTMLElement | null) => void;
  onDismissWhatsNew?: () => void;
  antigravityKeyView: HarnessKeyView | null;
  claudeKeyView?: HarnessKeyView | null;
  reconnecting: boolean;
  suppressConnectionError?: boolean | undefined;
  listVisible: boolean;
  searchActive: boolean;
  findInThreadId: string | null;
  threadActions: ThreadActionHandlers;
  onRegisterFlip: (run: (<T>(mutate: () => T) => T) | null) => void;
  onFindInThread: (byKeyboard?: boolean) => void;
  onPeekThread: ThreadPeek["peek"];
  onOpenQuickSwitcher: (byKeyboard: boolean) => void;
  onOpenSettings: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onOpenHarness?: (harnessId: string, opener: HTMLElement | null, hostId?: string | null) => void;
  onClick: (e: MouseEvent) => void;
}

const BRAND_NAME = "ren";

export function LeftSidebar(props: LeftSidebarProps) {
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const { layout, navigation, daemon, sidebar, newThread, usage, appUpdates } = untrack(() => ({
    layout: props.layout,
    navigation: props.navigation,
    daemon: props.daemon,
    sidebar: props.sidebar,
    newThread: props.newThread,
    usage: props.usage,
    appUpdates: props.appUpdates,
  }));
  const [scrollEl, setScrollEl] = createSignal<HTMLDivElement | undefined>();
  let settingsBtnEl: HTMLButtonElement | undefined;
  bindObserver(
    () => (layout.leftSidebarPresent() ? scrollEl() : undefined),
    (el) => {
      const fade = attachScrollFade(el);
      return () => fade.stop();
    },
  );
  const loaded = createMemo(() => daemon.initialLoaded() && sidebar.initialSettled());
  const hostUpdateLabel = createMemo(() =>
    appUpdates.remoteHostUpdate() ? t("platform.updates.hostAvailable") : undefined,
  );

  const checkSlow = createDelayedPending(() => appUpdates.manualChecking());
  const nativeBusy = createMemo(() => appUpdates.nativeBusy());
  const nativeSlow = createDelayedPending(nativeBusy);
  const onCheckForUpdates = createMemo(() => props.onCheckForUpdates);
  const onDismissUpdateError = createMemo(() => props.onDismissUpdateError);
  const onOpenWhatsNew = createMemo(() => props.onOpenWhatsNew);
  const onDismissWhatsNew = createMemo(() => props.onDismissWhatsNew);
  const draftDot = createMemo(() => !newThread.newThreadOpen() && newThread.hasContent());

  const keyHostLabelFor = (threadId: HostKeyInput): string | null => {
    if (!daemon.hostPool.multiHostActive()) return null;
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
      data-motion={layout.isMobile() ? layout.mobileLeftSidebarMotion() : undefined}
      role={layout.isMobile() && layout.leftSidebarVisible() ? "dialog" : undefined}
      aria-modal={layout.isMobile() && layout.leftSidebarVisible() ? "true" : undefined}
      aria-label={t("sidebar.landmark.threads")}
      aria-hidden={layout.leftSidebarPresent() ? "false" : "true"}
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
          <span
            class={styles.brand}
            translate="no"
            data-reconnecting={props.reconnecting ? "true" : undefined}
          >
            <span class={styles.brandMark} aria-hidden="true" />
            <span class={styles.brandWord}>
              {BRAND_NAME}
              <span class={styles.brandBloom} aria-hidden="true">
                {BRAND_NAME}
              </span>
            </span>
          </span>
          <div class={styles.paneHeaderEnd}>
            <Show
              when={layout.isMobile()}
              fallback={<span class={styles.barPair} aria-hidden="true" />}
            >
              <QuickSwitcherButton onOpen={props.onOpenQuickSwitcher} />
              <NewThreadButton navigation={navigation} hasDraft={draftDot()} />
            </Show>
          </div>
        </div>
      </div>

      <div
        ref={(el) => {
          setScrollEl(el);
          layout.refs.paneScroll(el);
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
          error={layout.isMobile() && !props.suppressConnectionError ? daemon.error() : null}
          onRetry={() => void daemon.connect()}
          sidebarState={newThread.effectiveSidebarState()}
          collapsedFolders={sidebar.collapsedFolders()}
          collapsedSections={sidebar.collapsedSections()}
          visible={props.listVisible}
          draftActive={newThread.newThreadOpen()}
          onSortChange={(mode) => sidebar.setSortMode(mode)}
          onSelect={(id, byKeyboard) => {
            navigation.selectThread(id, true);
            if (byKeyboard && layout.isMobile()) layout.runWhenMainInteractive(focusOpenedThread);
          }}
          onPeek={props.onPeekThread}
          onPinThread={(threadId) => {
            sidebar.setThreadPinned(threadId, true);
            sidebar.expandSection("pinned");
          }}
          onRenameFolder={(folderId, name) => sidebar.renameFolder(folderId, name)}
          onReorderFolder={(folderId, toIndex) => sidebar.moveFolder(folderId, toIndex)}
          onDeleteFolder={(folderId) => sidebar.deleteFolder(folderId)}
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
          keyHostLabelFor={keyHostLabelFor}
          scrollContainer={scrollEl}
        />
      </div>

      <SidebarUpdateCard
        floating
        notice={appUpdates.notice()}
        hostUpdate={appUpdates.hostUpdate()}
        shell={appUpdates.shell}
        feedback={props.updateFeedback}
        whatsNew={props.postUpdateNotes}
        latestVersion={appUpdates.latestVersion()}
        hostVersion={appUpdates.hostManifest()?.appVersion ?? null}
        nativeStatus={appUpdates.nativeUpdateStatus()}
        nativeVersion={appUpdates.nativeVersion()}
        nativeAvailableVersion={appUpdates.nativeAvailableVersion()}
        nativeBusy={nativeBusy()}
        nativePending={nativeSlow()}
        nativeError={appUpdates.nativeError()}
        checking={appUpdates.manualChecking()}
        checkPending={checkSlow()}
        onReload={() => void appUpdates.reload()}
        onRetryCheck={() => onCheckForUpdates()()}
        onRelaunch={() => void appUpdates.relaunchApp()}
        onInstallNative={() => void appUpdates.installNativeUpdate()}
        onDismiss={() => appUpdates.dismiss()}
        onDismissError={() => onDismissUpdateError()()}
        onOpenWhatsNew={(el) => onOpenWhatsNew()?.(settingsBtnEl ?? el)}
        onDismissWhatsNew={() => onDismissWhatsNew()?.()}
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
            onOpenHarness={props.onOpenHarness}
            pins={sidebar.state().usagePins}
            unpinned={sidebar.state().usageUnpinned}
            order={sidebar.state().usageOrder}
            hidden={sidebar.state().usageHidden}
            onTogglePin={(key, defaults, nextPinned, hideKey) =>
              toggleUsagePin(sidebar, key, defaults, nextPinned, hideKey)
            }
            onMoveReport={(id, delta, reports, displayedIds) =>
              moveUsageReport(sidebar, id, delta, reports, displayedIds)
            }
            onReorderReport={(id, toIndex, reports, displayedIds) =>
              reorderUsageReport(sidebar, id, toIndex, reports, displayedIds)
            }
            onToggleHidden={(key, nextHidden) => toggleUsageHidden(sidebar, key, nextHidden)}
          />
        </div>
        <Button
          ref={(el) => {
            settingsBtnEl = el;
          }}
          icon
          size="md"
          class={styles.footerSettings}
          data-focus-key="settings"
          onClick={(e) => {
            const byKeyboard = e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType));
            props.onOpenSettings(e.currentTarget, byKeyboard);
          }}
          onPointerEnter={preloadSettings}
          onFocus={preloadSettings}
          aria-label={t("sidebar.footer.settings")}
          aria-description={hostUpdateLabel()}
          data-tooltip-detail={hostUpdateLabel()}
          data-tooltip={t("sidebar.footer.settings")}
        >
          <IconBadge
            badge={hostUpdateLabel() ? <StatusDot tone="accent" /> : null}
            mark={!!hostUpdateLabel()}
          >
            <Settings size={18} strokeWidth={2} />
          </IconBadge>
        </Button>
      </div>
    </aside>
  );
}
