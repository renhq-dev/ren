import { createMemo, Show, untrack, type JSX } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { TopBar as TopBarSlots } from "../../lib/shell/layout";
import { glassSheen } from "../../lib/motion/glassSheen";
import { createEnterPhase, createPresence, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { chromeDragRegion } from "../../lib/platform/platform";
import { bindWheelPassthrough } from "../../lib/platform/wheelPassthrough";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import { resolveStageBackTarget, type ReturnTarget } from "../../lib/threads/returnTarget";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode, SidebarState } from "../../lib/sidebar/sidebar";
import type { RightSidebarState } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { ThreadTitleMenu } from "./ThreadTitleMenu";
import { LeftSidebarToggleButton, NewThreadButton, TerminalsButton } from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "../../App.module.css";
import chrome from "./TopChrome.module.css";

interface TopBarProps {
  bar: TopBarSlots | null;
  layout: ShellLayout;
  navigation: ThreadNavigation;
  rightSidebar: RightSidebarState;
  held: boolean;
  afterSwitch: (run: () => void) => void;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread?: (threadId: string, handOff?: boolean) => void;
  onPeekThread?: (threadId: string) => void;
  onOpenGit: (tab: GitTab, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenSetup?: ((returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void) | undefined;
  newThreadOpen: boolean;
  hasDraft?: boolean;
  hasRightSidebarContent: boolean;
  harnessBlocked?: boolean;
  thread: RenAgent | null;
  pendingThread?: RenAgent | null;
  isSubagent: boolean;
  parentTitle: string | null;
  hostLabel?: string | null;
  returnTarget: ReturnTarget | null;
  sidebarState: SidebarState;
  sameWorktreeThreads: readonly SidebarNode[];
  hasTerminals: boolean;
  updateDot?: "accent" | "warn" | null;
  notice?: JSX.Element;
  threadActions: ThreadActionHandlers;
  onFindInThread: (byKeyboard?: boolean) => void;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onWheelForward?: ((e: WheelEvent) => void) | null;
}

export function TopBar(props: TopBarProps) {
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const { layout, navigation, rightSidebar } = untrack(() => ({
    layout: props.layout,
    navigation: props.navigation,
    rightSidebar: props.rightSidebar,
  }));
  const showRightSidebarControl = createMemo(
    () =>
      props.hasRightSidebarContent ||
      (layout.rightSidebarDockable() && props.newThreadOpen && !props.harnessBlocked),
  );
  const draftDot = createMemo(() => !props.newThreadOpen && Boolean(props.hasDraft));
  const titlePending = () => !props.thread && Boolean(props.pendingThread);
  const afterSwitch = createMemo(() => props.afterSwitch);
  const stageBackTarget = createMemo(() =>
    resolveStageBackTarget({
      returnTarget: props.returnTarget,
      isSubagent: props.isSubagent,
      rightSidebarSlot: layout.rightSidebarSlot(),
    }),
  );
  const handleReturn = (target: ReturnTarget, handOff: boolean) => {
    navigation.selectThread(target.id);
    if (handOff) afterSwitch()(focusOpenedThread);
  };
  const newThreadBtn = createPresence(() => !props.newThreadOpen, PRESENCE_EXIT_MS);
  const newThreadBtnOpen = createEnterPhase({
    mounted: newThreadBtn.mounted,
    visible: newThreadBtn.visible,
    immediate: () => !newThreadBtn.animated(),
  });

  return (
    <Show when={props.bar}>
      {(bar) => (
        <header
          ref={(el) => bindWheelPassthrough(el, () => (chromeDrag ? props.onWheelForward : null))}
          class={styles.topBar}
          data-top-bar-header=""
          data-popover-clip-top=""
          data-tauri-drag-region={chromeDrag}
          data-lead={!layout.isMobile() && layout.leftSidebarOpen() ? undefined : ""}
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
                      class={props.newThreadOpen ? styles.barSlot : styles.barPair}
                      aria-hidden="true"
                    />
                  </>
                }
              >
                <div class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`} data-collapsed="">
                  <span ref={glassSheen} class={chrome.pillSurface} aria-hidden="true" />
                  <LeftSidebarToggleButton
                    layout={layout}
                    open={layout.leftSidebarVisible()}
                    updateDot={props.updateDot}
                  />
                  <Show when={newThreadBtn.mounted()}>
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
          <div class={styles.barTitle} inert={props.held || titlePending()}>
            <Show
              when={bar().title ? (props.thread ?? props.pendingThread) : null}
              fallback={props.notice}
            >
              {(thread) => (
                <ThreadTitleMenu
                  thread={thread()}
                  isSubagent={props.isSubagent}
                  parentTitle={props.parentTitle}
                  hostLabel={props.hostLabel}
                  returnTarget={stageBackTarget()}
                  onReturn={handleReturn}
                  sidebarState={props.sidebarState}
                  actions={props.threadActions}
                  onFindInThread={props.onFindInThread}
                  interactive={!titlePending()}
                  open={layout.barPopover() === "title"}
                  byKeyboard={layout.barPopoverByKeyboard()}
                  onOpenChange={(open, byKeyboard) =>
                    layout.setBarPopoverOpen(
                      "title",
                      open,
                      byKeyboard ? "none" : undefined,
                      byKeyboard,
                    )
                  }
                />
              )}
            </Show>
          </div>
          <div class={styles.barEnd}>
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
                <div class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`} data-collapsed="">
                  <span ref={glassSheen} class={chrome.pillSurface} aria-hidden="true" />
                  <TerminalsButton
                    hasTerminals={props.hasTerminals}
                    onOpen={props.onOpenTerminals}
                  />
                  <Show when={props.hasRightSidebarContent}>
                    <RightSidebarButton
                      layout={layout}
                      rightSidebar={rightSidebar}
                      held={props.held}
                      newThreadOpen={props.newThreadOpen}
                      onOpenSubagent={props.onOpenSubagent}
                      onSelectThread={props.onSelectThread}
                      onPeekThread={props.onPeekThread}
                      onOpenGit={props.onOpenGit}
                      onOpenFiles={props.onOpenFiles}
                      onOpenSetup={props.onOpenSetup}
                      thread={props.thread}
                      sameWorktreeThreads={props.sameWorktreeThreads}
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
