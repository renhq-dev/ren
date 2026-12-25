import { batch, createMemo } from "solid-js";
import type { RenAgent } from "@ren/client";
import PanelRight from "lucide-solid/icons/panel-right";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { StageDetails } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import rows from "../ui/MenuRows.module.css";
import { TopBarPopover } from "./TopBarPopover";
import { RightSidebarContent } from "../rightSidebar/RightSidebarPanel";
import styles from "./RightSidebarButton.module.css";

interface RightSidebarButtonProps {
  layout: ShellLayout;
  thread: RenAgent | null;
  details: StageDetails;
  held: boolean;
  newThreadOpen?: boolean;
  sameWorktreeThreads: readonly SidebarNode[];
  onToggle?: (e: MouseEvent) => void;
  docked?: boolean;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
  ) => void;
  onOpenGit: (tab: GitTab, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
}

const POPOVER_INITIAL_FOCUS = [FIRST_MENU_ITEM, '[role="dialog"][tabindex="-1"]'] as const;

export function RightSidebarButton(props: RightSidebarButtonProps) {
  let triggerEl: HTMLButtonElement | undefined;
  const open = () => props.layout.barPopover() === "rightSidebar";
  const expanded = () => (props.onToggle ? Boolean(props.docked) : open());
  const closePopover = () => props.layout.setBarPopoverOpen("rightSidebar", false);
  const openedByKeyboard = createMemo(() => Boolean(props.layout.barPopoverByKeyboard?.()));
  const initialFocus = createMemo(() => (openedByKeyboard() ? POPOVER_INITIAL_FOCUS : undefined));
  const returnFocus = () => {
    const origin = props.layout.barPopoverReturnFocus?.();
    return origin?.isConnected ? origin : triggerEl;
  };

  return (
    <TopBarPopover
      open={open()}
      motion={props.layout.barPopoverMotion?.()}
      byKeyboard={openedByKeyboard()}
      initialFocus={initialFocus()}
      returnFocus={returnFocus}
      onOpenChange={(next, byKeyboard) =>
        props.layout.setBarPopoverOpen(
          "rightSidebar",
          next,
          byKeyboard ? "none" : undefined,
          byKeyboard,
          next && byKeyboard ? (triggerEl ?? null) : null,
        )
      }
      onTriggerClick={props.onToggle}
      expanded={props.onToggle ? Boolean(props.docked) : undefined}
      align="right"
      label="Right sidebar"
      triggerLabel={expanded() ? "Close right sidebar" : "Open right sidebar"}
      triggerTooltip="Toggle right sidebar"
      triggerIcon
      triggerFocusKey="right-sidebar"
      triggerRef={(el) => (triggerEl = el)}
      trigger={<PanelRight size={20} strokeWidth={1.75} />}
    >
      <RightSidebarContent
        class={`${rows.scroll} ${styles.content}`}
        thread={props.thread}
        details={props.details}
        held={props.held}
        newThreadOpen={props.newThreadOpen}
        sameWorktreeThreads={props.sameWorktreeThreads}
        onOpenSubagent={(id, _row, byKeyboard) =>
          batch(() => {
            if (byKeyboard) props.onOpenSubagent(id, triggerEl ?? null, true);
            else props.onOpenSubagent(id, triggerEl ?? null);
            closePopover();
          })
        }
        onOpenGit={(git, byKeyboard) =>
          batch(() => {
            if (byKeyboard) props.onOpenGit(git, triggerEl ?? null, true);
            else props.onOpenGit(git, triggerEl ?? null);
            closePopover();
          })
        }
        onOpenFiles={(path, byKeyboard) =>
          batch(() => {
            if (byKeyboard) props.onOpenFiles(path, triggerEl ?? null, true);
            else props.onOpenFiles(path, triggerEl ?? null);
            closePopover();
          })
        }
      />
    </TopBarPopover>
  );
}
