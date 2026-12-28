import {
  createMemo,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
  type Accessor,
} from "solid-js";
import { dismissActionFailure } from "../lib/actionFailure";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import { hostHomeDir } from "../lib/daemon/client";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { threadDisplayName } from "../lib/daemon/threads";
import {
  canResolveHarnessSignIn,
  resolveHarnessIdentity,
  resolveHarnessSignInRequest,
} from "../lib/harnesses/harnessAccounts";
import { HarnessScopeContext, type HarnessScope } from "../lib/harnesses/harnessScopeContext";
import { preloadSoon } from "../lib/idle";
import { t } from "../lib/i18n/runtime";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../lib/interaction/focusHandoff";
import { createKeyedSignal } from "../lib/interaction/reactive";
import { Keyed } from "../lib/keyed";
import { createPresence, PRESENCE_EXIT_MS } from "../lib/motion/presence";
import { chromeDragRegion } from "../lib/platform/platform";
import { bindWheelPassthrough } from "../lib/platform/wheelPassthrough";
import type { LatestReply } from "../lib/settings/promptPredictions";
import { createInlineNotice } from "../lib/shell/appNotices";
import { resolveWaitingActivity } from "../lib/threads/activeWork";
import { suppressStageMouseFocus } from "../lib/threads/mainFocus";
import { parentReturnTarget } from "../lib/threads/returnTarget";
import { createTopOverlayStack } from "../lib/timeline/timelineEffects";
import type { WorkingStatus } from "../lib/timeline/turnStatus";
import { useAppContext } from "./AppContext";
import { AppNewThreadStage } from "./AppNewThreadStage";
import { Composer, type ComposerHandle } from "./composer/Composer";
import { preloadLocationPicker } from "./composer/NewThreadLocationBar";
import type { WaitingActions } from "./timeline/StatusRow";
import { Timeline, type TimelineHandle } from "./timeline/Timeline";
import { TopBar } from "./topBar/TopBar";
import { NoticeDismiss } from "./ui/Callout";
import { FloatingNotice, NoticeAction } from "./ui/States";
import styles from "../App.module.css";

export interface AppMainStageHandle {
  findInThread: (byKeyboard?: boolean) => void;
  armLaunch: () => void;
  toggleDictation: () => void;
  stopThread: (threadId: string) => Promise<void>;
  sendText: (threadId: string, text: string) => Promise<void>;
  canAppendDraft: (threadId: string, text?: string) => boolean;
  appendDraft: (threadId: string, text: string) => boolean;
  hasTimelineNotice: Accessor<boolean>;
}

interface AppMainStageProps {
  handleRef: (handle: AppMainStageHandle | null) => void;
}

