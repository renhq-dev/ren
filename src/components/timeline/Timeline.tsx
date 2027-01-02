import type { TimelineHandle } from "../../lib/shell/stageControls";
import { createMemo, createSignal, lazy, onSettled, Show } from "solid-js";
import ArrowDown from "@lucide/solid/icons/arrow-down";
import ArrowUpToLine from "@lucide/solid/icons/arrow-up-to-line";
import WifiOff from "@lucide/solid/icons/wifi-off";
import { t } from "../../lib/i18n/runtime";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import { isImeComposing, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import {
  attachOverlay,
  canTakeFocus,
  popoverOpener,
  topPopover,
  type OverlayCloseReason,
} from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { prefersReducedMotion } from "../../lib/platform/media";
import type {
  ManagedSearchOverlay,
  SearchHandoffState,
  TimelineSearchView,
} from "../../lib/timeline/searchBarController";
import { Button } from "../ui/Button";
import { NoticeDismiss } from "../ui/Callout";
import { ErrorBanner, FloatingNotice, NoticeAction } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import { SearchField } from "../ui/SearchField";
import { LazyBoundary } from "../shared/LazyBoundary";
import { TimelineBlocks } from "./TimelineBlocks";
import { createTimelineBindings, type TimelineProps } from "./timelineBindings";
import { ownedRef } from "../../lib/ownedRef";
import { glassSheen } from "../../lib/motion/glassSheen";
import searchStyles from "./TimelineSearchBar.module.css";
import styles from "./Timeline.module.css";

const RewindDialog = lazy(() =>
  import("./RewindDialog").then((m) => ({ default: m.RewindDialog })),
);
const TimelineSearchBar = lazy(() =>
  import("./TimelineSearchBar").then((m) => ({ default: m.TimelineSearchBar })),
);

function TimelineSearchBarLoading(props: {
  motion?: "none" | undefined;
  search: TimelineSearchView;
  barRef: (el: HTMLElement) => void;
  focusRef: (focus: () => void) => void;
  onBarEl: (el: HTMLElement) => void;
  onClearBarEl: (el: HTMLElement) => void;
  onMountFocus: () => boolean;
  onUnmountSelection: (start: number | null, end: number | null) => void;
}) {
  let barEl: HTMLElement | undefined;
  let inputEl: HTMLInputElement | undefined;

  const focusInput = () => {
    inputEl?.focus({ preventScroll: true });
    inputEl?.select();
  };

  onSettled(() => {
    props.focusRef(focusInput);
    if (props.onMountFocus()) {
      inputEl?.focus({ preventScroll: true });
    }
    return () => {
      props.onUnmountSelection(inputEl?.selectionStart ?? null, inputEl?.selectionEnd ?? null);
    };
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || isImeComposing(e)) return;
    e.preventDefault();
    if (!e.repeat) props.search.step(e.shiftKey ? -1 : 1);
  };

  return (
    <search
      ref={ownedRef<HTMLElement>((el) => {
        barEl = el;
        props.onBarEl(el);
        props.barRef(el);
        return () => {
          if (barEl === el) {
            barEl = undefined;
            inputEl = undefined;
            props.onClearBarEl(el);
          }
        };
      })}
      class={searchStyles.wrap}
      aria-label={t("timeline.search.regionLabel")}
    >
      <div class={searchStyles.bar} data-state="open" data-motion={props.motion}>
        <span class={searchStyles.barGlass} aria-hidden="true" />
        <div class={searchStyles.barContent}>
          <SearchField
            variant="bare"
            inputRef={(el) => {
              inputEl = el;
            }}
            query={props.search.query()}
            onQuery={(value) => props.search.setQuery(value)}
            clear="none"
            busy
            busyLabel={t("timeline.search.searching")}
            placeholder={t("timeline.search.placeholder")}
            aria-label={t("timeline.search.inputLabel")}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
    </search>
  );
}

function createManagedSearchOverlay(options: {
  open: () => boolean;
  search: TimelineSearchView;
  onClose: () => void;
  onLoaded?: () => void;
  scrollEl: () => HTMLElement | undefined;
}) {
  let activeBarEl: HTMLElement | undefined;
  let openerEl: HTMLElement | null = null;
  let ownedFocus = false;
  let usedLoadingFallback = false;
  let pendingOpenFocus = false;
  let pendingSelection: SearchHandoffState | null = null;
  let restoreFocus: ((opener: HTMLElement | null, bar: HTMLElement | undefined) => void) | null =
    null;

  const focusInside = () => Boolean(activeBarEl?.contains(document.activeElement));

  const close = (reason: OverlayCloseReason) => {
    const restores = focusInside() || document.activeElement === document.body;
    const opener = openerEl;
    const bar = activeBarEl;
    const restore = restoreFocus;
    ownedFocus = false;
    pendingSelection = null;
    pendingOpenFocus = false;
    options.onClose();
    if (reason !== "escape" || !restores) return;
    if (restore) {
      restore(opener, bar);
      return;
    }
    const scroll = options.scrollEl();
    if (opener && canTakeFocus(opener)) {
      opener.focus({ preventScroll: true });
    } else if (scroll && canTakeFocus(scroll)) {
      scroll.focus({ preventScroll: true });
    }
  };

  const isTopOverlay = () => topPopover()?.onClose === close;

  bindObserver(options.open, () => {
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && active !== document.body ? active : null;
    if (!focusInside()) {
      openerEl = (focused && popoverOpener(focused)) ?? focused;
    }
    ownedFocus = false;
    usedLoadingFallback = false;
    pendingOpenFocus = true;
    pendingSelection = null;
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      ownedFocus = Boolean(activeBarEl?.contains(target));
    };
    document.addEventListener("focusin", onFocusIn, true);
    const removeOverlay = attachOverlay({
      modal: false,
      persistent: true,
      contains: () => true,
      opener: () => (focusInside() ? (openerEl ?? undefined) : undefined),
      onClose: close,
    });
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      removeOverlay();
      ownedFocus = false;
      usedLoadingFallback = false;
      pendingOpenFocus = false;
      pendingSelection = null;
      options.search.reset();
    };
  });

  const setBarEl = (el: HTMLElement) => {
    activeBarEl = el;
  };
  const clearBarEl = (el: HTMLElement) => {
    if (activeBarEl === el) activeBarEl = undefined;
  };

  const overlay: ManagedSearchOverlay = {
    setBarEl,
    clearBarEl,
    setRestoreFocus: (restore) => {
      restoreFocus = restore;
      if (restore) options.onLoaded?.();
    },
    close,
    consumeFocusTransfer: () => {
      if (!usedLoadingFallback) return null;
      const selection = pendingSelection;
      const shouldTransfer = ownedFocus && isTopOverlay();
      usedLoadingFallback = false;
      pendingSelection = null;
      pendingOpenFocus = false;
      return shouldTransfer ? (selection ?? { selectionStart: null, selectionEnd: null }) : null;
    },
    consumePendingOpenFocus: () => {
      const shouldFocus = pendingOpenFocus && isTopOverlay();
      pendingOpenFocus = false;
      return shouldFocus;
    },
  };

  return {
    overlay,
    setBarEl,
    clearBarEl,
    onLoadingMountFocus: () => {
      usedLoadingFallback = true;
      const shouldFocus = pendingOpenFocus && isTopOverlay();
      pendingOpenFocus = false;
      if (shouldFocus) ownedFocus = true;
      return shouldFocus;
    },
    onLoadingUnmountSelection: (selectionStart: number | null, selectionEnd: number | null) => {
      if (ownedFocus) pendingSelection = { selectionStart, selectionEnd };
    },
  };
}

