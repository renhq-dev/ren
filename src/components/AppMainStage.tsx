import { createOutOfQuotaTail } from "./timeline/OutOfQuotaTail";
import { ownedRef } from "../lib/ownedRef";
import { createMemo, createSignal, lazy, Match, onSettled, Show, Switch } from "solid-js";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import { hostHomeDir } from "../lib/daemon/client";
import { hostIdFromKey } from "../lib/daemon/hostRef";
import { threadDisplayName } from "../lib/daemon/threads";
import {
  canResolveHarnessSignIn,
  loadTimelineSignInRequest,
  resolveHarnessIdentity,
} from "../lib/harnesses/harnessAccounts";
import { HarnessScopeContext, type HarnessScope } from "../lib/harnesses/harnessScopeContext";
import { t } from "../lib/i18n/runtime";
import { Keyed } from "../lib/keyed";
import { chromeDragRegion } from "../lib/platform/platform";
import { wheelPassthroughRef } from "../lib/platform/wheelPassthrough";
import type { LatestReply } from "../lib/settings/promptPredictions";
import { resolveWaitingActivity } from "../lib/threads/activeWork";
import { suppressStageMouseFocus } from "../lib/threads/mainFocus";
import { parentReturnTarget } from "../lib/threads/returnTarget";
import type { WorkingStatus } from "../lib/timeline/turnStatus";
import { useShell } from "../lib/shell/shellContext";
import { areTimelineRowsWarm } from "../lib/shell/timelinePreload";
import { LazyBoundary } from "./shared/LazyBoundary";
import { Composer } from "./composer/Composer";
import type { WaitingActions } from "./timeline/StatusRow";
import { Timeline } from "./timeline/Timeline";
import { TopBar } from "./topBar/TopBar";
import { FloatingNotice, NoticeAction } from "./ui/Notice";
import styles from "../App.module.css";

const AppNewThreadStage = lazy(() =>
  import("./AppNewThreadStage").then((m) => ({ default: m.AppNewThreadStage })),
);

