import { createEffect, createMemo, Show, type JSX } from "solid-js";
import type { RenAgent } from "@ren/client";
import Search from "lucide-solid/icons/search";
import { glassSheen } from "../../lib/motion/glassSheen";
import type { ChromeSide } from "../../lib/shell/paneGlide";
import type { ReturnTarget } from "../../lib/threads/returnTarget";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { StageDetails } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import { Button } from "../ui/Button";
import { LeftSidebarToggleButton, NewThreadButton, ReturnToThreadButton } from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import { UtilityButtons } from "./UtilityButtons";
import styles from "./TopChrome.module.css";

interface TopChromeProps {
  layout: ShellLayout;
  navigation: ThreadNavigation;
  details: StageDetails;
  held: boolean;
  afterSwitch: (run: () => void) => void;
  onOpenSubagent: (subagentId: string) => void;
  onOpenGit: (tab: GitTab, returnFocusEl?: HTMLElement | null) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null) => void;
  newThreadOpen: boolean;
  hasRightSidebarContent: boolean;
  thread: RenAgent | null;
  returnTarget?: ReturnTarget | null;
  sameWorktreeThreads: readonly SidebarNode[];
  recentThreads: readonly SidebarNode[];
  hasTerminals: boolean;
  updateDot?: "accent" | "warn" | null;
  onOpenQuickSwitcher: () => void;
  onOpenTerminals: (returnFocusEl: HTMLElement) => void;
  onOpenSettings: (returnFocusEl: HTMLElement) => void;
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
  const { layout, navigation, details } = props;
  const leftCollapsed = createMemo(() => !layout.leftSidebarOpen());
  const rightCollapsed = createMemo(() => !layout.rightSidebarSlot());
  const solo = createMemo(() => leftCollapsed() && props.newThreadOpen);
  const rightHidden = createMemo(
    () => rightCollapsed() && !props.hasRightSidebarContent && !layout.rightSidebarDockable(),
  );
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
        <Button
          icon
          size="lg"
          onClick={() => props.onOpenQuickSwitcher()}
          aria-label="Open quick switcher"
          data-tooltip="Quick switcher"
        >
          <Search size={20} strokeWidth={1.75} />
        </Button>
        <NewThreadButton navigation={navigation} class={styles.soloHidden} inert={solo()} />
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
        <UtilityButtons
          hasTerminals={props.hasTerminals}
          onOpenTerminals={props.onOpenTerminals}
          onOpenSettings={props.onOpenSettings}
        />
      </Unit>
      <Unit
        class={styles.rightSidebarToggle}
        side="right"
        collapsed={rightCollapsed()}
        hidden={rightHidden()}
      >
        <RightSidebarButton
          layout={layout}
          navigation={navigation}
          details={details}
          held={props.held}
          newThreadOpen={props.newThreadOpen}
          onOpenSubagent={props.onOpenSubagent}
          onOpenGit={props.onOpenGit}
          onOpenFiles={props.onOpenFiles}
          thread={props.thread}
          sameWorktreeThreads={props.sameWorktreeThreads}
          recentThreads={props.recentThreads}
          docked={layout.rightSidebarSlot()}
          onToggle={toggleDock()}
        />
      </Unit>
    </div>
  );
}
