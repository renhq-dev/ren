import { useShell } from "../../lib/shell/shellContext";
import type { JSX } from "@solidjs/web";
import { createMemo, Show } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { createEnterPhase, createPresence, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { chromeDragRegion } from "../../lib/platform/platform";
import { wheelPassthroughRef } from "../../lib/platform/wheelPassthrough";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import { resolveStageBackTarget, type ReturnTarget } from "../../lib/threads/returnTarget";
import { ContextMeter } from "./ContextMeter";
import { ThreadTitleMenu } from "./ThreadTitleMenu";
import {
  useDesktopRightSidebarAvailability,
  HistoryNavButtons,
  LeftSidebarToggleButton,
  NewThreadButton,
  TerminalsButton,
} from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "../../App.module.css";
import chrome from "./TopChrome.module.css";

interface TopBarProps {
  pendingThread: Thread | null;
  parentTitle: string | null;
  notice?: JSX.Element;
  onWheelForward?: ((e: WheelEvent) => void) | null;
}

export function TopBar(props: TopBarProps) {
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const shell = useShell();
  const { layout, workspace } = shell;
  const { navigation, rightSidebar } = workspace;
  const showRightSidebarControl = useDesktopRightSidebarAvailability();
  const draftDot = createMemo(
    () => !workspace.draftPresented() && workspace.newThread.hasContent(),
  );
  const titlePending = () => !workspace.presentedReadyThread() && Boolean(props.pendingThread);
  const undockedBackTarget = createMemo(() =>
    resolveStageBackTarget({
      returnTarget: workspace.presentedReturnTarget(),
      isSubagent: Boolean(workspace.presentedNode()?.parentId),
      rightSidebarSlot: false,
      isMobile: layout.isMobile(),
    }),
  );
  const stageBackTarget = createMemo(() =>
    resolveStageBackTarget({
      returnTarget: workspace.presentedReturnTarget(),
      isSubagent: Boolean(workspace.presentedNode()?.parentId),
      rightSidebarSlot: layout.rightSidebarSlot(),
      isMobile: layout.isMobile(),
    }),
  );
  const exitingBackTarget = createMemo(() =>
    !stageBackTarget() && layout.rightSidebarGliding() ? undockedBackTarget() : null,
  );
  const visibleBackTarget = createMemo(() => stageBackTarget() ?? exitingBackTarget());
  const backExiting = createMemo(() => !stageBackTarget() && Boolean(exitingBackTarget()));
  const mobileBackActive = createMemo(
    () => layout.isMobile() && Boolean(shell.topBar()?.title) && Boolean(stageBackTarget()),
  );
  const handleReturn = (target: ReturnTarget, handOff: boolean) => {
    navigation.selectThread(target.id);
    if (handOff) workspace.stage.afterSwitch(focusOpenedThread);
  };
  const handleOpenParent = (parentId: string, handOff: boolean) => {
    navigation.selectThread(parentId);
    if (handOff) workspace.stage.afterSwitch(focusOpenedThread);
  };
  const handleHistoryBack = (byKeyboard: boolean) => {
    if (navigation.goBack() && byKeyboard) workspace.stage.afterSwitch(() => focusOpenedThread());
  };
  const handleHistoryForward = (byKeyboard: boolean) => {
    if (navigation.goForward() && byKeyboard)
      workspace.stage.afterSwitch(() => focusOpenedThread());
  };
  const renderTitleMenu = (
    thread: () => Thread,
    track: () => boolean,
    inert: () => boolean = () => false,
  ) => (
    <ThreadTitleMenu
      thread={thread()}
      projectLabel={workspace.presentedProjectLabel()}
      isSubagent={Boolean(workspace.presentedNode()?.parentId)}
      parentId={workspace.presentedNode()?.parentId ?? null}
      parentTitle={props.parentTitle}
      isMobile={layout.isMobile()}
      returnTarget={visibleBackTarget()}
      backExiting={backExiting()}
      onReturn={handleReturn}
      onOpenParent={!layout.isMobile() ? handleOpenParent : undefined}
      sidebarState={workspace.newThread.effectiveSidebarState()}
      actions={workspace.threadActions}
      onFindInThread={shell.findInThread}
      interactive={!titlePending()}
      inert={inert()}
      track={track()}
      open={layout.barPopover() === "title"}
      byKeyboard={layout.barPopoverByKeyboard()}
      onOpenChange={(open, byKeyboard) =>
        layout.setBarPopoverOpen("title", open, byKeyboard ? "none" : undefined, byKeyboard)
      }
    />
  );
  const newThreadBtn = createPresence(() => !workspace.draftPresented(), PRESENCE_EXIT_MS);
  const newThreadBtnOpen = createEnterPhase({
    mounted: newThreadBtn.mounted,
    visible: newThreadBtn.visible,
    immediate: () => !newThreadBtn.animated(),
  });

  return (
    <Show when={shell.topBar()}>
      {(bar) => (
        <header
          ref={wheelPassthroughRef(() => (chromeDrag || bar().title ? props.onWheelForward : null))}
          class={styles.topBar}
          data-top-bar-header=""
          data-popover-clip-top=""
          data-tauri-drag-region={chromeDrag}
          data-lead={!layout.isMobile() && layout.leftSidebarOpen() ? undefined : ""}
          data-start={bar().start ? "" : undefined}
          data-history={bar().history ? "" : undefined}
          data-title={bar().title ? "" : undefined}
          data-end={bar().end ? "" : undefined}
        >
          <div class={styles.barStart}>
            <Show when={!layout.leftSidebarVisible()}>
              <Show
                when={layout.isMobile()}
                fallback={
                  <>
                    <span class={styles.barSlot} aria-hidden="true" />
                    <span
                      class={workspace.draftPresented() ? styles.barSlot : styles.barPair}
                      aria-hidden="true"
                    />
                  </>
                }
              >
                <div
                  class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`}
                  data-collapsed={bar().title ? undefined : ""}
                >
                  <span class={chrome.pillSurface} aria-hidden="true">
                    <span ref={glassSheenRef()} class={chrome.pillRim} />
                  </span>
                  <LeftSidebarToggleButton
                    layout={layout}
                    open={layout.leftSidebarVisible()}
                    updateDot={shell.updates.collapsedUpdateDot()}
                  />
                  <Show when={newThreadBtn.mounted() && !mobileBackActive()}>
                    <span
                      class={chrome.mobileSlot}
                      data-state={newThreadBtnOpen() ? "open" : "closed"}
                      inert={newThreadBtn.exiting()}
                    >
                      <NewThreadButton navigation={navigation} hasDraft={draftDot()} />
                    </span>
                  </Show>
                </div>
              </Show>
            </Show>
          </div>
          <div
            class={styles.barTitle}
            data-top-bar-edge={bar().title || bar().history ? "start" : undefined}
            inert={workspace.stage.holding() || (!bar().history && titlePending())}
          >
            <Show
              when={bar().history}
              fallback={
                <Show
                  when={
                    bar().title ? (workspace.presentedReadyThread() ?? props.pendingThread) : null
                  }
                  fallback={props.notice}
                >
                  {(thread) => renderTitleMenu(thread, () => bar().title)}
                </Show>
              }
            >
              <div class={styles.barTitleTrack} data-top-bar-edge-track="">
                <HistoryNavButtons
                  backTarget={navigation.backTarget()}
                  forwardTarget={navigation.forwardTarget()}
                  currentThreadId={
                    workspace.draftPresented()
                      ? null
                      : ((workspace.presentedReadyThread() ?? props.pendingThread)?.id ?? null)
                  }
                  onBack={handleHistoryBack}
                  onForward={handleHistoryForward}
                  class={styles.barHistory}
                  buttonClass={styles.barHistoryButton}
                />
                <Show
                  when={
                    bar().title ? (workspace.presentedReadyThread() ?? props.pendingThread) : null
                  }
                >
                  {(thread) => renderTitleMenu(thread, () => false, titlePending)}
                </Show>
              </div>
            </Show>
          </div>
          <div class={styles.barEnd}>
            <Show when={workspace.presentedReadyThread()?.id} keyed>
              {(_id) => (
                <div class={styles.barContext} data-top-bar-edge="end">
                  <ContextMeter
                    lastUsage={workspace.presentedReadyThread()?.lastUsage}
                    open={layout.barPopover() === "context"}
                    motion={layout.barPopoverMotion()}
                    byKeyboard={layout.barPopoverByKeyboard()}
                    onOpenChange={(open, byKeyboard) =>
                      layout.setBarPopoverOpen(
                        "context",
                        open,
                        byKeyboard ? "none" : undefined,
                        byKeyboard,
                      )
                    }
                  />
                </div>
              )}
            </Show>
            <Show when={bar().end}>
              <Show
                when={layout.isMobile()}
                fallback={
                  <>
                    <span class={styles.barSlot} aria-hidden="true" />
                    <Show when={showRightSidebarControl()}>
                      <span class={styles.barSlot} aria-hidden="true" />
                    </Show>
                  </>
                }
              >
                <div
                  class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`}
                  data-collapsed={bar().title ? undefined : ""}
                >
                  <span class={chrome.pillSurface} aria-hidden="true">
                    <span ref={glassSheenRef()} class={chrome.pillRim} />
                  </span>
                  <TerminalsButton
                    hasTerminals={shell.threadDialogs.terminals.hasTerminals()}
                    onOpen={shell.onOpenTerminals}
                  />
                  <Show when={workspace.hasRightSidebarContent()}>
                    <RightSidebarButton
                      layout={layout}
                      rightSidebar={rightSidebar}
                      held={workspace.stage.holding()}
                      actions={shell.rightSidebarActions}
                      thread={workspace.presentedReadyThread()}
                      sameWorktreeThreads={workspace.sameWorktreeThreads()}
                    />
                  </Show>
                </div>
              </Show>
            </Show>
          </div>
        </header>
      )}
    </Show>
  );
}
