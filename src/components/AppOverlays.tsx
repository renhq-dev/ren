import { createMemo, createSignal, lazy, onSettled, Show, untrack, useContext } from "solid-js";
import { Portal } from "@solidjs/web";
import { dismissActionFailure } from "../lib/actionFailure";
import { t } from "../lib/i18n/runtime";
import { hasPendingContextMenu } from "../lib/interaction/contextMenu";
import {
  dismissFloatingNotice,
  dismissSwipedFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusablesInScope,
  focusFirstAvailable,
} from "../lib/interaction/focusHandoff";
import { isImeComposing } from "../lib/interaction/inputGuards";
import { findLinkPreviewTarget } from "../lib/interaction/linkPreview";
import { nameRequest } from "../lib/interaction/namePrompt";
import { hasAbsorbingPopover, popoverOpener, topModalPanel } from "../lib/interaction/overlay";
import { bindObserver } from "../lib/interaction/reactive";
import { Keyed } from "../lib/keyed";
import { ownedRef } from "../lib/ownedRef";
import { createPresenceValue } from "../lib/motion/presence";
import { isCoarsePointer } from "../lib/platform/media";
import { PluginFeaturesContext } from "../lib/pluginFeatures";
import { createGlobalNoticeClearance } from "../lib/shell/appNotices";
import { useShell } from "../lib/shell/shellContext";
import { pendingArchiveConfirm } from "../lib/threads/archiveConfirm";
import { LazyBoundary } from "./shared/LazyBoundary";
import type { LinkPreviewInitialTrigger } from "./shell/LinkPreview";
import { SplashScreen } from "./shell/SplashScreen";
import { TooltipHost } from "./shell/TooltipHost";
import { NoticeDismiss } from "./ui/Callout";
import { FloatingNotice, NoticeAction } from "./ui/Notice";
import { SearchField } from "./ui/SearchField";
import styles from "../App.module.css";

const AppDialogs = lazy(() => import("./AppDialogs"));
const ContextMenuHost = lazy(() =>
  import("./shell/ContextMenu").then((m) => ({ default: m.ContextMenuHost })),
);
const LinkPreview = lazy(() =>
  import("./shell/LinkPreview").then((m) => ({ default: m.LinkPreview })),
);

