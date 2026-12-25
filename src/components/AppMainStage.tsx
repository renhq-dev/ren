import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
  type Accessor,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { resolveWaitingActivity } from "../lib/threads/activeWork";
import { threadDisplayName } from "../lib/threads/threads";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import type { HostScope } from "../lib/daemon/hostScope";
import { hostHomeDir } from "../lib/daemon/client";
import type { createDaemonStore } from "../lib/daemon/daemon";
import type { resolveTopBar } from "../lib/shell/layout";
import type { ShellLayout } from "../lib/shell/shellLayout";
import { parentReturnTarget, type ReturnTarget } from "../lib/threads/returnTarget";
import { chromeDragRegion } from "../lib/platform/platform";
import { bindWheelPassthrough } from "../lib/platform/wheelPassthrough";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { LatestReply } from "../lib/settings/promptPredictions";
import type { PromptPredictionsStore } from "../lib/settings/promptPredictionsStore";
import type { SkillCache } from "../lib/composer/skills";
import type { OptimisticStore } from "../lib/composer/optimistic";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import { createPresence, PRESENCE_EXIT_MS } from "../lib/motion/presence";
import type { SidebarNode } from "../lib/sidebar/sidebar";
import { dismissActionFailure } from "../lib/actionFailure";
import type { SidebarStore } from "../lib/sidebar/sidebarStore";
import type { StageDetails } from "../lib/threads/stageDetails";
import type { StageSwitch } from "../lib/threads/stageSwitch";
import type { ThreadActivityStore } from "../lib/threads/threadActivity";
import type { WorktreeSetupStore } from "../lib/locations/worktreeSetup";
import type { ThreadNavigation } from "../lib/threads/threadNavigation";
import type { createThreadAttention } from "../lib/threads/threadAttention";
import type { LocationGitStore } from "../lib/git/locationGitStore";
import type { ThreadDialogs } from "../lib/threads/threadDialogs";
import type { ThreadPeek } from "../lib/threads/threadPeek";
import {
  canResolveHarnessSignIn,
  resolveHarnessIdentity,
  resolveHarnessSignInRequest,
} from "../lib/harnesses/harnessAccounts";
import { createInlineNotice, type createAppNotices } from "../lib/interaction/appNotices";
import {
  dismissFloatingNotice,
  findComposerInput,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../lib/interaction/focusHandoff";
import type { createThreadActionHandlers } from "../lib/threads/threadActionHandlers";
import type {
  createHarnessCatalogSync,
  SettingsController,
} from "../lib/settings/settingsController";
import { HarnessScopeContext, type HarnessScope } from "../lib/harnesses/harnessScopeContext";
import { AppNewThreadStage } from "./AppNewThreadStage";
import { Timeline, type TimelineHandle } from "./timeline/Timeline";
import type { WaitingActions } from "./timeline/StatusRow";
import type { createOutOfQuotaTail } from "./timeline/OutOfQuotaTail";
import { Composer, type ComposerHandle } from "./composer/Composer";
import { TopBar } from "./topBar/TopBar";
import { WorktreeSetupBanner } from "./thread/WorktreeSetupBanner";
import { NoticeDismiss } from "./ui/Callout";
import { FloatingNotice, NoticeAction } from "./ui/States";
import styles from "../App.module.css";

type DaemonStore = ReturnType<typeof createDaemonStore>;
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
}

interface AppMainStageProps {
  daemon: DaemonStore;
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
  stage: StageSwitch;
  details: StageDetails;
  worktreeSetup: WorktreeSetupStore;
  notices: AppNotices;
  threadActions: ThreadActionHandlers;
  outOfQuotaTail: OutOfQuotaTail;
  threadScope: HostScope;
  presentedScope: HostScope;
  composerScope: Accessor<HostScope>;
  hasBooted: Accessor<boolean>;
  selectedThread: Accessor<RenAgent | null>;
  readyThreadId: Accessor<string | undefined>;
  activityThreadId: Accessor<string | null>;
  hostOffline: Accessor<boolean>;
  draftPresented: Accessor<boolean>;
  presentedId: Accessor<string | null>;
  presentedThread: Accessor<RenAgent | null>;
  presentedReadyThread: Accessor<RenAgent | null>;
  presentedPending: Accessor<ReturnType<NewThreadStore["pendingFor"]>>;
  presentedPendingThread: Accessor<RenAgent | null>;
  presentedNode: Accessor<SidebarNode | null>;
  presentedReturnTarget: Accessor<ReturnTarget | null>;
  threadHostLabel: Accessor<string | null>;
  composerHostOffline: Accessor<string | null>;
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
  setDiverged: (threadId: string, diverged: boolean) => void;
  onReadyTimelineChange: (id: string | null) => void;
  onTimelineNoticeChange: (open: boolean) => void;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread: (threadId: string, handOff?: boolean) => void;
  onPeekThread: (
    threadId: string,
    byKeyboard?: boolean,
    returnFocusEl?: HTMLElement | null,
  ) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onMainClick: (e: MouseEvent) => void;
  handleRef: (handle: AppMainStageHandle | null) => void;
}

