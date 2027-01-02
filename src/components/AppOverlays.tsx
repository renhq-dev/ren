import { createMemo, lazy, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { dismissActionFailure } from "../lib/actionFailure";
import { t } from "../lib/i18n/runtime";
import {
  dismissFloatingNotice,
  dismissSwipedFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusablesInScope,
  focusFirstAvailable,
} from "../lib/interaction/focusHandoff";
import { topModalPanel } from "../lib/interaction/overlay";
import { Keyed } from "../lib/keyed";
import { createPresenceValue } from "../lib/motion/presence";
import { createGlobalNoticeClearance } from "../lib/shell/appNotices";
import { useShell } from "../lib/shell/shellContext";
import { LazyBoundary } from "./shared/LazyBoundary";
import { SplashScreen } from "./shell/SplashScreen";
import { TooltipHost } from "./shell/TooltipHost";
import { NoticeDismiss } from "./ui/Callout";
import { FloatingNotice, NoticeAction } from "./ui/Notice";
import styles from "../App.module.css";

const AppDialogs = lazy(() => import("./AppDialogs"));

export function AppOverlays() {
  const app = useShell();
  const { daemon } = app.core;
  const { locationGit, peek } = app.workspace;
  const { layout, overlays, notices, settings, threadDialogs, boot } = app;
  const copiedNoticePresence = createPresenceValue(overlays.copiedNotice);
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

  const dialogsActive = createMemo<boolean>(
    (mounted = false) =>
      mounted ||
      !overlays.splashMounted() ||
      boot.phase() === "ready" ||
      overlays.quickSwitcherOpen() ||
      overlays.whatsNewOpen() ||
      overlays.worktreeSetupOpen() ||
      overlays.mediaViewerGallery() !== null ||
      overlays.turnDiff() !== null ||
      overlays.filePreview() !== null ||
      overlays.visualDialog() !== null ||
      overlays.heartbeat() !== null ||
      settings.open() ||
      locationGit.changesView() !== null ||
      threadDialogs.terminals.isOpen() ||
      peek.open(),
  );

  return (
    <>
      <TooltipHost />
      <Show when={dialogsActive()}>
        <LazyBoundary
          inline
          title={t("startup.somethingWentWrong")}
          label={t("startup.splash.ariaLabel")}
        >
          <AppDialogs />
        </LazyBoundary>
      </Show>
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
