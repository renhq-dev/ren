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
import type { RenAgent } from "@ren/client";
import { dismissActionFailure } from "../lib/actionFailure";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import type { OptimisticStore } from "../lib/composer/optimistic";
import type { SkillCache } from "../lib/composer/skills";
import { hostHomeDir } from "../lib/daemon/client";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { threadDisplayName } from "../lib/daemon/threads";
import type { LocationGitStore } from "../lib/git/locationGitStore";
import {
  canResolveHarnessSignIn,
  resolveHarnessIdentity,
  resolveHarnessSignInRequest,
} from "../lib/harnesses/harnessAccounts";
import { HarnessScopeContext, type HarnessScope } from "../lib/harnesses/harnessScopeContext";
import type { HostScope } from "../lib/harnesses/hostScope";
import { t } from "../lib/i18n/runtime";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../lib/interaction/focusHandoff";
import { createKeyedSignal } from "../lib/interaction/reactive";
import type { WorktreeSetupStore } from "../lib/locations/worktreeSetup";
import { createPresence, PRESENCE_EXIT_MS } from "../lib/motion/presence";
import { chromeDragRegion } from "../lib/platform/platform";
import { bindWheelPassthrough } from "../lib/platform/wheelPassthrough";
import type { LatestReply } from "../lib/settings/promptPredictions";
import type { PromptPredictionsStore } from "../lib/settings/promptPredictionsStore";
import type {
  createHarnessCatalogSync,
  SettingsController,
} from "../lib/settings/settingsController";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import { createInlineNotice, type createAppNotices } from "../lib/shell/appNotices";
import type { resolveTopBar } from "../lib/shell/layout";
import type { ShellLayout } from "../lib/shell/shellLayout";
import type { SidebarNode } from "../lib/sidebar/sidebar";
import type { SidebarStore } from "../lib/sidebar/sidebarStore";
import { resolveWaitingActivity } from "../lib/threads/activeWork";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import { parentReturnTarget, type ReturnTarget } from "../lib/threads/returnTarget";
import type { RightSidebarState } from "../lib/threads/stageDetails";
import type { createThreadActionHandlers } from "../lib/threads/threadActionHandlers";
import type { ThreadActivityStore } from "../lib/threads/threadActivity";
import type { createThreadAttention } from "../lib/threads/threadAttention";
import type { ThreadDialogs } from "../lib/threads/threadDialogs";
import type { ThreadNavigation } from "../lib/threads/threadNavigation";
import type { ThreadPeek } from "../lib/threads/threadPeek";
import type { StageSwitch } from "../lib/timeline/stageSwitch";
import type { WorkingStatus } from "../lib/timeline/turnStatus";
import { AppNewThreadStage } from "./AppNewThreadStage";
import { Composer, type ComposerHandle } from "./composer/Composer";
import { WorktreeSetupBanner } from "./thread/WorktreeSetupBanner";
import type { createOutOfQuotaTail } from "./timeline/OutOfQuotaTail";
import type { WaitingActions } from "./timeline/StatusRow";
import { Timeline, type TimelineHandle } from "./timeline/Timeline";
import { TopBar } from "./topBar/TopBar";
import { NoticeDismiss } from "./ui/Callout";
import { FloatingNotice, NoticeAction } from "./ui/States";
import styles from "../App.module.css";

type NewThreadStore = ReturnType<typeof createNewThreadStore>;
type HarnessCatalogSync = ReturnType<typeof createHarnessCatalogSync>;
type ThreadAttention = ReturnType<typeof createThreadAttention>;
type AppNotices = ReturnType<typeof createAppNotices>;
type ThreadActionHandlers = ReturnType<typeof createThreadActionHandlers>["handlers"];
type OutOfQuotaTail = ReturnType<typeof createOutOfQuotaTail>;
type TopBarLayout = ReturnType<typeof resolveTopBar>;

export interface AppMainStageHandle {
  findInThread: (byKeyboard?: boolean) => void;
  armLaunch: () => void;
  toggleDictation: () => void;
  stopThread: (threadId: string) => Promise<void>;
  sendText: (threadId: string, text: string) => Promise<void>;
  hasTimelineNotice: Accessor<boolean>;
}

