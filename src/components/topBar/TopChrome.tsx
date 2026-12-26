import { createEffect, createMemo, untrack, type JSX } from "solid-js";
import type { RenAgent } from "@ren/client";
import { glassSheen } from "../../lib/motion/glassSheen";
import type { ChromeSide } from "../../lib/shell/paneGlide";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { RightSidebarState } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import {
  LeftSidebarToggleButton,
  NewThreadButton,
  QuickSwitcherButton,
  TerminalsButton,
} from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "./TopChrome.module.css";

interface TopChromeProps {
  layout: ShellLayout;
  navigation: ThreadNavigation;
  rightSidebar: RightSidebarState;
  held: boolean;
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
  sameWorktreeThreads: readonly SidebarNode[];
  hasTerminals: boolean;
  updateDot?: "accent" | "warn" | null;
  onOpenQuickSwitcher: () => void;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onClick: (e: MouseEvent) => void;
}

interface UnitProps {
  class: string | undefined;
  side: ChromeSide;
  collapsed: boolean;
  solo?: boolean;
  alone?: boolean;
  hidden?: boolean;
  children: JSX.Element;
}

function Unit(props: UnitProps) {
  return (
    <div
      class={`${styles.unit} ${styles.glass} ${props.class ?? ""} ${props.collapsed ? styles.frosted : styles.vibrant}`}
      data-chrome-side={props.side}
      data-collapsed={props.collapsed ? "" : undefined}
      data-solo={props.solo ? "" : undefined}
      data-alone={props.alone ? "" : undefined}
      hidden={props.hidden}
    >
      <span
        ref={(el) => {
          createEffect(() => {
            if (props.collapsed) glassSheen(el);
          });
        }}
        class={styles.pillSurface}
        aria-hidden="true"
      />
      {props.children}
    </div>
  );
}

export function TopChrome(props: TopChromeProps) {
  const { layout, navigation, rightSidebar } = untrack(() => ({
    layout: props.layout,
    navigation: props.navigation,
    rightSidebar: props.rightSidebar,
  }));
  const leftCollapsed = createMemo(() => !layout.leftSidebarOpen());
  const rightCollapsed = createMemo(() => !layout.rightSidebarSlot());
  const solo = createMemo(() => leftCollapsed() && props.newThreadOpen);
  const draftDot = createMemo(() => !props.newThreadOpen && Boolean(props.hasDraft));
  const canShowRightControl = createMemo(
    () =>
      props.hasRightSidebarContent ||
      (layout.rightSidebarDockable() && props.newThreadOpen && !props.harnessBlocked),
  );
  const rightHidden = createMemo(() => rightCollapsed() && !canShowRightControl());
  const toggleDock = createMemo(() =>
    layout.rightSidebarDockable() ? layout.toggleRightSidebar : undefined,
  );

  const collapsedUpdateDot = createMemo(() =>
    !layout.leftSidebarPresent() ? (props.updateDot ?? null) : null,
  );

  return (
    <div ref={layout.refs.chrome} class={styles.layer} onClick={(e) => props.onClick(e)}>
      <Unit class={styles.leftSidebarToggle} side="left" collapsed={leftCollapsed()}>
        <LeftSidebarToggleButton
          layout={layout}
          open={!leftCollapsed()}
          updateDot={collapsedUpdateDot()}
        />
      </Unit>
      <Unit class={styles.leftTools} side="left" collapsed={leftCollapsed()} solo={solo()}>
        <QuickSwitcherButton onOpen={props.onOpenQuickSwitcher} />
        <NewThreadButton
          navigation={navigation}
          hasDraft={draftDot()}
          class={styles.soloHidden}
          inert={solo()}
        />
      </Unit>
      <Unit
        class={styles.rightTools}
        side="right"
        collapsed={rightCollapsed()}
        alone={rightHidden()}
      >
        <TerminalsButton hasTerminals={props.hasTerminals} onOpen={props.onOpenTerminals} />
      </Unit>
      <Unit
        class={styles.rightSidebarToggle}
        side="right"
        collapsed={rightCollapsed()}
        hidden={rightHidden()}
      >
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
          docked={layout.rightSidebarSlot()}
          onToggle={toggleDock()}
        />
      </Unit>
    </div>
  );
}