export type { TimelineHandle };

export function Timeline(props: TimelineProps) {
  const bindings = createTimelineBindings(props);
  const { controller: timeline, refs, embedded, viewport } = bindings;
  const {
    session,
    activity,
    searchView,
    topOverlays,
    errorPresence,
    divergedPresence,
    jumpBtnPresence,
  } = timeline;
  const { renderedThreadId, ready, switching, leaving } = session;
  const { working, showWorking } = activity;
  const rewindDialogMounted = createMemo<boolean>(
    (mounted = false) => mounted || bindings.rewindTarget() !== null,
  );
  const [searchBarLoaded, setSearchBarLoaded] = createSignal(false);
  const searchBarMounted = createMemo(() => props.searchOpen || searchBarLoaded());
  const managedSearch = createManagedSearchOverlay({
    open: () => props.searchOpen,
    search: searchView.search,
    onClose: () => props.onCloseSearch(),
    onLoaded: () => setSearchBarLoaded(true),
    scrollEl: () => refs.scroll,
  });
  const stateClass = embedded ? styles.embeddedState : undefined;
  const columnClass = () => {
    if (!timeline.columnVisible()) return props.offstage ? styles.columnReady : styles.columnHidden;
    if (leaving()) return styles.columnLeaving;
    return switching() ? styles.columnSwitching : styles.columnReady;
  };

  return (
    <div
      ref={(el) => {
        refs.wrap = el;
      }}
      class={styles.wrap}
      style={{
        "--timeline-focus-top-resolved": timeline.focusTop(),
        "--timeline-focus-bottom": timeline.focusBottom(),
        "--timeline-notice-limit": `${props.bottomInset + 48}px`,
      }}
      data-embedded={embedded ? "" : undefined}
      data-offstage={props.offstage ? "" : undefined}
      data-context-scope=""
      data-host-id={timeline.hostId() ?? ""}
    >
      <div class={styles.srOnly} aria-live="polite" aria-atomic="true">
        {timeline.liveStatusAnnouncement()}
      </div>
      <Show when={timeline.paneText("offline")}>
        {(offline) => (
          <MessagePane
            canvas={!embedded}
            class={stateClass}
            topInset={timeline.canvasTopInset()}
            bottomInset={props.bottomInset}
            icon={<WifiOff size={18} strokeWidth={1.85} aria-hidden="true" />}
            title={offline()}
            detail={t("timeline.state.offlineDetail")}
          >
            <Show when={props.onOpenHosts}>
              {(open) => (
                <PaneAction onClick={(event) => open()(event.currentTarget)}>
                  {t("chrome.notice.openHosts")}
                </PaneAction>
              )}
            </Show>
          </MessagePane>
        )}
      </Show>

      <Show when={timeline.paneState()?.kind === "loading"}>
        <LoadingPane
          canvas={!embedded}
          class={stateClass}
          topInset={timeline.canvasTopInset()}
          bottomInset={props.bottomInset}
          shown={timeline.loadingSlow()}
          slow={timeline.loadingStalled()}
          label={t("threads.link.loading")}
        />
      </Show>

      <Show when={timeline.paneText("error")}>
        {(msg) => (
          <MessagePane
            canvas={!embedded}
            class={stateClass}
            topInset={timeline.canvasTopInset()}
            bottomInset={props.bottomInset}
            error
            title={t("timeline.state.loadErrorTitle")}
            detail={msg()}
          >
            <PaneAction onClick={timeline.retry}>{t("timeline.state.retry")}</PaneAction>
          </MessagePane>
        )}
      </Show>

      <Show when={timeline.paneState()?.kind === "empty"}>
        <MessagePane
          canvas={!embedded}
          class={stateClass}
          topInset={timeline.canvasTopInset()}
          bottomInset={props.bottomInset}
          title={t("timeline.state.emptyTitle")}
        />
      </Show>

      <div class={styles.overlayLayer}>
        <Show when={errorPresence.value()}>
          {(msg) => (
            <div
              ref={topOverlays.createObserver(errorPresence.visible)}
              class={styles.noticeWrap}
              data-search-open={props.searchOpen ? "" : undefined}
            >
              <FloatingNotice
                danger
                state={errorPresence.visible() ? "open" : "closed"}
                animated={errorPresence.animated()}
                inert={errorPresence.exiting()}
                action={
                  <NoticeAction danger onClick={timeline.retry}>
                    {t("timeline.state.retry")}
                  </NoticeAction>
                }
              >
                {msg()}
              </FloatingNotice>
            </div>
          )}
        </Show>

        <Show when={divergedPresence.value()}>
          <div
            ref={topOverlays.createObserver(divergedPresence.visible)}
            class={styles.noticeWrap}
            data-search-open={props.searchOpen ? "" : undefined}
          >
            <FloatingNotice
              state={divergedPresence.visible() ? "open" : "closed"}
              animated={divergedPresence.animated()}
              inert={divergedPresence.exiting()}
              onDismiss={timeline.dismissDiverged}
              action={
                <NoticeDismiss
                  aria-label={t("timeline.state.dismissNotice")}
                  onClick={(e) =>
                    dismissFloatingNotice(e, timeline.dismissDiverged, (scope) => {
                      focusFirstAvailable(
                        [findNextNoticeAction(scope), findComposerInput(scope), refs.scroll],
                        { reveal: true },
                      );
                    })
                  }
                />
              }
            >
              {t("timeline.state.historyDiverged")}
            </FloatingNotice>
          </div>
        </Show>

        <Show when={searchBarMounted()}>
          <LazyBoundary
            inline
            title={t("startup.somethingWentWrong")}
            errorWhen={props.searchOpen}
            onError={() => setSearchBarLoaded(false)}
            fallback={
              <Show when={props.searchOpen}>
                <TimelineSearchBarLoading
                  motion={props.searchMotion}
                  search={searchView.search}
                  barRef={(el) => {
                    searchView.barRef(el);
                    bindings.observeSearch(el);
                  }}
                  focusRef={(focus) => (refs.focusSearch = focus)}
                  onBarEl={managedSearch.setBarEl}
                  onClearBarEl={managedSearch.clearBarEl}
                  onMountFocus={managedSearch.onLoadingMountFocus}
                  onUnmountSelection={managedSearch.onLoadingUnmountSelection}
                />
              </Show>
            }
          >
            <TimelineSearchBar
              open={props.searchOpen}
              motion={props.searchMotion}
              search={searchView.search}
              onClose={props.onCloseSearch}
              barRef={(el) => {
                searchView.barRef(el);
                bindings.observeSearch(el);
              }}
              focusRef={(focus) => (refs.focusSearch = focus)}
              managedOverlay={managedSearch.overlay}
              scrollEl={() => refs.scroll}
              bottomInset={() => props.bottomInset}
            />
          </LazyBoundary>
        </Show>
      </div>

      <div
        class={`${styles.scroll} ${!viewport.stickToBottom() ? styles.scrollAnchored : ""}`}
        style={{
          "--timeline-notice-limit": `${props.bottomInset + 48}px`,
          "scroll-padding-top": timeline.scrollPaddingTop(),
          "scroll-padding-bottom": timeline.scrollPaddingBottom(),
        }}
        tabindex={0}
        role="region"
        aria-label={timeline.scrollLabel()}
        data-timeline-scroll=""
        ref={(el) => {
          refs.scroll = el;
        }}
      >
        <div
          ref={(el) => {
            refs.column = el;
          }}
          class={`${styles.column} ${columnClass()}`}
          data-handoff={timeline.handoff() ? "" : undefined}
          aria-hidden={switching() ? "true" : undefined}
        >
          <Show when={session.hasOlder() && ready()}>
            <div class={styles.loadOlderRow}>
              <Show
                when={!session.loadingOlder() && session.olderError()}
                fallback={
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={session.loadingOlder()}
                    pending={timeline.olderSlow()}
                    onClick={() => void session.loadOlder()}
                  >
                    {t("timeline.state.loadEarlier")}
                  </Button>
                }
              >
                <ErrorBanner
                  class={styles.loadOlderError}
                  title={t("timeline.state.loadEarlierError")}
                  message={session.olderError()}
                  action={t("timeline.state.retry")}
                  onAction={() => void session.loadOlder()}
                />
              </Show>
            </div>
          </Show>

          <TimelineBlocks
            blocks={timeline.blocks()}
            renderedId={renderedThreadId()}
            draftThreadId={embedded ? null : renderedThreadId()}
            cwd={timeline.renderedCwd()}
            working={working()}
            showWorking={showWorking()}
            streamingKey={activity.streamingKey()}
            footerHeldKey={timeline.turnFooter().held}
            footerReservedKey={timeline.turnFooter().reserved}
            statusLabel={activity.rowLabel()}
            promptStatus={activity.promptStatus()}
            turnStartMs={activity.turnStartMs()}
            statusArrival={timeline.statusArrival}
            todos={activity.todos()}
            waitingActivity={activity.tailWaiting()}
            waitingActions={props.waitingActions}
            hydrating={session.hydratingSnapshot()}
            isSearchActive={searchView.isActiveRow}
            holdToggle={viewport.holdToggle}
            arrivalFor={bindings.arrivalFor}
            client={props.client}
            clientThreadId={props.threadId}
            threads={props.threads}
            skills={bindings.renderedSkills()}
            connState={timeline.shownConnState()}
            connected={timeline.connState() === "connected"}
            rewindModes={bindings.rewindModes()}
            rewindBlocked={bindings.rewindBlockedAt(timeline.shownConnState())}
            onRewind={embedded ? undefined : bindings.openRewind}
            onReview={timeline.isActiveView() ? props.onReview : undefined}
            onFork={embedded ? undefined : bindings.forkFrom}
            onOpenHarnesses={embedded ? undefined : props.onOpenHarnesses}
            onSignInHarness={embedded ? undefined : props.onSignInHarness}
            canSignInHarness={embedded ? undefined : props.canSignInHarness}
          />

          <Show when={!embedded && props.tail && ready() && renderedThreadId()} keyed>
            {(id) => props.tail?.(id, timeline.timelineItems)}
          </Show>

          <ErrorBanner
            class={styles.createError}
            message={props.creatingError}
            action={t("timeline.state.retry")}
            onAction={() => props.onRetryCreate?.()}
            onDismiss={() => props.onDismissCreate?.()}
          />

          <div
            class={styles.workingSlot}
            data-slot={timeline.workingSlotState()}
            aria-hidden="true"
          />
        </div>
        <div
          ref={(el) => {
            refs.clearance = el;
          }}
          class={styles.clearance}
          style={{
            "--timeline-clearance": timeline.baseClearance(),
            "margin-bottom": bindings.reserveReply()
              ? `calc(${timeline.buttonClearance()} - var(--timeline-clearance))`
              : undefined,
          }}
          aria-hidden="true"
        />
      </div>

      <Show when={switching()}>
        <div class={styles.switchShield} data-timeline-switch-shield="" aria-hidden="true" />
      </Show>

      <Show when={timeline.jumpMounted()}>
        <Button
          icon
          variant="secondary"
          ref={ownedRef((el) => {
            const stopSheen = glassSheen(el);
            const stopFlight = bindings.bindJump(el);
            return () => {
              stopFlight();
              stopSheen();
            };
          })}
          class={styles.jumpBtn}
          data-timeline-jump=""
          data-state={timeline.jumpEntered() ? "open" : "closed"}
          tabindex={jumpBtnPresence.exiting() ? -1 : 0}
          style={{
            bottom: timeline.jumpBtnBottom(),
          }}
          onClick={(e) => {
            if (jumpBtnPresence.exiting()) return;
            const byKeyboard = isKeyboardActivation(e);
            if (timeline.jumpToReply())
              viewport.revealTop(viewport.replyTop, !prefersReducedMotion());
            else viewport.glide(!prefersReducedMotion());
            if (byKeyboard) refs.scroll?.focus({ preventScroll: true });
          }}
          aria-label={timeline.jumpLabel()}
          data-tooltip={timeline.jumpLabel()}
        >
          <Show when={timeline.jumpToReply()} fallback={<ArrowDown size={16} strokeWidth={1.85} />}>
            <ArrowUpToLine size={16} strokeWidth={1.85} />
          </Show>
        </Button>
      </Show>

      <Show when={!embedded && rewindDialogMounted()}>
        <LazyBoundary inline title={t("startup.somethingWentWrong")}>
          <RewindDialog
            target={bindings.rewindTarget()}
            sheet={props.isMobile}
            blocked={bindings.rewindBlockedAt(timeline.connState())}
            onRewind={bindings.rewind}
            onClose={() => bindings.setRewindTarget(null)}
          />
        </LazyBoundary>
      </Show>
    </div>
  );
}
