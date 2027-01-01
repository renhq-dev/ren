import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, untrack } from "solid-js";
import { glassSheen } from "../../lib/motion/glassSheen";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { ChromeSide } from "../../lib/shell/paneGlide";
import {
  createDesktopRightSidebarAvailability,
  LeftSidebarToggleButton,
  NewThreadButton,
  QuickSwitcherButton,
  TerminalsButton,
  type TopBarControlProps,
} from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "./TopChrome.module.css";

interface TopChromeProps extends TopBarControlProps {
  layout: TopBarControlProps["layout"] &
    Pick<ShellLayout, "leftSidebarPresent" | "toggleRightSidebar"> & {
      refs: Pick<ShellLayout["refs"], "chrome">;
    };
  onOpenQuickSwitcher: (byKeyboard: boolean) => void;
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
  let surface: HTMLSpanElement | undefined;
  createEffect(
    () => props.collapsed,
    (collapsed) => {
      return collapsed && surface ? glassSheen(surface) : undefined;
    },
  );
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
          surface = el;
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
  const canShowRightControl = createDesktopRightSidebarAvailability(props);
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
          actions={props.actions}
          thread={props.thread}
          sameWorktreeThreads={props.sameWorktreeThreads}
          docked={layout.rightSidebarSlot()}
          onToggle={toggleDock()}
        />
      </Unit>
    </div>
  );
}
