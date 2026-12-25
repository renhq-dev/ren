import { createEffect, createMemo, Show, untrack, type JSX } from "solid-js";
import type { RenAgent } from "@ren/client";
import { glassSheen } from "../../lib/motion/glassSheen";
import type { ChromeSide } from "../../lib/shell/paneGlide";
import type { ReturnTarget } from "../../lib/threads/returnTarget";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { StageDetails } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import {
  LeftSidebarToggleButton,
  NewThreadButton,
  QuickSwitcherButton,
  ReturnToThreadButton,
  TerminalsButton,
} from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "./TopChrome.module.css";

interface TopChromeProps {
  layout: ShellLayout;
  navigation: ThreadNavigation;
  details: StageDetails;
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
  newThreadOpen: boolean;
  hasDraft?: boolean;
  hasRightSidebarContent: boolean;
  thread: RenAgent | null;
  returnTarget?: ReturnTarget | null;
  sameWorktreeThreads: readonly SidebarNode[];
  hasTerminals: boolean;
  updateDot?: "accent" | "warn" | null;
  onOpenQuickSwitcher: () => void;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onClick: (e: MouseEvent) => void;
}

interface UnitProps {
  class: string;
  side: ChromeSide;
  collapsed: boolean;
  docked?: boolean;
  solo?: boolean;
  alone?: boolean;
  hidden?: boolean;
  children: JSX.Element;
}

function Unit(props: UnitProps) {
  return (
    <div
      ref={(el) => {
        createEffect(() => {
          if (props.collapsed) glassSheen(el);
        });
      }}
      class={`${styles.unit} ${styles.glass} ${props.class} ${props.collapsed ? styles.frosted : styles.vibrant}`}
      data-chrome-side={props.side}
      data-collapsed={props.collapsed ? "" : undefined}
      data-docked={props.docked ? "" : undefined}
      data-solo={props.solo ? "" : undefined}
      data-alone={props.alone ? "" : undefined}
      hidden={props.hidden}
    >
      {props.children}
    </div>
  );
}

export function TopChrome(props: TopChromeProps) {
  const { layout, navigation, details } = untrack(() => ({
    layout: props.layout,
    navigation: props.navigation,
    details: props.details,
  }));
  const leftCollapsed = createMemo(() => !layout.leftSidebarOpen());
  const rightCollapsed = createMemo(() => !layout.rightSidebarSlot());
  const solo = createMemo(() => leftCollapsed() && props.newThreadOpen);
  const draftDot = createMemo(() => !props.newThreadOpen && Boolean(props.hasDraft));
  const rightHidden = createMemo(() => rightCollapsed() && !props.hasRightSidebarContent);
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
      <Show when={props.returnTarget}>
        {(target) => (
          <Unit
            class={styles.returnButton}
            side="right"
            collapsed={true}
            docked={!rightCollapsed()}
            alone={rightHidden()}
          >
            <ReturnToThreadButton
              navigation={navigation}
              target={target()}
              afterSwitch={props.afterSwitch}
            />
          </Unit>
        )}
      </Show>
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
          details={details}
          held={props.held}
          newThreadOpen={props.newThreadOpen}
          onOpenSubagent={props.onOpenSubagent}
          onSelectThread={props.onSelectThread}
          onPeekThread={props.onPeekThread}
          onOpenGit={props.onOpenGit}
          onOpenFiles={props.onOpenFiles}
          thread={props.thread}
          sameWorktreeThreads={props.sameWorktreeThreads}
          docked={layout.rightSidebarSlot()}
          onToggle={toggleDock()}
        />
      </Unit>
    </div>
  );
}