function QuickSwitcherLoading(props: {
  isMobile: boolean;
  byKeyboard: boolean;
  query: string;
  onQuery: (next: string) => void;
  onMounted: (opener: HTMLElement | null) => void;
  onClose: () => void;
  shouldRestoreFocus: () => boolean;
}) {
  let hostEl: HTMLDivElement | undefined;
  let panelEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let clearEl: HTMLButtonElement | undefined;
  let opener: HTMLElement | null = null;

  onSettled(() => {
    const active = document.activeElement;
    const raw = active instanceof HTMLElement && active !== document.body ? active : null;
    opener = (raw ? popoverOpener(raw) : undefined) ?? raw;
    props.onMounted(opener);
    if (props.isMobile && isCoarsePointer() && !props.byKeyboard) {
      panelEl?.focus({ preventScroll: true });
    } else {
      inputEl?.focus({ preventScroll: true });
    }
    return () => {
      if (!props.shouldRestoreFocus()) return;
      const current = document.activeElement;
      if (current && current !== document.body && !hostEl?.contains(current)) return;
      if (opener?.isConnected && !opener.closest("[inert]")) {
        opener.focus({ preventScroll: true });
      }
    };
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const stops = [inputEl, clearEl].filter((el): el is HTMLInputElement | HTMLButtonElement =>
        Boolean(el?.isConnected),
      );
      if (!stops.length) return;
      const index = stops.findIndex((el) => el === document.activeElement);
      const next =
        index === -1 ? (e.shiftKey ? -1 : 0) : (index + (e.shiftKey ? -1 : 1)) % stops.length;
      stops.at(next)?.focus({ preventScroll: true });
      return;
    }
    if (
      e.key === "ArrowDown" ||
      e.key === "ArrowUp" ||
      e.key === "PageDown" ||
      e.key === "PageUp"
    ) {
      e.preventDefault();
    }
  };

  return (
    <Portal>
      <div
        ref={(el) => {
          hostEl = el;
        }}
        class={`${styles.quickSwitcherLoadingHost} ${props.isMobile ? styles.quickSwitcherLoadingSheet : ""}`}
        data-quick-switcher-loading=""
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose();
        }}
      >
        <div
          ref={(el) => {
            panelEl = el;
          }}
          class={styles.quickSwitcherLoadingPanel}
          role="dialog"
          aria-modal="true"
          aria-label={t("switcher.dialog.ariaLabel")}
          tabindex={-1}
          onKeyDown={onKeyDown}
        >
          <SearchField
            variant="strip"
            inputRef={(el) => {
              inputEl = el;
            }}
            clearRef={(el) => {
              clearEl = el;
            }}
            query={props.query}
            onQuery={props.onQuery}
            clear={props.isMobile ? "text" : "icon"}
            busy
            busyLabel={t("switcher.search.searching")}
            role="combobox"
            placeholder={t("switcher.search.placeholder.active")}
            aria-label={t("switcher.search.ariaLabel.active")}
            aria-expanded="false"
            aria-controls={undefined}
            aria-autocomplete="list"
            enterkeyhint="go"
          />
        </div>
      </div>
    </Portal>
  );
}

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

  const swarms = useContext(PluginFeaturesContext).swarms;
  const dialogsActive = createMemo<boolean>(
    (mounted = false) =>
      mounted ||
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
      peek.open() ||
      Boolean(swarms?.target() || swarms?.gitTarget()) ||
      nameRequest() !== null ||
      pendingArchiveConfirm() !== null,
  );
  const contextMenuActive = createMemo<boolean>(
    (mounted = false) => mounted || hasPendingContextMenu(),
  );
  const [linkPreviewTrigger, setLinkPreviewTrigger] =
    createSignal<LinkPreviewInitialTrigger | null>(null);
  const [linkPreviewActive, setLinkPreviewActive] = createSignal(false);
  const [pendingSwitcherQuery, setPendingSwitcherQuery] = createSignal("");
  const [switcherLoadingShown, setSwitcherLoadingShown] = createSignal(false);
  let pendingSwitcherOpener: HTMLElement | null = null;

  bindObserver(
    () => !overlays.quickSwitcherOpen(),
    () => {
      setPendingSwitcherQuery("");
      setSwitcherLoadingShown(false);
      pendingSwitcherOpener = null;
    },
  );

  onSettled(() => {
    const activate = (link: HTMLElement, pointerY: number | null) => {
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("focusin", onFocusIn, true);
      setLinkPreviewTrigger({ link, pointerY });
      setLinkPreviewActive(true);
    };
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const link = findLinkPreviewTarget(e.target);
      if (link) activate(link, e.clientY);
    };
    const onFocusIn = (e: FocusEvent) => {
      const link = findLinkPreviewTarget(e.target);
      if (link?.matches(":focus-visible")) activate(link, null);
    };
    document.addEventListener("pointerover", onPointerOver, { capture: true, passive: true });
    document.addEventListener("focusin", onFocusIn, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  });

  return (
    <>
      <TooltipHost />
      <Show when={contextMenuActive()}>
        <LazyBoundary inline title={t("startup.somethingWentWrong")}>
          <ContextMenuHost />
        </LazyBoundary>
      </Show>
      <Show when={linkPreviewActive()}>
        <LazyBoundary inline title={t("startup.somethingWentWrong")}>
          <LinkPreview initialTrigger={linkPreviewTrigger} />
        </LazyBoundary>
      </Show>
      <Show when={dialogsActive()}>
        <LazyBoundary
          inline
          title={t("startup.somethingWentWrong")}
          label={t("startup.splash.ariaLabel")}
          fallback={
            <Show when={overlays.quickSwitcherOpen()}>
              <QuickSwitcherLoading
                isMobile={layout.isMobile()}
                byKeyboard={overlays.quickSwitcherByKeyboard()}
                query={pendingSwitcherQuery()}
                onQuery={setPendingSwitcherQuery}
                onMounted={(opener) => {
                  pendingSwitcherOpener = opener;
                  setSwitcherLoadingShown(true);
                }}
                onClose={() => overlays.setQuickSwitcherOpen(false)}
                shouldRestoreFocus={() => !untrack(overlays.quickSwitcherOpen)}
              />
            </Show>
          }
        >
          <AppDialogs
            quickSwitcherInitialQuery={pendingSwitcherQuery()}
            quickSwitcherReturnFocus={() => pendingSwitcherOpener}
            quickSwitcherHandoffFocus={switcherLoadingShown()}
          />
        </LazyBoundary>
      </Show>
      <Portal>
        <Show when={hasGlobalStatusNotice() || copiedNoticePresence.value()}>
          <div
            ref={ownedRef((el) => {
              globalNoticesEl = el;
              layout.refs.globalNotices(el);
              return () => {
                if (globalNoticesEl === el) globalNoticesEl = undefined;
                layout.refs.globalNotices(undefined, el);
              };
            })}
            class={styles.globalNoticeOverlay}
            data-global-notices=""
            data-popover-absorbed={hasAbsorbingPopover() ? "" : undefined}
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