export function AppMainStage() {
  const shell = useShell();
  const { core, workspace, searchOpen, searchMotion } = shell;
  const { apiKeys, daemon } = core;
  const { composer, setComposer, timeline, setTimeline } = core.controls;
  core.controls.setTimelineWarm(areTimelineRowsWarm);
  const outOfQuotaTail = createOutOfQuotaTail({
    threads: daemon.primaryThreads,
    store: apiKeys.antigravity,
    claudeStore: apiKeys.claude,
    reports: core.usage.primaryReports,
    connected: () => daemon.connState() === "connected",
  });
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const [composerHeight, setComposerHeight] = createSignal(108);
  const [canvasAnchor, setCanvasAnchor] = createSignal<ComposerStageAnchor | null>(null, {
    equals: (a, b) => a === b || (a !== null && b !== null && a.top === b.top && a.lift === b.lift),
  });
  const forwardTimelineWheel = () => timeline()?.forwardWheel ?? null;
  const latestReply = createMemo<LatestReply | null>(() => timeline()?.latestReply() ?? null);
  const [stageEl, setStageEl] = createSignal<HTMLDivElement>();

  const activityThreadId = () => workspace.readyThreadId() ?? null;
  const presentedPendingThread = createMemo(() => {
    const pending = workspace.presentedPending();
    return pending && pending.phase !== "failed" ? workspace.presentedThread() : null;
  });
  const composerHostOffline = createMemo(() => workspace.composerScope().offlineNotice());

  const presentedParentTitle = createMemo(
    () =>
      parentReturnTarget(workspace.navigation.sidebarNodeMap(), workspace.presentedId(), (node) =>
        threadDisplayName(node.thread),
      )?.title ?? null,
  );

  let timelineSignInBusy = false;
  const canSignInFromTimeline = (harnessId: string) => {
    if (hostIdFromKey(daemon.selectedId()) || !daemon.getClientForHost(null)) {
      return false;
    }
    return canResolveHarnessSignIn(harnessId, workspace.presentedScope.alternateAccounts());
  };
  const openTimelineHarnesses = (harnessId: string | null, opener: HTMLElement) =>
    shell.settings.openSettings(
      harnessId ? { tab: "harnesses", page: { harnessId } } : "harnesses",
      opener,
      hostIdFromKey(daemon.selectedId()),
    );
  const startTimelineSignIn = async (harnessId: string, opener: HTMLElement) => {
    if (timelineSignInBusy || hostIdFromKey(daemon.selectedId())) return;
    const primaryClient = daemon.getClientForHost(null);
    if (!primaryClient) return;
    timelineSignInBusy = true;
    try {
      const request = await loadTimelineSignInRequest(
        primaryClient,
        harnessId,
        hostHomeDir(primaryClient),
      );
      if (request) {
        shell.threadDialogs.startSignIn(request, null);
        return;
      }
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          workspace.presentedScope.catalog(),
          workspace.presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } catch {
      const parentId =
        resolveHarnessIdentity(
          harnessId,
          workspace.presentedScope.catalog(),
          workspace.presentedScope.alternateAccounts(),
        ).parentId || null;
      openTimelineHarnesses(parentId, opener);
    } finally {
      timelineSignInBusy = false;
    }
  };

  const composerNoHarnesses = createMemo(
    () => workspace.draftPresented() && workspace.harnessBlocked(),
  );
  const composerCentered = createMemo(
    () => workspace.draftPresented() && !shell.layout.isMobile() && !workspace.harnessBlocked(),
  );
  const composerAnchor = createMemo(() => (composerCentered() ? canvasAnchor() : null));

  const composerCreating = createMemo(() => Boolean(workspace.presentedPending()));
  const upcomingThread = createMemo(() => {
    const { kind, threadId } = workspace.stage.target();
    if (!workspace.stage.holding() || kind !== "thread") return null;
    return {
      threadId,
      client: workspace.threadScope.client(),
      clientEpoch: workspace.threadScope.epoch(),
    };
  });
  const draftScope = {
    draft: () => (workspace.newThread.newThreadOpen() ? workspace.newThread.composerDraft() : null),
    client: workspace.newThread.hostScope.client,
    hostId: workspace.newThread.hostScope.hostId,
    clientEpoch: workspace.newThread.hostScope.epoch,
  };
  const presentedDraft = createMemo(() =>
    workspace.draftPresented() ? workspace.newThread.composerDraft() : null,
  );
  const composerReply = workspace.stage.createHeld(latestReply);
  const timelineMounted = createMemo(
    () => !workspace.draftPresented() || workspace.stage.target().kind === "thread",
  );
  const creatingStatus = createMemo<WorkingStatus | null>(() => {
    const pending = workspace.newThread.selectedPending();
    if (!pending || pending.phase === "failed") return null;
    return pending.phase === "worktree" ? { kind: "creating_worktree" } : { kind: "starting" };
  });
  const { connection, offline } = shell.notices;
  const inlineConnectionNotice = () => (
    <Show when={connection.value()}>
      {(notice) => (
        <FloatingNotice
          inline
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
  const inlineOfflineNotice = () => (
    <Show when={offline.value()}>
      {(notice) => (
        <FloatingNotice
          inline
          busy={notice().busy}
          state={offline.visible() ? "open" : "closed"}
          animated={offline.animated()}
          inert={offline.exiting()}
        >
          {notice().message}
        </FloatingNotice>
      )}
    </Show>
  );
  const composerOfflinePlaceholder = createMemo(() => {
    const notice = composerHostOffline();
    if (!notice || !offline.value()) return notice;
    return workspace.composerScope().offlinePlaceholder();
  });

  const waitingActivity = createMemo(() =>
    resolveWaitingActivity(
      workspace.navigation.selectedNode(),
      workspace.threadActivity.runningHarnessSubagents(),
      workspace.threadActivity.bgItems(),
      workspace.threadActivity.waitingPeers(),
    ),
  );
  const waitingActions: WaitingActions = {
    activity: workspace.threadActivity,
    get threadId() {
      return activityThreadId();
    },
    peek: (threadId, byKeyboard, returnFocusEl) =>
      workspace.peek.peek(threadId, byKeyboard, returnFocusEl),
    openSubagent: (subagentId, returnFocusEl, byKeyboard) =>
      shell.rightSidebarActions.onOpenSubagent(subagentId, returnFocusEl, byKeyboard),
  };

  const presentedHarnessScope: HarnessScope = {
    catalog: () => workspace.presentedScope.catalog(),
    alternateAccounts: () => workspace.presentedScope.alternateAccounts(),
  };

  onSettled(workspace.mountStage);
  return (
    <main
      id="main-content"
      tabindex={-1}
      aria-label={
        workspace.draftPresented()
          ? t("chrome.main.newThreadAriaLabel")
          : t("chrome.main.threadAriaLabel")
      }
      ref={shell.layout.refs.main}
      class={styles.mainWrap}
      data-top-bar={shell.topBar() ? "" : undefined}
      data-top-bar-title={shell.topBar()?.title ? "" : undefined}
      data-notice-below-bar={shell.noticeBelowBar() ? "" : undefined}
      data-search-open={shell.stageSearchOpen() ? "" : undefined}
      onMouseDown={suppressStageMouseFocus}
      onClick={shell.onContentClick}
    >
      <Show when={chromeDrag}>
        <div
          ref={wheelPassthroughRef(forwardTimelineWheel)}
          class={styles.dragBand}
          data-tauri-drag-region={chromeDrag}
          aria-hidden="true"
        />
      </Show>

      <div
        ref={setStageEl}
        class={styles.main}
        data-main-glide={shell.layout.mainGliding() ? "" : undefined}
      >
        <div
          ref={shell.layout.refs.mainLeftEdge}
          class={styles.mainLeftEdge}
          data-border-left={shell.layout.leftSidebarResizer() ? "" : undefined}
        >
          <div
            ref={shell.layout.refs.mainRightEdge}
            class={styles.mainRightEdge}
            data-border-right={shell.layout.rightSidebarResizer() ? "" : undefined}
          >
            <div ref={shell.layout.refs.mainInner} class={styles.mainInner}>
              <TopBar
                pendingThread={presentedPendingThread()}
                parentTitle={presentedParentTitle()}
                notice={
                  <Show when={!shell.hasModal()}>
                    <Switch>
                      <Match when={shell.inlineNotice() === "connection"}>
                        {inlineConnectionNotice()}
                      </Match>
                      <Match when={shell.inlineNotice() === "offline"}>
                        {inlineOfflineNotice()}
                      </Match>
                    </Switch>
                  </Show>
                }
                onWheelForward={forwardTimelineWheel()}
              />

              <Show when={workspace.draftPresented()}>
                <LazyBoundary
                  inline
                  title={t("startup.somethingWentWrong")}
                  label={t("chrome.main.newThreadAriaLabel")}
                >
                  <AppNewThreadStage
                    composerHeight={composerHeight}
                    composerCentered={composerCentered}
                    onAnchor={setCanvasAnchor}
                    exitRef={core.controls.setExitCanvas}
                  />
                </LazyBoundary>
              </Show>
              <Show when={timelineMounted()}>
                <HarnessScopeContext value={presentedHarnessScope}>
                  <Timeline
                    client={workspace.threadScope.client()}
                    clientEpoch={workspace.threadScope.epoch()}
                    threadId={daemon.selectedId()}
                    thread={workspace.selectedThread()}
                    threads={daemon.threads()}
                    skillCache={core.skillCache}
                    waitingActivity={waitingActivity()}
                    waitingActions={waitingActions}
                    connState={workspace.hostOffline() ? "reconnecting" : daemon.connState()}
                    hostOffline={workspace.threadScope.offlineNotice()}
                    onOpenHosts={shell.onOpenHosts}
                    bottomInset={composerHeight()}
                    suppressFloatingError={
                      !shell.boot.hasBooted() ||
                      shell.notices.reconnecting() ||
                      daemon.connState() === "error" ||
                      workspace.hostOffline()
                    }
                    creating={Boolean(workspace.newThread.selectedPending())}
                    creatingStatus={creatingStatus()}
                    creatingError={workspace.presentedPending()?.error ?? null}
                    onRetryCreate={() => workspace.presentedPending()?.onRetry?.()}
                    onDismissCreate={() => {
                      const id = workspace.presentedPending()?.threadId;
                      if (id) workspace.newThread.dismissFailed(id);
                    }}
                    searchOpen={searchOpen()}
                    topOverlays={shell.topOverlays}
                    searchMotion={searchMotion()}
                    onCloseSearch={shell.closeSearch}
                    handleRef={setTimeline}
                    stage={workspace.stage.gate}
                    offstage={workspace.draftPresented()}
                    optimistic={core.optimistic}
                    onReadyChange={(id) => core.controls.onReadyTimelineChange(id)}
                    onBeforeCachedWrite={() => composer()?.flushHeight()}
                    isMobile={shell.layout.isMobile()}
                    refresh={core.history.timelineRefresh()}
                    historyDiverged={core.history.divergedIds().has(daemon.selectedId() ?? "")}
                    onDismissHistoryDiverged={() =>
                      core.history.setDiverged(daemon.selectedId() ?? "", false)
                    }
                    onRewind={daemon.rewindThread}
                    onRewound={(threadId, message) => composer()?.restoreMessage(threadId, message)}
                    onReview={
                      workspace.readyThreadId() === daemon.selectedId()
                        ? shell.overlays.openTurnDiff
                        : undefined
                    }
                    onFork={workspace.navigation.forkThread}
                    onOpenHarnesses={openTimelineHarnesses}
                    canSignInHarness={canSignInFromTimeline}
                    onSignInHarness={(harnessId, opener) => {
                      void startTimelineSignIn(harnessId, opener);
                    }}
                    tail={outOfQuotaTail}
                    onTurnStatusChange={(status) => {
                      const id = daemon.selectedId();
                      if (id && !workspace.newThread.pendingThreadIds().has(id))
                        daemon.patchThreadStatus(id, status);
                    }}
                  />
                </HarnessScopeContext>
              </Show>
              <Show when={!composerNoHarnesses()}>
                <Composer
                  client={workspace.composerScope().client()}
                  dictationClient={daemon.getClient()}
                  hostId={workspace.composerScope().hostId()}
                  clientEpoch={workspace.composerScope().epoch()}
                  thread={workspace.presentedThread()}
                  threads={daemon.threads()}
                  locations={daemon.locations()}
                  unreadThreadIds={workspace.unreadThreadIds()}
                  workingThreadIds={workspace.workingThreadIds()}
                  waitingThreadIds={workspace.waitingThreadIds()}
                  connState={daemon.connState()}
                  hostOffline={composerOfflinePlaceholder()}
                  optimistic={core.optimistic}
                  promptPredictions={core.promptPredictions}
                  latestReply={composerReply()}
                  creating={composerCreating()}
                  held={workspace.stage.holding()}
                  upcoming={upcomingThread()}
                  draftScope={draftScope}
                  draftStore={workspace.newThread.drafts}
                  newThread={presentedDraft()}
                  harnessCatalog={workspace.composerScope().catalog()}
                  harnessCatalogLoaded={workspace.composerScope().catalogLoaded()}
                  harnessCatalogLoading={workspace.composerScope().catalogLoading()}
                  alternateAccounts={workspace.composerScope().alternateAccounts()}
                  profiles={workspace.composerScope().profiles()}
                  harnessPrefs={core.sidebar.state().providerPrefs}
                  onHarnessSwitched={(harnessId, pref) =>
                    core.sidebar.recordHarnessPref(harnessId, pref)
                  }
                  noHarnesses={composerNoHarnesses()}
                  onHeightChange={setComposerHeight}
                  centerAnchor={composerAnchor()}
                  handleRef={setComposer}
                  readSentPrompts={(id, index) => timeline()?.readSentPrompts(id, index) ?? null}
                  skillCache={core.skillCache}
                  onEngage={workspace.attention.markThreadRead}
                  dropZone={stageEl()}
                />
              </Show>
            </div>
          </div>
        </div>
      </div>
      <Show when={shell.layout.leftSidebarGliding()}>
        <div
          ref={ownedRef((el) => {
            shell.layout.refs.leftDivider(el);
            return () => shell.layout.refs.leftDivider(undefined);
          })}
          class={`${styles.glideDivider} ${styles.glideDividerLeft}`}
          data-glide-divider="left"
          aria-hidden="true"
        />
      </Show>
      <Show when={shell.layout.rightSidebarGliding()}>
        <div
          ref={ownedRef((el) => {
            shell.layout.refs.rightDivider(el);
            return () => shell.layout.refs.rightDivider(undefined);
          })}
          class={`${styles.glideDivider} ${styles.glideDividerRight}`}
          data-glide-divider="right"
          aria-hidden="true"
        />
      </Show>
    </main>
  );
}