export function AppMainStage(props: AppMainStageProps) {
  const app = useAppContext();
  preloadSoon(preloadLocationPicker);
  const [searchOpen, setSearchOpen] = createKeyedSignal(
    () => app.readyThreadId(),
    () => false,
  );
  const [searchMotion, setSearchMotion] = createSignal<"none" | undefined>(undefined);
  const searchPresence = createPresence(searchOpen, () =>
    searchMotion() === "none" ? 0 : PRESENCE_EXIT_MS,
  );
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const [composerHeight, setComposerHeight] = createSignal(108);
  const [canvasAnchor, setCanvasAnchor] = createSignal<ComposerStageAnchor | null>(null, {
    equals: (a, b) => a === b || (a !== null && b !== null && a.top === b.top && a.lift === b.lift),
  });
  let exitCanvas: (() => void) | null = null;
  let composer: ComposerHandle | null = null;
  const [timeline, setTimeline] = createSignal<TimelineHandle | null>(null);
  const topOverlays = createTopOverlayStack();
  const forwardTimelineWheel = () => timeline()?.forwardWheel ?? null;
  const latestReply = createMemo<LatestReply | null>(() => timeline()?.latestReply() ?? null);
  const hasTimelineNotice = createMemo(() => timeline()?.floatingNoticeOpen() ?? false);
  const [stageEl, setStageEl] = createSignal<HTMLDivElement>();

  const activityThreadId = () => app.readyThreadId() ?? null;
  const presentedPending = createMemo(() => app.newThread.pendingFor(app.presentedId()));
  const presentedReadyThread = createMemo(() =>
    presentedPending() ? null : app.presentedThread(),
  );
  const presentedPendingThread = createMemo(() => {
    const pending = presentedPending();
    return pending && pending.phase !== "failed" ? app.presentedThread() : null;
  });
  const threadHost = createMemo(() => {
    const pool = app.daemon.hostPool;
    const id = hostIdFromKey(app.presentedId());
    return pool.multiHostActive() && (id || hostIdFromKey(app.presentedNode()?.parentId))
      ? pool.hostInfoFor(id)
      : null;
  });
  const composerHostOffline = createMemo(() => app.composerScope().offlineNotice());

  const presentedParentTitle = createMemo(
    () =>
      parentReturnTarget(app.navigation.sidebarNodeMap(), app.presentedId(), (node) =>
        threadDisplayName(node.thread),
      )?.title ?? null,
  );

  let timelineSignInBusy = false;
  const canSignInFromTimeline = (harnessId: string) => {
    if (hostIdFromKey(app.daemon.selectedId()) || !app.daemon.getClientForHost(null)) {
      return false;
    }
    return canResolveHarnessSignIn(harnessId, app.presentedScope.alternateAccounts());
  };
  const openTimelineHarnesses = (harnessId: string | null, opener: HTMLElement) =>
    app.settings.openSettings(
      harnessId ? { tab: "harnesses", page: { harnessId } } : "harnesses",
      opener,
      hostIdFromKey(app.daemon.selectedId()),
    );
  const startTimelineSignIn = async (harnessId: string, opener: HTMLElement) => {
    if (timelineSignInBusy || hostIdFromKey(app.daemon.selectedId())) return;
    const primaryClient = app.daemon.getClientForHost(null);
    if (!primaryClient) return;
    timelineSignInBusy = true;
    try {
      const { config } = await primaryClient.config.get();
      const request = resolveHarnessSignInRequest({
        harnessId,
        harnessConfigs: config.providers,
        homeDir: hostHomeDir(primaryClient),
      });
      if (request) {
        app.threadDialogs.startSignIn(request, null);
        return;
      }
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          app.presentedScope.catalog(),
          app.presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } catch {
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          app.presentedScope.catalog(),
          app.presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } finally {
      timelineSignInBusy = false;
    }
  };

  const composerNoHarnesses = createMemo(() => app.draftPresented() && app.harnessBlocked());
  const composerCentered = createMemo(
    () => app.draftPresented() && !app.layout.isMobile() && !app.harnessBlocked(),
  );
  const composerAnchor = createMemo(() => (composerCentered() ? canvasAnchor() : null));

  const findInThread = (byKeyboard = false) => {
    if (app.stage.holding()) return;
    app.layout.closeMobileLeftSidebar();
    if (searchOpen()) {
      timeline()?.focusSearch();
    } else {
      setSearchMotion(byKeyboard ? "none" : undefined);
      setSearchOpen(true);
    }
  };

  const composerCreating = createMemo(() => Boolean(presentedPending()));
  const upcomingThread = createMemo(() => {
    const { kind, threadId } = app.stage.target();
    if (!app.stage.holding() || kind !== "thread") return null;
    return {
      threadId,
      client: app.threadScope.client(),
      clientEpoch: app.threadScope.epoch(),
    };
  });
  const composerReply = app.stage.createHeld(latestReply);
  const timelineMounted = createMemo(
    () => !app.draftPresented() || app.stage.target().kind === "thread",
  );
  const creatingStatus = createMemo<WorkingStatus | null>(() => {
    const pending = app.newThread.selectedPending();
    if (!pending || pending.phase === "failed") return null;
    return pending.phase === "worktree" ? { kind: "creating_worktree" } : { kind: "starting" };
  });
  const noticeBelowBar = createMemo(() => {
    const bar = app.topBar();
    if (!bar) return false;
    return bar.title || ((bar.start || bar.end) && app.layout.widthBesideLeftSidebar() < 820);
  });

  const { connection } = app.notices;
  const inlineNotice = createInlineNotice({
    isMobile: () => app.layout.isMobile(),
    hasBarTitle: () => app.topBar()?.title ?? false,
    hasReturn: () => app.presentedReturnTarget() !== null,
    connection: connection.value,
    offline: app.notices.offline,
    offlineConnecting: () => app.composerScope().offlineConnecting(),
  });
  const connectionNotice = (inline: boolean) => (
    <Show when={connection.value()}>
      {(notice) => (
        <FloatingNotice
          inline={inline}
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
  );
  const openHosts = (opener: HTMLElement) => app.settings.openSettings("hosts", opener);
  const showOfflineNotice = createMemo(
    () => app.draftPresented() || !timeline()?.offlinePaneOpen(),
  );
  const offlineNotice = (inline: boolean) => (
    <FloatingNotice
      inline={inline}
      busy={app.composerScope().offlineBusy()}
      state={app.notices.offline.visible() ? "open" : "closed"}
      animated={app.notices.offline.animated()}
      inert={app.notices.offline.exiting()}
      action={
        <Show when={!app.composerScope().offlineConnecting()}>
          <NoticeAction onClick={(e) => openHosts(e.currentTarget)}>
            {t("chrome.notice.openHosts")}
          </NoticeAction>
        </Show>
      }
    >
      {composerHostOffline()}
    </FloatingNotice>
  );
  const composerOfflinePlaceholder = createMemo(() => {
    const notice = composerHostOffline();
    if (!notice || !app.notices.offline.mounted()) return notice;
    return app.composerScope().offlinePlaceholder();
  });

  const waitingActivity = createMemo(() =>
    resolveWaitingActivity(
      app.navigation.selectedNode(),
      app.threadActivity.runningHarnessSubagents(),
      app.threadActivity.bgItems(),
      app.threadActivity.waitingPeers(),
    ),
  );
  const waitingActions: WaitingActions = {
    activity: app.threadActivity,
    get threadId() {
      return activityThreadId();
    },
    peek: (threadId, byKeyboard, returnFocusEl) =>
      app.peek.peek(threadId, byKeyboard, returnFocusEl),
    openSubagent: (subagentId, returnFocusEl, byKeyboard) =>
      app.rightSidebarActions.onOpenSubagent(subagentId, returnFocusEl, byKeyboard),
  };

  const presentedHarnessScope: HarnessScope = {
    catalog: () => app.presentedScope.catalog(),
    alternateAccounts: () => app.presentedScope.alternateAccounts(),
  };

  untrack(() =>
    props.handleRef({
      findInThread,
      armLaunch: () => {
        exitCanvas?.();
        composer?.armLaunchGlide();
      },
      toggleDictation: () => composer?.toggleDictation(),
      stopThread: (id) => composer?.stopThread(id) ?? Promise.resolve(),
      sendText: (threadId, text) =>
        composer
          ? composer.sendText(threadId, text)
          : Promise.reject(new Error(t("chrome.errors.notConnected"))),
      canAppendDraft: (threadId, text) => composer?.canAppendDraft(threadId, text) ?? false,
      appendDraft: (threadId, text) => composer?.appendDraft(threadId, text) ?? false,
      hasTimelineNotice,
    }),
  );
  onCleanup(() => props.handleRef(null));

  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label={
        app.draftPresented()
          ? t("chrome.main.newThreadAriaLabel")
          : t("chrome.main.threadAriaLabel")
      }
      ref={app.layout.refs.main}
      class={styles.mainWrap}
      data-glide={app.layout.mainGliding() ? "" : undefined}
      data-top-bar={app.topBar() ? "" : undefined}
      data-top-bar-title={app.topBar()?.title ? "" : undefined}
      data-notice-below-bar={noticeBelowBar() ? "" : undefined}
      data-search-open={searchPresence.mounted() ? "" : undefined}
      onMouseDown={suppressStageMouseFocus}
      onClick={(e) => app.onMainClick(e)}
    >
      <Show when={chromeDrag}>
        <div
          ref={(el) => bindWheelPassthrough(el, forwardTimelineWheel)}
          class={styles.dragBand}
          data-tauri-drag-region={chromeDrag}
          aria-hidden="true"
        />
      </Show>

      <div
        ref={setStageEl}
        class={styles.main}
        data-glide={app.layout.mainGliding() ? "" : undefined}
      >
        <div
          ref={app.layout.refs.mainLeftEdge}
          class={styles.mainLeftEdge}
          data-border-left={app.layout.leftSidebarResizer() ? "" : undefined}
        >
          <div
            ref={app.layout.refs.mainRightEdge}
            class={styles.mainRightEdge}
            data-border-right={app.layout.rightSidebarResizer() ? "" : undefined}
          >
            <div ref={app.layout.refs.mainInner} class={styles.mainInner}>
              <TopBar
                bar={app.topBar()}
                layout={app.layout}
                navigation={app.navigation}
                rightSidebar={app.rightSidebar}
                held={app.stage.holding()}
                afterSwitch={app.stage.afterSwitch}
                actions={app.rightSidebarActions}
                newThreadOpen={app.draftPresented()}
                hasDraft={app.newThread.hasContent()}
                hasRightSidebarContent={app.hasRightSidebarContent()}
                harnessBlocked={app.harnessBlocked()}
                thread={presentedReadyThread()}
                pendingThread={presentedPendingThread()}
                isSubagent={Boolean(app.presentedNode()?.parentId)}
                parentTitle={presentedParentTitle()}
                host={threadHost()}
                returnTarget={app.presentedReturnTarget()}
                sidebarState={app.newThread.effectiveSidebarState()}
                sameWorktreeThreads={app.sameWorktreeThreads()}
                hasTerminals={app.threadDialogs.terminals.hasTerminals()}
                updateDot={app.collapsedUpdateDot()}
                notice={
                  <Switch>
                    <Match when={inlineNotice() === "connection"}>{connectionNotice(true)}</Match>
                    <Match when={showOfflineNotice() && inlineNotice() === "offline"}>
                      {offlineNotice(true)}
                    </Match>
                  </Switch>
                }
                threadActions={app.threadActions}
                onFindInThread={findInThread}
                onOpenTerminals={app.onOpenTerminals}
                onWheelForward={forwardTimelineWheel()}
              />

              <Show when={connection.value() && inlineNotice() !== "connection"}>
                <div
                  ref={(el) => topOverlays.observe(el, connection.visible)}
                  class={styles.connOverlay}
                >
                  {connectionNotice(false)}
                </div>
              </Show>

              <Show
                when={
                  showOfflineNotice() &&
                  app.notices.offline.mounted() &&
                  composerHostOffline() &&
                  inlineNotice() !== "offline"
                }
              >
                <div
                  ref={(el) => topOverlays.observe(el, app.notices.offline.visible)}
                  class={styles.connOverlay}
                >
                  {offlineNotice(false)}
                </div>
              </Show>

              <Show when={app.notices.failure.value()} keyed>
                {(message) => (
                  <div
                    ref={(el) => topOverlays.observe(el, app.notices.failure.visible)}
                    class={styles.connOverlay}
                  >
                    <FloatingNotice
                      danger
                      state={app.notices.failure.visible() ? "open" : "closed"}
                      animated={app.notices.failure.animated()}
                      inert={app.notices.failure.exiting()}
                      onDismiss={dismissActionFailure}
                      action={
                        <NoticeDismiss
                          aria-label={t("chrome.notice.dismissError")}
                          onClick={(e) =>
                            dismissFloatingNotice(e, dismissActionFailure, (scope) => {
                              focusFirstAvailable(
                                [
                                  findNextNoticeAction(scope),
                                  findComposerInput(scope),
                                  scope?.querySelector<HTMLElement>("[data-timeline-scroll]") ??
                                    null,
                                ],
                                { reveal: true },
                              );
                            })
                          }
                        />
                      }
                    >
                      {message}
                    </FloatingNotice>
                  </div>
                )}
              </Show>

              <Show when={app.draftPresented()}>
                <AppNewThreadStage
                  composerHeight={composerHeight}
                  composerCentered={composerCentered}
                  onAnchor={setCanvasAnchor}
                  exitRef={(exit) => (exitCanvas = exit)}
                />
              </Show>
              <Show when={timelineMounted()}>
                <HarnessScopeContext.Provider value={presentedHarnessScope}>
                  <Timeline
                    client={app.threadScope.client()}
                    clientEpoch={app.threadScope.epoch()}
                    threadId={app.daemon.selectedId()}
                    thread={app.selectedThread()}
                    threads={app.daemon.threads()}
                    skillCache={app.skillCache}
                    waitingActivity={waitingActivity()}
                    waitingActions={waitingActions}
                    connState={app.hostOffline() ? "reconnecting" : app.daemon.connState()}
                    hostOffline={app.threadScope.offlineNotice()}
                    onOpenHosts={openHosts}
                    bottomInset={composerHeight()}
                    suppressFloatingError={
                      !app.hasBooted() ||
                      app.notices.reconnecting() ||
                      app.daemon.connState() === "error" ||
                      app.hostOffline()
                    }
                    creating={Boolean(app.newThread.selectedPending())}
                    creatingStatus={creatingStatus()}
                    creatingError={presentedPending()?.error ?? null}
                    onRetryCreate={() => presentedPending()?.onRetry?.()}
                    onDismissCreate={() => {
                      const id = presentedPending()?.threadId;
                      if (id) app.newThread.dismissFailed(id);
                    }}
                    searchOpen={searchOpen()}
                    topOverlays={topOverlays}
                    searchMotion={searchMotion()}
                    onCloseSearch={() => setSearchOpen(false)}
                    handleRef={setTimeline}
                    stage={app.stage.gate}
                    offstage={app.draftPresented()}
                    optimistic={app.optimistic}
                    onReadyChange={(id) => app.onReadyTimelineChange(id)}
                    onBeforeCachedWrite={() => composer?.flushHeight()}
                    onAtBottomChange={app.attention.setTimelineAtBottom}
                    isMobile={app.layout.isMobile()}
                    refresh={app.timelineRefresh()}
                    historyDiverged={app.divergedIds().has(app.daemon.selectedId() ?? "")}
                    onDismissHistoryDiverged={() =>
                      app.setDiverged(app.daemon.selectedId() ?? "", false)
                    }
                    onRewind={app.daemon.rewindThread}
                    onRewound={(threadId, message) => composer?.restoreMessage(threadId, message)}
                    onFork={app.navigation.forkThread}
                    onOpenHarnesses={openTimelineHarnesses}
                    canSignInHarness={canSignInFromTimeline}
                    onSignInHarness={(harnessId, opener) => {
                      void startTimelineSignIn(harnessId, opener);
                    }}
                    tail={app.outOfQuotaTail}
                    onTurnStatusChange={(status) => {
                      const id = app.daemon.selectedId();
                      if (id && !app.newThread.pendingThreadIds().has(id))
                        app.daemon.patchThreadStatus(id, status);
                    }}
                  />
                </HarnessScopeContext.Provider>
              </Show>
              <Composer
                client={app.composerScope().client()}
                dictationClient={app.daemon.getClient()}
                hostId={app.composerScope().hostId()}
                clientEpoch={app.composerScope().epoch()}
                thread={app.presentedThread()}
                threads={app.daemon.threads()}
                locations={app.daemon.locations()}
                unreadThreadIds={app.unreadThreadIds()}
                workingThreadIds={app.workingThreadIds()}
                waitingThreadIds={app.waitingThreadIds()}
                connState={app.daemon.connState()}
                hostOffline={composerOfflinePlaceholder()}
                optimistic={app.optimistic}
                promptPredictions={app.promptPredictions}
                latestReply={composerReply()}
                creating={composerCreating()}
                held={app.stage.holding()}
                upcoming={upcomingThread()}
                newThread={app.newThread.composerDraft()}
                harnessCatalog={app.composerScope().catalog()}
                alternateAccounts={app.composerScope().alternateAccounts()}
                profiles={app.composerScope().profiles()}
                harnessPrefs={app.sidebar.state().providerPrefs}
                onHarnessSwitched={(harnessId, pref) =>
                  app.sidebar.recordHarnessPref(harnessId, pref)
                }
                noHarnesses={composerNoHarnesses()}
                onHeightChange={setComposerHeight}
                centerAnchor={composerAnchor()}
                handleRef={(handle) => (composer = handle)}
                readSentPrompts={(id, index) => timeline()?.readSentPrompts(id, index) ?? null}
                skillCache={app.skillCache}
                onEngage={app.attention.markThreadRead}
                dropZone={stageEl()}
              />
            </div>
          </div>
        </div>
      </div>
      <Show when={app.layout.leftSidebarGliding()}>
        <div
          ref={(el) => {
            app.layout.refs.leftDivider(el);
            onCleanup(() => app.layout.refs.leftDivider(undefined));
          }}
          class={`${styles.glideDivider} ${styles.glideDividerLeft}`}
          data-glide-divider="left"
          aria-hidden="true"
        />
      </Show>
      <Show when={app.layout.rightSidebarGliding()}>
        <div
          ref={(el) => {
            app.layout.refs.rightDivider(el);
            onCleanup(() => app.layout.refs.rightDivider(undefined));
          }}
          class={`${styles.glideDivider} ${styles.glideDividerRight}`}
          data-glide-divider="right"
          aria-hidden="true"
        />
      </Show>
    </main>
  );
}
