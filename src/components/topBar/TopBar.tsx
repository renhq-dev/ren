import type { JSX } from "@solidjs/web";
import { createMemo, Show, untrack } from "solid-js";
import type { HostInfo } from "../../lib/daemon/hostRef";
import type { RenAgent } from "@ren/client";
import type { TopBar as TopBarSlots } from "../../lib/shell/layout";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { createEnterPhase, createPresence, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { chromeDragRegion } from "../../lib/platform/platform";
import { wheelPassthroughRef } from "../../lib/platform/wheelPassthrough";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import { resolveStageBackTarget, type ReturnTarget } from "../../lib/threads/returnTarget";
import type { SidebarState } from "../../lib/sidebar/sidebar";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { ContextMeter } from "./ContextMeter";
import { ThreadTitleMenu } from "./ThreadTitleMenu";
import {
  createDesktopRightSidebarAvailability,
  LeftSidebarToggleButton,
  NewThreadButton,
  TerminalsButton,
  type TopBarControlProps,
} from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "../../App.module.css";
import chrome from "./TopChrome.module.css";

interface TopBarProps extends TopBarControlProps {
  bar: TopBarSlots | null;
  afterSwitch: (run: () => void) => void;
  pendingThread?: RenAgent | null;
  projectLabel?: string | null | undefined;
  isSubagent: boolean;
  parentTitle: string | null;
  host?: HostInfo | null;
  returnTarget: ReturnTarget | null;
  sidebarState: SidebarState;
  notice?: JSX.Element;
  threadActions: ThreadActionHandlers;
  onFindInThread: (byKeyboard?: boolean) => void;
  onWheelForward?: ((e: WheelEvent) => void) | null;
}

export function TopBar(props: TopBarProps) {
  const chromeDrag = chromeDragRegion(document.documentElement.dataset.shell);
  const { layout, navigation, rightSidebar } = untrack(() => ({
    layout: props.layout,
    navigation: props.navigation,
    rightSidebar: props.rightSidebar,
  }));
  const showRightSidebarControl = createDesktopRightSidebarAvailability(props);
  const draftDot = createMemo(() => !props.newThreadOpen && Boolean(props.hasDraft));
  const titlePending = () => !props.thread && Boolean(props.pendingThread);
  const afterSwitch = createMemo(() => props.afterSwitch);
  const undockedBackTarget = createMemo(() =>
    resolveStageBackTarget({
      returnTarget: props.returnTarget,
      isSubagent: props.isSubagent,
      rightSidebarSlot: false,
    }),
  );
  const stageBackTarget = createMemo(() =>
    resolveStageBackTarget({
      returnTarget: props.returnTarget,
      isSubagent: props.isSubagent,
      rightSidebarSlot: layout.rightSidebarSlot(),
    }),
  );
  const exitingBackTarget = createMemo(() =>
    !stageBackTarget() && layout.rightSidebarGliding() ? undockedBackTarget() : null,
  );
  const visibleBackTarget = createMemo(() => stageBackTarget() ?? exitingBackTarget());
  const backExiting = createMemo(() => !stageBackTarget() && Boolean(exitingBackTarget()));
  const mobileBackActive = createMemo(
    () => layout.isMobile() && Boolean(props.bar?.title) && Boolean(stageBackTarget()),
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
          ref={wheelPassthroughRef(() => (chromeDrag || bar().title ? props.onWheelForward : null))}
          class={styles.topBar}
          data-top-bar-header=""
          data-popover-clip-top=""
          data-tauri-drag-region={chromeDrag}
          data-lead={!layout.isMobile() && layout.leftSidebarOpen() ? undefined : ""}
          data-start={bar().start ? "" : undefined}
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
                      class={props.newThreadOpen ? styles.barSlot : styles.barPair}
                      aria-hidden="true"
                    />
                  </>
                }
              >
                <div
                  class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`}
                  data-collapsed={bar().title ? undefined : ""}
                >
                  <span ref={glassSheenRef()} class={chrome.pillSurface} aria-hidden="true" />
                  <LeftSidebarToggleButton
                    layout={layout}
                    open={layout.leftSidebarVisible()}
                    updateDot={props.updateDot}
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
            data-top-bar-edge={bar().title ? "start" : undefined}
            inert={props.held || titlePending()}
          >
            <Show
              when={bar().title ? (props.thread ?? props.pendingThread) : null}
              fallback={props.notice}
            >
              {(thread) => (
                <ThreadTitleMenu
                  thread={thread()}
                  projectLabel={props.projectLabel}
                  isSubagent={props.isSubagent}
                  parentTitle={props.parentTitle}
                  host={props.host}
                  returnTarget={visibleBackTarget()}
                  backExiting={backExiting()}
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
            <Show when={props.thread?.id} keyed>
              {(_id) => (
                <div class={styles.barContext} data-top-bar-edge="end">
                  <ContextMeter
                    lastUsage={props.thread?.lastUsage}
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
                  <span ref={glassSheenRef()} class={chrome.pillSurface} aria-hidden="true" />
                  <TerminalsButton
                    hasTerminals={props.hasTerminals}
                    onOpen={props.onOpenTerminals}
                  />
                  <Show when={props.hasRightSidebarContent}>
                    <RightSidebarButton
                      layout={layout}
                      rightSidebar={rightSidebar}
                      held={props.held}
                      actions={props.actions}
                      thread={props.thread}
                      sameWorktreeThreads={props.sameWorktreeThreads}
                    />
                  </Show>
                </div>
              </Show>
            </Show>
          </div>
          <Show when={bar().title && !layout.isMobile()}>
            <span
              ref={glassSheenRef({ rail: "horizontal" })}
              class={styles.headerRailGlint}
              aria-hidden="true"
            >
              <span class={styles.headerRailGlintBeam} />
            </span>
          </Show>
        </header>
      )}
    </Show>
  );
}
