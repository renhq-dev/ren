import { useShell } from "../../lib/shell/shellContext";
import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { ownedRef } from "../../lib/ownedRef";
import type { ChromeSide } from "../../lib/shell/paneGlide";
import {
  useDesktopRightSidebarAvailability,
  LeftSidebarToggleButton,
  NewThreadButton,
  QuickSwitcherButton,
  TerminalsButton,
} from "./topBarControls";
import { RightSidebarButton } from "./RightSidebarButton";
import styles from "./TopChrome.module.css";

interface UnitProps {
  ref?: ((el: HTMLDivElement) => void) | undefined;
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
      ref={props.ref}
      class={`${styles.unit} ${styles.glass} ${props.class ?? ""} ${props.collapsed ? styles.frosted : styles.vibrant}`}
      data-chrome-side={props.side}
      data-collapsed={props.collapsed ? "" : undefined}
      data-solo={props.solo ? "" : undefined}
      data-alone={props.alone ? "" : undefined}
      hidden={props.hidden}
    >
      <span class={styles.pillSurface} aria-hidden="true">
        <span ref={glassSheenRef({ enabled: () => props.collapsed })} class={styles.pillRim} />
      </span>
      {props.children}
    </div>
  );
}

export function TopChrome() {
  const shell = useShell();
  const { layout, workspace } = shell;
  const { navigation, rightSidebar } = workspace;
  const leftCollapsed = createMemo(() => !layout.leftSidebarOpen());
  const rightCollapsed = createMemo(() => !layout.rightSidebarSlot());
  const solo = createMemo(() => leftCollapsed() && workspace.draftPresented());
  const draftDot = createMemo(
    () => !workspace.draftPresented() && workspace.newThread.hasContent(),
  );
  const canShowRightControl = useDesktopRightSidebarAvailability();
  const rightHidden = createMemo(() => rightCollapsed() && !canShowRightControl());
  const toggleDock = createMemo(() =>
    layout.rightSidebarDockable() ? layout.toggleRightSidebar : undefined,
  );

  const collapsedUpdateDot = createMemo(() =>
    !layout.leftSidebarPresent() ? (shell.updates.collapsedUpdateDot() ?? null) : null,
  );

  return (
    <div
      ref={ownedRef((el) => {
        layout.refs.chrome(el);
        return () => layout.refs.chrome(undefined, el);
      })}
      class={styles.layer}
      onClick={shell.onContentClick}
    >
      <Unit class={styles.leftSidebarToggle} side="left" collapsed={leftCollapsed()}>
        <LeftSidebarToggleButton
          layout={layout}
          open={!leftCollapsed()}
          updateDot={collapsedUpdateDot()}
        />
      </Unit>
      <Unit
        ref={ownedRef((el) => {
          layout.refs.leftTools(el);
          return () => layout.refs.leftTools(undefined, el);
        })}
        class={styles.leftTools}
        side="left"
        collapsed={leftCollapsed()}
        solo={solo()}
      >
        <QuickSwitcherButton onOpen={shell.openQuickSwitcher} />
        <NewThreadButton
          navigation={navigation}
          hasDraft={draftDot()}
          class={styles.soloHidden}
          inert={solo()}
        />
      </Unit>
      <Unit
        ref={ownedRef((el) => {
          layout.refs.rightTools(el);
          return () => layout.refs.rightTools(undefined, el);
        })}
        class={styles.rightTools}
        side="right"
        collapsed={rightCollapsed()}
        alone={rightHidden()}
      >
        <TerminalsButton
          hasTerminals={shell.threadDialogs.terminals.hasTerminals()}
          onOpen={shell.onOpenTerminals}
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
          rightSidebar={rightSidebar}
          held={workspace.stage.holding()}
          actions={shell.rightSidebarActions}
          thread={workspace.presentedReadyThread()}
          sameWorktreeThreads={workspace.sameWorktreeThreads()}
          docked={layout.rightSidebarSlot()}
          onToggle={toggleDock()}
        />
      </Unit>
    </div>
  );
}