interface AppMainStageStores {
  daemon: AppDaemonStore;
  sidebar: SidebarStore;
  layout: ShellLayout;
  navigation: ThreadNavigation;
  newThread: NewThreadStore;
  locationGit: LocationGitStore;
  threadDialogs: ThreadDialogs;
  settings: SettingsController;
  attention: ThreadAttention;
  peek: ThreadPeek;
  skillCache: SkillCache;
  optimistic: OptimisticStore;
  promptPredictions: PromptPredictionsStore;
  harnessCatalog: HarnessCatalogSync;
  threadActivity: ThreadActivityStore;
  worktreeSetup: WorktreeSetupStore;
  outOfQuotaTail: OutOfQuotaTail;
}

interface AppMainStageScopes {
  thread: HostScope;
  presented: HostScope;
  composer: Accessor<HostScope>;
}

interface AppMainStageView {
  stage: StageSwitch;
  rightSidebar: RightSidebarState;
  hasBooted: Accessor<boolean>;
  selectedThread: Accessor<RenAgent | null>;
  readyThreadId: Accessor<string | undefined>;
  hostOffline: Accessor<boolean>;
  draftPresented: Accessor<boolean>;
  presentedId: Accessor<string | null>;
  presentedThread: Accessor<RenAgent | null>;
  presentedNode: Accessor<SidebarNode | null>;
  presentedReturnTarget: Accessor<ReturnTarget | null>;
  harnessBlocked: Accessor<boolean>;
  hasRightSidebarContent: Accessor<boolean>;
  topBar: Accessor<TopBarLayout>;
  sameWorktreeThreads: Accessor<SidebarNode[]>;
  collapsedUpdateDot: Accessor<"accent" | "warn" | null>;
  unreadThreadIds: Accessor<ReadonlySet<string>>;
  workingThreadIds: Accessor<ReadonlySet<string>>;
  waitingThreadIds: Accessor<ReadonlySet<string>>;
  timelineRefresh: Accessor<{ threadId: string } | null>;
  divergedIds: Accessor<ReadonlySet<string>>;
}

interface AppMainStageActions {
  threadActions: ThreadActionHandlers;
  setDiverged: (threadId: string, diverged: boolean) => void;
  onReadyTimelineChange: (id: string | null) => void;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread: (threadId: string, handOff?: boolean) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onMainClick: (e: MouseEvent) => void;
}

interface AppMainStageProps {
  stores: AppMainStageStores;
  scopes: AppMainStageScopes;
  view: AppMainStageView;
  notices: AppNotices;
  actions: AppMainStageActions;
  handleRef: (handle: AppMainStageHandle | null) => void;
}