export function AppMainStage(props: AppMainStageProps) {
  const [searchOpen, setSearchOpen] = createSignal(false);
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
  const [latestReply, setLatestReply] = createSignal<LatestReply | null>(null);
  const [stageEl, setStageEl] = createSignal<HTMLDivElement>();

  createEffect(
    on(
      () => props.readyThreadId(),
      () => setSearchOpen(false),
    ),
  );

  const presentedParentTitle = createMemo(
    () =>
      parentReturnTarget(props.navigation.sidebarNodeMap(), props.presentedId(), (node) =>
        threadDisplayName(node.thread),
      )?.title ?? null,
  );

  let timelineSignInBusy = false;
  const canSignInFromTimeline = (harnessId: string) => {
    if (hostIdFromKey(props.daemon.selectedId()) || !props.daemon.getClientForHost(null)) {
      return false;
    }
    return canResolveHarnessSignIn(harnessId, props.presentedScope.alternateAccounts());
  };
  const openTimelineHarnesses = (harnessId: string | null, opener: HTMLElement) =>
    props.settings.openSettings(
      harnessId ? { tab: "harnesses", page: { harnessId } } : "harnesses",
      opener,
      hostIdFromKey(props.daemon.selectedId()),
    );
  const startTimelineSignIn = async (harnessId: string, opener: HTMLElement) => {
    if (timelineSignInBusy || hostIdFromKey(props.daemon.selectedId())) return;
    const primaryClient = props.daemon.getClientForHost(null);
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
        props.threadDialogs.startSignIn(request, null);
        return;
      }
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          props.presentedScope.catalog(),
          props.presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } catch {
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          props.presentedScope.catalog(),
          props.presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } finally {
      timelineSignInBusy = false;
    }
  };

  const composerNoHarnesses = createMemo(() => props.draftPresented() && props.harnessBlocked());
  const composerCentered = createMemo(
    () => props.draftPresented() && !props.layout.isMobile() && !props.harnessBlocked(),
  );
  const composerAnchor = createMemo(() => (composerCentered() ? canvasAnchor() : null));

  const findInThread = (byKeyboard = false) => {
    if (props.stage.holding()) return;
    props.layout.closeMobileLeftSidebar();
    if (searchOpen()) {
      timeline()?.focusSearch();
    } else {
      setSearchMotion(byKeyboard ? "none" : undefined);
      setSearchOpen(true);
    }
  };

  const composerCreating = createMemo(() => Boolean(props.presentedPending()));
  const upcomingThread = createMemo(() => {
    const { kind, threadId } = props.stage.target();
    if (!props.stage.holding() || kind !== "thread") return null;
    return {
      threadId,
      client: props.threadScope.client(),
      clientEpoch: props.threadScope.epoch(),
    };
  });
  const composerReply = untrack(() => props.stage.createHeld(latestReply));
  const timelineMounted = createMemo(
    () => !props.draftPresented() || props.stage.target().kind === "thread",
  );
  const creatingStatus = createMemo(() => {
    const pending = props.newThread.selectedPending();
    if (!pending || pending.phase === "failed") return null;
    return pending.phase === "worktree" ? "Creating worktree…" : "Starting…";
  });
  const noticeBelowBar = createMemo(() => {
    const bar = props.topBar();
    if (!bar) return false;
    return bar.title || ((bar.start || bar.end) && props.layout.widthBesideLeftSidebar() < 820);
  });

  const connIsError = createMemo(() => props.daemon.connState() === "error");
  const reconnectAction = createMemo(() => props.notices.reconnectAction());
  const hasConnectionAction = createMemo(() => connIsError() || reconnectAction() !== "none");
  const retryConnection = () => {
    if (!connIsError()) props.notices.noteReconnectRetry();
    void props.daemon.connect();
  };
  const reloadPage = () => {
    window.location.reload();
  };

  const inlineNotice = createInlineNotice({
    isMobile: () => props.layout.isMobile(),
    hasBarTitle: () => props.topBar()?.title ?? false,
    hasReturn: () => props.presentedReturnTarget() !== null,
    connState: () => props.daemon.connState(),
    hasConnectionAction,
    connection: untrack(() => props.notices.connection),
    offline: untrack(() => props.notices.offline),
    offlineConnecting: () => props.composerScope().offlineConnecting(),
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
              Retry
            </NoticeAction>
          </Match>
          <Match when={reconnectAction() === "retry"}>
            <NoticeAction onClick={retryConnection}>Retry</NoticeAction>
          </Match>
          <Match when={reconnectAction() === "reload"}>
            <>
              <NoticeAction onClick={retryConnection}>Retry</NoticeAction>
              <NoticeAction onClick={reloadPage}>Reload</NoticeAction>
            </>
          </Match>
        </Switch>
      }
    >
      {connIsError() ? props.daemon.error() || "Disconnected" : "Reconnecting…"}
    </FloatingNotice>
  );
  const offlineNotice = (inline: boolean) => (
    <FloatingNotice
      inline={inline}
      busy={props.composerScope().offlineBusy()}
      state={props.notices.offline.visible() ? "open" : "closed"}
      animated={props.notices.offline.animated()}
      inert={props.notices.offline.exiting()}
      action={
        <Show when={!props.composerScope().offlineConnecting()}>
          <NoticeAction onClick={(e) => props.settings.openSettings("hosts", e.currentTarget)}>
            Open Hosts
          </NoticeAction>
        </Show>
      }
    >
      {props.composerHostOffline()}
    </FloatingNotice>
  );
  const composerOfflinePlaceholder = createMemo(() => {
    const notice = props.composerHostOffline();
    if (!notice || !props.notices.offline.mounted()) return notice;
    return props.composerScope().offlinePlaceholder();
  });

  const waitingActivity = createMemo(() =>
    resolveWaitingActivity(
      props.navigation.selectedNode(),
      props.threadActivity.runningHarnessSubagents(),
      props.threadActivity.bgItems(),
      props.threadActivity.waitingPeers(),
    ),
  );
  const waitingActions: WaitingActions = {
    activity: untrack(() => props.threadActivity),
    get threadId() {
      return props.activityThreadId();
    },
    peek: (threadId, byKeyboard, returnFocusEl) =>
      props.peek.peek(threadId, byKeyboard, returnFocusEl),
    openSubagent: (subagentId, returnFocusEl, byKeyboard) =>
      props.onOpenSubagent(subagentId, returnFocusEl, byKeyboard),
  };

  const presentedHarnessScope: HarnessScope = {
    catalog: () => props.presentedScope.catalog(),
    alternateAccounts: () => props.presentedScope.alternateAccounts(),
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
        composer ? composer.sendText(threadId, text) : Promise.reject(new Error("Not connected.")),
    }),
  );
  onCleanup(() => props.handleRef(null));

  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label={props.draftPresented() ? "New thread" : "Thread"}
      ref={props.layout.refs.main}
      class={styles.mainWrap}
      data-glide={props.layout.mainGliding() ? "" : undefined}
      data-top-bar={props.topBar() ? "" : undefined}
      data-top-bar-title={props.topBar()?.title ? "" : undefined}
      data-notice-below-bar={noticeBelowBar() ? "" : undefined}
      data-search-open={searchPresence.mounted() ? "" : undefined}
      data-setup-banner={props.notices.setupBannerOpen() ? "" : undefined}
      onClick={(e) => props.onMainClick(e)}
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
        data-glide={props.layout.mainGliding() ? "" : undefined}
      >
        <div
          ref={props.layout.refs.mainLeftEdge}
          class={styles.mainLeftEdge}
          data-border-left={props.layout.leftSidebarResizer() ? "" : undefined}
        >
          <div
            ref={props.layout.refs.mainRightEdge}
            class={styles.mainRightEdge}
            data-border-right={props.layout.rightSidebarResizer() ? "" : undefined}
          >
            <div ref={props.layout.refs.mainInner} class={styles.mainInner}>
              <TopBar
                bar={props.topBar()}
                layout={props.layout}
                navigation={props.navigation}
                details={props.details}
                held={props.stage.holding()}
                afterSwitch={props.stage.afterSwitch}
                onOpenSubagent={props.onOpenSubagent}
                onSelectThread={props.onSelectThread}
                onPeekThread={props.onPeekThread}
                onOpenGit={props.locationGit.openGit}
                onOpenFiles={props.onOpenFiles}
                newThreadOpen={props.draftPresented()}
                hasDraft={props.newThread.hasContent()}
                hasRightSidebarContent={props.hasRightSidebarContent()}
                thread={props.presentedReadyThread()}
                pendingThread={props.presentedPendingThread()}
                isSubagent={Boolean(props.presentedNode()?.parentId)}
                parentTitle={presentedParentTitle()}
                hostLabel={props.threadHostLabel()}
                returnTarget={props.presentedReturnTarget()}
                sidebarState={props.newThread.effectiveSidebarState()}
                sameWorktreeThreads={props.sameWorktreeThreads()}
                hasTerminals={props.threadDialogs.terminals.hasTerminals()}
                updateDot={props.collapsedUpdateDot()}
                notice={
                  <Switch>
                    <Match when={inlineNotice() === "connection"}>{connectionNotice(true)}</Match>
                    <Match when={inlineNotice() === "offline"}>{offlineNotice(true)}</Match>
                  </Switch>
                }
                threadActions={props.threadActions}
                onFindInThread={findInThread}
                onOpenTerminals={props.onOpenTerminals}
                onWheelForward={forwardTimelineWheel()}
              />

              <Show when={props.notices.connection.mounted() && inlineNotice() !== "connection"}>
                <div class={styles.connOverlay}>{connectionNotice(false)}</div>
              </Show>

              <Show
                when={
                  props.notices.offline.mounted() &&
                  props.composerHostOffline() &&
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
                          aria-label="Dismiss error"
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
                setup={props.worktreeSetup}
                open={props.notices.setupBannerOpen()}
              />

              <Show when={props.draftPresented()}>
                <AppNewThreadStage
                  daemon={props.daemon}
                  layout={props.layout}
                  newThread={props.newThread}
                  settings={props.settings}
                  harnessCatalog={props.harnessCatalog}
                  stage={props.stage}
                  composerScope={props.composerScope}
                  harnessBlocked={props.harnessBlocked}
                  composerHeight={composerHeight}
                  composerCentered={composerCentered}
                  onAnchor={setCanvasAnchor}
                  exitRef={(exit) => (exitCanvas = exit)}
                />
              </Show>
              <Show when={timelineMounted()}>
                <HarnessScopeContext.Provider value={presentedHarnessScope}>
                  <Timeline
                    client={props.threadScope.client()}
                    clientEpoch={props.threadScope.epoch()}
                    threadId={props.daemon.selectedId()}
                    thread={props.selectedThread()}
                    threads={props.daemon.threads()}
                    skillCache={props.skillCache}
                    waitingActivity={waitingActivity()}
                    waitingActions={waitingActions}
                    connState={props.hostOffline() ? "reconnecting" : props.daemon.connState()}
                    hostOffline={props.threadScope.offlineNotice()}
                    bottomInset={composerHeight()}
                    suppressFloatingError={
                      !props.hasBooted() ||
                      props.notices.reconnecting() ||
                      props.daemon.connState() === "error" ||
                      props.hostOffline() ||
                      (props.notices.setupBannerOpen() &&
                        (props.worktreeSetup.expanded() ||
                          props.worktreeSetup.banner()?.status === "blocked" ||
                          props.worktreeSetup.banner()?.status === "failed"))
                    }
                    onFloatingNoticeChange={(open) => props.onTimelineNoticeChange(open)}
                    creating={Boolean(props.newThread.selectedPending())}
                    creatingStatus={creatingStatus()}
                    creatingError={props.presentedPending()?.error ?? null}
                    onRetryCreate={() => props.presentedPending()?.onRetry?.()}
                    onDismissCreate={() => {
                      const id = props.presentedPending()?.threadId;
                      if (id) props.newThread.dismissFailed(id);
                    }}
                    searchOpen={searchOpen()}
                    searchMotion={searchMotion()}
                    onCloseSearch={() => setSearchOpen(false)}
                    handleRef={setTimeline}
                    stage={props.stage.gate}
                    offstage={props.draftPresented()}
                    optimistic={props.optimistic}
                    onReadyChange={(id) => props.onReadyTimelineChange(id)}
                    onBeforeCachedWrite={() => composer?.flushHeight()}
                    onAtBottomChange={props.attention.setTimelineAtBottom}
                    onLatestReplyChange={setLatestReply}
                    isMobile={props.layout.isMobile()}
                    refresh={props.timelineRefresh()}
                    historyDiverged={props.divergedIds().has(props.daemon.selectedId() ?? "")}
                    onDismissHistoryDiverged={() =>
                      props.setDiverged(props.daemon.selectedId() ?? "", false)
                    }
                    onRewind={props.daemon.rewindThread}
                    onRewound={(threadId, message) => composer?.restoreMessage(threadId, message)}
                    onFork={props.navigation.forkThread}
                    onOpenHarnesses={openTimelineHarnesses}
                    canSignInHarness={canSignInFromTimeline}
                    onSignInHarness={(harnessId, opener) => {
                      void startTimelineSignIn(harnessId, opener);
                    }}
                    tail={props.outOfQuotaTail}
                    onTurnStatusChange={(status) => {
                      const id = props.daemon.selectedId();
                      if (id && !props.newThread.pendingThreadIds().has(id))
                        props.daemon.patchThreadStatus(id, status);
                    }}
                  />
                </HarnessScopeContext.Provider>
              </Show>
              <Composer
                client={props.composerScope().client()}
                dictationClient={props.daemon.getClient()}
                hostId={props.composerScope().hostId()}
                clientEpoch={props.composerScope().epoch()}
                thread={props.presentedThread()}
                threads={props.daemon.threads()}
                locations={props.daemon.locations()}
                unreadThreadIds={props.unreadThreadIds()}
                workingThreadIds={props.workingThreadIds()}
                waitingThreadIds={props.waitingThreadIds()}
                connState={props.daemon.connState()}
                hostOffline={composerOfflinePlaceholder()}
                hostLabel={props.draftPresented() ? null : props.threadHostLabel()}
                optimistic={props.optimistic}
                promptPredictions={props.promptPredictions}
                latestReply={composerReply()}
                creating={composerCreating()}
                held={props.stage.holding()}
                upcoming={upcomingThread()}
                newThread={props.newThread.composerDraft()}
                harnessCatalog={props.composerScope().catalog()}
                alternateAccounts={props.composerScope().alternateAccounts()}
                profiles={props.composerScope().profiles()}
                harnessPrefs={props.sidebar.state().providerPrefs}
                onHarnessSwitched={(harnessId, pref) =>
                  props.sidebar.recordHarnessPref(harnessId, pref)
                }
                noHarnesses={composerNoHarnesses()}
                onHeightChange={setComposerHeight}
                centerAnchor={composerAnchor()}
                handleRef={(handle) => (composer = handle)}
                onDictatingChange={() => {}}
                onFocusChange={() => {}}
                readSentPrompts={(threadId) => timeline()?.readSentPrompts(threadId) ?? []}
                skillCache={props.skillCache}
                onEngage={props.attention.markThreadRead}
                dropZone={stageEl()}
              />
            </div>
          </div>
        </div>
      </div>
      <Show when={props.layout.leftSidebarGliding()}>
        <div
          ref={(el) => {
            props.layout.refs.leftDivider(el);
            onCleanup(() => props.layout.refs.leftDivider(undefined));
          }}
          class={`${styles.glideDivider} ${styles.glideDividerLeft}`}
          data-glide-divider="left"
          aria-hidden="true"
        />
      </Show>
      <Show when={props.layout.rightSidebarGliding()}>
        <div
          ref={(el) => {
            props.layout.refs.rightDivider(el);
            onCleanup(() => props.layout.refs.rightDivider(undefined));
          }}
          class={`${styles.glideDivider} ${styles.glideDividerRight}`}
          data-glide-divider="right"
          aria-hidden="true"
        />
      </Show>
    </main>
  );
}
