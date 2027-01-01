import { createMemo, Show, untrack } from "solid-js";
import { t } from "../lib/i18n/runtime";
import { RIGHT_SIDEBAR_MIN, LEFT_MAX } from "../lib/shell/layout";
import type { createAppUpdateLifecycle } from "../lib/shell/appUpdateLifecycle";
import type { createThreadActionHandlers } from "../lib/threads/threadActionHandlers";
import { useAppContext } from "./AppContext";
import { AppMainStage, type AppMainStageHandle } from "./AppMainStage";
import {
  focusablesInScope,
  isFocusableTarget,
  queryComposerInput,
} from "../lib/interaction/focusHandoff";
import { LeftSidebar } from "./sidebar/LeftSidebar";
import { PaneResizer } from "./sidebar/PaneResizer";
import { RightSidebarPanel } from "./rightSidebar/RightSidebarPanel";
import { TopChrome } from "./topBar/TopChrome";
import styles from "../App.module.css";

export default function AppShell(props: {
  handleRef: (handle: AppMainStageHandle | null) => void;
  updates: ReturnType<typeof createAppUpdateLifecycle>;
  onRegisterFlip: ReturnType<typeof createThreadActionHandlers>["registerSidebarFlip"];
  onFindInThread: (byKeyboard?: boolean) => void;
}) {
  const app = useAppContext();
  const updates = untrack(() => props.updates);
  const {
    layout,
    threadDialogs,
    apiKeys,
    hasBooted,
    notices,
    overlays,
    readyThread,
    peek,
    settings,
    locationGit,
  } = app;
  const inspector = {
    rightSidebar: app.rightSidebar,
    actions: app.rightSidebarActions,
    onClick: app.onContentClick,
    get held() {
      return app.stage.holding();
    },
    get thread() {
      return app.presentedReadyThread();
    },
    get sameWorktreeThreads() {
      return app.sameWorktreeThreads();
    },
  };
  const openQuickSwitcher = (byKeyboard: boolean) => {
    layout.closeMobileLeftSidebar();
    overlays.setQuickSwitcherOpen(true, byKeyboard);
  };

  const openSettings = (returnFocusEl: HTMLElement, byKeyboard = false) =>
    settings.openSettings(null, returnFocusEl, undefined, byKeyboard);

  const threadListVisible = createMemo(
    () =>
      layout.leftSidebarVisible() &&
      !settings.open() &&
      !overlays.whatsNewOpen() &&
      locationGit.changesView() === null &&
      !threadDialogs.terminals.isOpen(),
  );

  const skipToMain = (e: MouseEvent) => {
    e.preventDefault();
    if (layout.isMobile() && layout.mobileLeftSidebarOpen()) {
      layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    }
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      if (!main) return;
      const timeline = main.querySelector<HTMLElement>("[data-timeline-scroll]");
      const composer = queryComposerInput(main);
      const target = [timeline, composer, ...focusablesInScope(main), main].find((el) =>
        isFocusableTarget(el),
      );
      target?.focus({ preventScroll: true });
    });
  };

  return (
    <div
      ref={layout.refs.shell}
      class={`${styles.shell} ${layout.draggingPane() ? styles.isDragging : ""}`}
    >
      <a href="#main-content" tabindex={0} class={styles.skipLink} onClick={skipToMain}>
        {t("chrome.app.skipToMainContent")}
      </a>
      <Show when={!layout.isMobile()}>
        <TopChrome
          {...inspector}
          layout={layout}
          navigation={app.navigation}
          newThreadOpen={app.draftPresented()}
          hasDraft={app.newThread.hasContent()}
          hasRightSidebarContent={app.hasRightSidebarContent()}
          harnessBlocked={app.harnessBlocked()}
          hasTerminals={threadDialogs.terminals.hasTerminals()}
          updateDot={app.collapsedUpdateDot()}
          onOpenQuickSwitcher={openQuickSwitcher}
          onOpenTerminals={app.onOpenTerminals}
        />
      </Show>
      <div class={styles.titlebarDrag} aria-hidden="true" />
      <Show when={layout.isMobile()}>
        <div
          ref={layout.refs.scrim}
          class={styles.scrim}
          data-state={layout.mobileLeftSidebarOpen() ? "open" : "closed"}
          data-motion={layout.mobileLeftSidebarMotion()}
          aria-hidden={layout.mobileLeftSidebarOpen() ? "false" : "true"}
          onClick={() => layout.setMobileLeftSidebarOpen(false)}
        />
      </Show>

      <LeftSidebar
        layout={layout}
        navigation={app.navigation}
        daemon={app.daemon}
        sidebar={app.sidebar}
        newThread={app.newThread}
        usage={app.usage}
        appUpdates={app.appUpdates}
        threadActions={app.threadActions}
        onClick={app.onContentClick}
        updateFeedback={updates.manualUpdateCheck.feedback()}
        postUpdateNotes={updates.postUpdateNotes()}
        onCheckForUpdates={() => updates.checkForUpdates(false)}
        onDismissUpdateError={updates.manualUpdateCheck.dismissError}
        onOpenWhatsNew={updates.openWhatsNew}
        onDismissWhatsNew={updates.dismissPostUpdate}
        antigravityKeyView={apiKeys.antigravity.view()}
        claudeKeyView={apiKeys.claude.view()}
        reconnecting={hasBooted() && notices.reconnecting()}
        suppressConnectionError={notices.connection.value() !== null}
        listVisible={threadListVisible()}
        searchActive={overlays.quickSwitcherOpen()}
        findInThreadId={readyThread()?.id ?? null}
        onRegisterFlip={props.onRegisterFlip}
        onFindInThread={props.onFindInThread}
        onPeekThread={peek.peek}
        onOpenQuickSwitcher={openQuickSwitcher}
        onOpenSettings={openSettings}
        onOpenHarness={(harnessId, opener, hostId) =>
          settings.openSettings({ tab: "harnesses", page: { harnessId } }, opener, hostId)
        }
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

      <AppMainStage handleRef={props.handleRef} />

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
            {...inspector}
            ref={layout.refs.rightAside}
            showEmpty={app.draftPresented()}
            glide={
              layout.rightSidebarGliding() ? (layout.rightSidebarSlot() ? "in" : "out") : undefined
            }
          />
        </>
      </Show>
    </div>
  );
}