export function AppMainStage(props: AppMainStageProps) {
  const [searchOpen, setSearchOpen] = createKeyedSignal(
    () => props.view.readyThreadId(),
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
  const forwardTimelineWheel = () => timeline()?.forwardWheel ?? null;
  const latestReply = createMemo<LatestReply | null>(() => timeline()?.latestReply() ?? null);
  const hasTimelineNotice = createMemo(() => timeline()?.floatingNoticeOpen() ?? false);
  const [stageEl, setStageEl] = createSignal<HTMLDivElement>();

  const activityThreadId = () => props.view.readyThreadId() ?? null;
  const presentedPending = createMemo(() =>
    props.stores.newThread.pendingFor(props.view.presentedId()),
  );
  const presentedReadyThread = createMemo(() =>
    presentedPending() ? null : props.view.presentedThread(),
  );
  const presentedPendingThread = createMemo(() => {
    const pending = presentedPending();
    return pending && pending.phase !== "failed" ? props.view.presentedThread() : null;
  });
  const threadHostLabel = createMemo(() =>
    props.view.rightSidebar.remote() ? (props.view.rightSidebar.host()?.label ?? null) : null,
  );
  const composerHostOffline = createMemo(() => props.scopes.composer().offlineNotice());

  const presentedParentTitle = createMemo(
    () =>
      parentReturnTarget(
        props.stores.navigation.sidebarNodeMap(),
        props.view.presentedId(),
        (node) => threadDisplayName(node.thread),
      )?.title ?? null,
  );

  let timelineSignInBusy = false;
  const canSignInFromTimeline = (harnessId: string) => {
    if (
      hostIdFromKey(props.stores.daemon.selectedId()) ||
      !props.stores.daemon.getClientForHost(null)
    ) {
      return false;
    }
    return canResolveHarnessSignIn(harnessId, props.scopes.presented.alternateAccounts());
  };
  const openTimelineHarnesses = (harnessId: string | null, opener: HTMLElement) =>
    props.stores.settings.openSettings(
      harnessId ? { tab: "harnesses", page: { harnessId } } : "harnesses",
      opener,
      hostIdFromKey(props.stores.daemon.selectedId()),
    );
  const startTimelineSignIn = async (harnessId: string, opener: HTMLElement) => {
    if (timelineSignInBusy || hostIdFromKey(props.stores.daemon.selectedId())) return;
    const primaryClient = props.stores.daemon.getClientForHost(null);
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
        props.stores.threadDialogs.startSignIn(request, null);
        return;
      }
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          props.scopes.presented.catalog(),
          props.scopes.presented.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } catch {
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          props.scopes.presented.catalog(),
          props.scopes.presented.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } finally {
      timelineSignInBusy = false;
    }
  };

  const composerNoHarnesses = createMemo(
    () => props.view.draftPresented() && props.view.harnessBlocked(),
  );
  const composerCentered = createMemo(
    () =>
      props.view.draftPresented() &&
      !props.stores.layout.isMobile() &&
      !props.view.harnessBlocked(),
  );
  const composerAnchor = createMemo(() => (composerCentered() ? canvasAnchor() : null));

  const findInThread = (byKeyboard = false) => {
    if (props.view.stage.holding()) return;
    props.stores.layout.closeMobileLeftSidebar();
    if (searchOpen()) {
      timeline()?.focusSearch();
    } else {
      setSearchMotion(byKeyboard ? "none" : undefined);
      setSearchOpen(true);
    }
  };

  const composerCreating = createMemo(() => Boolean(presentedPending()));
  const upcomingThread = createMemo(() => {
    const { kind, threadId } = props.view.stage.target();
    if (!props.view.stage.holding() || kind !== "thread") return null;
    return {
      threadId,
      client: props.scopes.thread.client(),
      clientEpoch: props.scopes.thread.epoch(),
    };
  });
  const composerReply = untrack(() => props.view.stage.createHeld(latestReply));
  const timelineMounted = createMemo(
    () => !props.view.draftPresented() || props.view.stage.target().kind === "thread",
  );
  const creatingStatus = createMemo<WorkingStatus | null>(() => {
    const pending = props.stores.newThread.selectedPending();
    if (!pending || pending.phase === "failed") return null;
    return pending.phase === "worktree" ? { kind: "creating_worktree" } : { kind: "starting" };
  });
  const noticeBelowBar = createMemo(() => {
    const bar = props.view.topBar();
    if (!bar) return false;
    return (
      bar.title || ((bar.start || bar.end) && props.stores.layout.widthBesideLeftSidebar() < 820)
    );
  });

  const connIsError = createMemo(() => props.stores.daemon.connState() === "error");
  const reconnectAction = createMemo(() => props.notices.reconnectAction());
  const hasConnectionAction = createMemo(() => connIsError() || reconnectAction() !== "none");
  const retryConnection = () => {
    if (!connIsError()) props.notices.noteReconnectRetry();
    void props.stores.daemon.connect();
  };
  const reloadPage = () => {
    window.location.reload();
  };

  const inlineNotice = createInlineNotice({
    isMobile: () => props.stores.layout.isMobile(),
    hasBarTitle: () => props.view.topBar()?.title ?? false,
    hasReturn: () => props.view.presentedReturnTarget() !== null,
    connState: () => props.stores.daemon.connState(),
    hasConnectionAction,
    connection: untrack(() => props.notices.connection),
    offline: untrack(() => props.notices.offline),
    offlineConnecting: () => props.scopes.composer().offlineConnecting(),
  });
  const connectionNotice = (inline: boolean) => (
    <FloatingNotice
      inline={inline}
      danger={connIsError()}
      busy={!connIsError()}
      state={props.notices.connection.visible() ? "open" : "closed"}
      animated={props.notices.connection.animated()}
      inert={props.notices.connection.exiting()}
      action={
        <Switch>
          <Match when={connIsError()}>
            <NoticeAction danger onClick={retryConnection}>
              {t("chrome.notice.retry")}
            </NoticeAction>
          </Match>
          <Match when={reconnectAction() === "retry"}>
            <NoticeAction onClick={retryConnection}>{t("chrome.notice.retry")}</NoticeAction>
          </Match>
          <Match when={reconnectAction() === "reload"}>
            <>
              <NoticeAction onClick={retryConnection}>{t("chrome.notice.retry")}</NoticeAction>
              <NoticeAction onClick={reloadPage}>{t("chrome.notice.reload")}</NoticeAction>
            </>
          </Match>
        </Switch>
      }
    >
      {connIsError()
        ? props.stores.daemon.error() || t("chrome.notice.disconnected")
        : t("chrome.notice.reconnecting")}
    </FloatingNotice>
  );
  const offlineNotice = (inline: boolean) => (
    <FloatingNotice
      inline={inline}
      busy={props.scopes.composer().offlineBusy()}
      state={props.notices.offline.visible() ? "open" : "closed"}
      animated={props.notices.offline.animated()}
      inert={props.notices.offline.exiting()}
      action={
        <Show when={!props.scopes.composer().offlineConnecting()}>
          <NoticeAction
            onClick={(e) => props.stores.settings.openSettings("hosts", e.currentTarget)}
          >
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
    if (!notice || !props.notices.offline.mounted()) return notice;
    return props.scopes.composer().offlinePlaceholder();
  });

  const waitingActivity = createMemo(() =>
    resolveWaitingActivity(
      props.stores.navigation.selectedNode(),
      props.stores.threadActivity.runningHarnessSubagents(),
      props.stores.threadActivity.bgItems(),
      props.stores.threadActivity.waitingPeers(),
    ),
  );
  const waitingActions: WaitingActions = {
    activity: untrack(() => props.stores.threadActivity),
    get threadId() {
      return activityThreadId();
    },
    peek: (threadId, byKeyboard, returnFocusEl) =>
      props.stores.peek.peek(threadId, byKeyboard, returnFocusEl),
    openSubagent: (subagentId, returnFocusEl, byKeyboard) =>
      props.actions.onOpenSubagent(subagentId, returnFocusEl, byKeyboard),
  };

  const presentedHarnessScope: HarnessScope = {
    catalog: () => props.scopes.presented.catalog(),
    alternateAccounts: () => props.scopes.presented.alternateAccounts(),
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
      hasTimelineNotice,
    }),
  );
  onCleanup(() => props.handleRef(null));

  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label={
        props.view.draftPresented()
          ? t("chrome.main.newThreadAriaLabel")
          : t("chrome.main.threadAriaLabel")
      }
      ref={props.stores.layout.refs.main}
      class={styles.mainWrap}
      data-glide={props.stores.layout.mainGliding() ? "" : undefined}
      data-top-bar={props.view.topBar() ? "" : undefined}
      data-top-bar-title={props.view.topBar()?.title ? "" : undefined}
      data-notice-below-bar={noticeBelowBar() ? "" : undefined}
      data-search-open={searchPresence.mounted() ? "" : undefined}
      data-setup-banner={props.notices.setupBannerOpen() ? "" : undefined}
      onClick={(e) => props.actions.onMainClick(e)}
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
        data-glide={props.stores.layout.mainGliding() ? "" : undefined}
      >
        <div
          ref={props.stores.layout.refs.mainLeftEdge}
          class={styles.mainLeftEdge}
          data-border-left={props.stores.layout.leftSidebarResizer() ? "" : undefined}
        >
          <div
            ref={props.stores.layout.refs.mainRightEdge}
            class={styles.mainRightEdge}
            data-border-right={props.stores.layout.rightSidebarResizer() ? "" : undefined}
          >
            <div ref={props.stores.layout.refs.mainInner} class={styles.mainInner}>
              <TopBar
                bar={props.view.topBar()}
                layout={props.stores.layout}
                navigation={props.stores.navigation}
                rightSidebar={props.view.rightSidebar}
                held={props.view.stage.holding()}
                afterSwitch={props.view.stage.afterSwitch}
                onOpenSubagent={props.actions.onOpenSubagent}
                onSelectThread={props.actions.onSelectThread}
                onPeekThread={props.stores.peek.peek}
                onOpenGit={props.stores.locationGit.openGit}
                onOpenFiles={props.actions.onOpenFiles}
                newThreadOpen={props.view.draftPresented()}
                hasDraft={props.stores.newThread.hasContent()}
                hasRightSidebarContent={props.view.hasRightSidebarContent()}
                harnessBlocked={props.view.harnessBlocked()}
                thread={presentedReadyThread()}
                pendingThread={presentedPendingThread()}
                isSubagent={Boolean(props.view.presentedNode()?.parentId)}
                parentTitle={presentedParentTitle()}
                hostLabel={threadHostLabel()}
                returnTarget={props.view.presentedReturnTarget()}
                sidebarState={props.stores.newThread.effectiveSidebarState()}
                sameWorktreeThreads={props.view.sameWorktreeThreads()}
                hasTerminals={props.stores.threadDialogs.terminals.hasTerminals()}
                updateDot={props.view.collapsedUpdateDot()}
                notice={
                  <Switch>
                    <Match when={inlineNotice() === "connection"}>{connectionNotice(true)}</Match>
                    <Match when={inlineNotice() === "offline"}>{offlineNotice(true)}</Match>
                  </Switch>
                }
                threadActions={props.actions.threadActions}
                onFindInThread={findInThread}
                onOpenTerminals={props.actions.onOpenTerminals}
                onWheelForward={forwardTimelineWheel()}
              />

              <Show when={props.notices.connection.mounted() && inlineNotice() !== "connection"}>
                <div class={styles.connOverlay}>{connectionNotice(false)}</div>
              </Show>

              <Show
                when={
                  props.notices.offline.mounted() &&
                  composerHostOffline() &&
                  inlineNotice() !== "offline"
                }
              >
                <div class={styles.connOverlay}>{offlineNotice(false)}</div>
              </Show>

              <Show when={props.notices.failure.value()} keyed>
                {(message) => (
                  <div class={styles.connOverlay}>
                    <FloatingNotice
                      danger
                      state={props.notices.failure.visible() ? "open" : "closed"}
                      animated={props.notices.failure.animated()}
                      inert={props.notices.failure.exiting()}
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

              <WorktreeSetupBanner
                setup={props.stores.worktreeSetup}
                open={props.notices.setupBannerOpen()}
              />

              <Show when={props.view.draftPresented()}>
                <AppNewThreadStage
                  daemon={props.stores.daemon}
                  layout={props.stores.layout}
                  newThread={props.stores.newThread}
                  settings={props.stores.settings}
                  harnessCatalog={props.stores.harnessCatalog}
                  stage={props.view.stage}
                  composerScope={props.scopes.composer}
                  harnessBlocked={props.view.harnessBlocked}
                  composerHeight={composerHeight}
                  composerCentered={composerCentered}
                  onAnchor={setCanvasAnchor}
                  exitRef={(exit) => (exitCanvas = exit)}
                />
              </Show>
              <Show when={timelineMounted()}>
                <HarnessScopeContext.Provider value={presentedHarnessScope}>
                  <Timeline
                    client={props.scopes.thread.client()}
                    clientEpoch={props.scopes.thread.epoch()}
                    threadId={props.stores.daemon.selectedId()}
                    thread={props.view.selectedThread()}
                    threads={props.stores.daemon.threads()}
                    skillCache={props.stores.skillCache}
                    waitingActivity={waitingActivity()}
                    waitingActions={waitingActions}
                    connState={
                      props.view.hostOffline() ? "reconnecting" : props.stores.daemon.connState()
                    }
                    hostOffline={props.scopes.thread.offlineNotice()}
                    bottomInset={composerHeight()}
                    suppressFloatingError={
                      !props.view.hasBooted() ||
                      props.notices.reconnecting() ||
                      props.stores.daemon.connState() === "error" ||
                      props.view.hostOffline() ||
                      (props.notices.setupBannerOpen() &&
                        (props.stores.worktreeSetup.expanded() ||
                          props.stores.worktreeSetup.banner()?.status === "blocked" ||
                          props.stores.worktreeSetup.banner()?.status === "failed"))
                    }
                    creating={Boolean(props.stores.newThread.selectedPending())}
                    creatingStatus={creatingStatus()}
                    creatingError={presentedPending()?.error ?? null}
                    onRetryCreate={() => presentedPending()?.onRetry?.()}
                    onDismissCreate={() => {
                      const id = presentedPending()?.threadId;
                      if (id) props.stores.newThread.dismissFailed(id);
                    }}
                    searchOpen={searchOpen()}
                    searchMotion={searchMotion()}
                    onCloseSearch={() => setSearchOpen(false)}
                    handleRef={setTimeline}
                    stage={props.view.stage.gate}
                    offstage={props.view.draftPresented()}
                    optimistic={props.stores.optimistic}
                    onReadyChange={(id) => props.actions.onReadyTimelineChange(id)}
                    onBeforeCachedWrite={() => composer?.flushHeight()}
                    onAtBottomChange={props.stores.attention.setTimelineAtBottom}
                    isMobile={props.stores.layout.isMobile()}
                    refresh={props.view.timelineRefresh()}
                    historyDiverged={props.view
                      .divergedIds()
                      .has(props.stores.daemon.selectedId() ?? "")}
                    onDismissHistoryDiverged={() =>
                      props.actions.setDiverged(props.stores.daemon.selectedId() ?? "", false)
                    }
                    onRewind={props.stores.daemon.rewindThread}
                    onRewound={(threadId, message) => composer?.restoreMessage(threadId, message)}
                    onFork={props.stores.navigation.forkThread}
                    onOpenHarnesses={openTimelineHarnesses}
                    canSignInHarness={canSignInFromTimeline}
                    onSignInHarness={(harnessId, opener) => {
                      void startTimelineSignIn(harnessId, opener);
                    }}
                    tail={props.stores.outOfQuotaTail}
                    onTurnStatusChange={(status) => {
                      const id = props.stores.daemon.selectedId();
                      if (id && !props.stores.newThread.pendingThreadIds().has(id))
                        props.stores.daemon.patchThreadStatus(id, status);
                    }}
                  />
                </HarnessScopeContext.Provider>
              </Show>
              <Composer
                client={props.scopes.composer().client()}
                dictationClient={props.stores.daemon.getClient()}
                hostId={props.scopes.composer().hostId()}
                clientEpoch={props.scopes.composer().epoch()}
                thread={props.view.presentedThread()}
                threads={props.stores.daemon.threads()}
                locations={props.stores.daemon.locations()}
                unreadThreadIds={props.view.unreadThreadIds()}
                workingThreadIds={props.view.workingThreadIds()}
                waitingThreadIds={props.view.waitingThreadIds()}
                connState={props.stores.daemon.connState()}
                hostOffline={composerOfflinePlaceholder()}
                hostLabel={props.view.draftPresented() ? null : threadHostLabel()}
                optimistic={props.stores.optimistic}
                promptPredictions={props.stores.promptPredictions}
                latestReply={composerReply()}
                creating={composerCreating()}
                held={props.view.stage.holding()}
                upcoming={upcomingThread()}
                newThread={props.stores.newThread.composerDraft()}
                harnessCatalog={props.scopes.composer().catalog()}
                alternateAccounts={props.scopes.composer().alternateAccounts()}
                profiles={props.scopes.composer().profiles()}
                harnessPrefs={props.stores.sidebar.state().providerPrefs}
                onHarnessSwitched={(harnessId, pref) =>
                  props.stores.sidebar.recordHarnessPref(harnessId, pref)
                }
                noHarnesses={composerNoHarnesses()}
                onHeightChange={setComposerHeight}
                centerAnchor={composerAnchor()}
                handleRef={(handle) => (composer = handle)}
                readSentPrompts={(threadId) => timeline()?.readSentPrompts(threadId) ?? []}
                skillCache={props.stores.skillCache}
                onEngage={props.stores.attention.markThreadRead}
                dropZone={stageEl()}
              />
            </div>
          </div>
        </div>
      </div>
      <Show when={props.stores.layout.leftSidebarGliding()}>
        <div
          ref={(el) => {
            props.stores.layout.refs.leftDivider(el);
            onCleanup(() => props.stores.layout.refs.leftDivider(undefined));
          }}
          class={`${styles.glideDivider} ${styles.glideDividerLeft}`}
          data-glide-divider="left"
          aria-hidden="true"
        />
      </Show>
      <Show when={props.stores.layout.rightSidebarGliding()}>
        <div
          ref={(el) => {
            props.stores.layout.refs.rightDivider(el);
            onCleanup(() => props.stores.layout.refs.rightDivider(undefined));
          }}
          class={`${styles.glideDivider} ${styles.glideDividerRight}`}
          data-glide-divider="right"
          aria-hidden="true"
        />
      </Show>
    </main>
  );
}
