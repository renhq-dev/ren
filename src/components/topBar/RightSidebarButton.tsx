import { batch } from "solid-js";
import type { RenAgent } from "@ren/client";
import PanelRight from "lucide-solid/icons/panel-right";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { StageDetails } from "../../lib/threads/stageDetails";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import type { GitTab } from "../../lib/git/locationDiff";
import rows from "../ui/MenuRows.module.css";
import { TopBarPopover } from "./TopBarPopover";
import { RightSidebarContent } from "../rightSidebar/RightSidebarPanel";
import styles from "./RightSidebarButton.module.css";

interface RightSidebarButtonProps {
  layout: ShellLayout;
  navigation: ThreadNavigation;
  thread: RenAgent | null;
  details: StageDetails;
  held: boolean;
  newThreadOpen?: boolean;
  recentThreads: readonly SidebarNode[];
  sameWorktreeThreads: readonly SidebarNode[];
  onToggle?: (e: MouseEvent) => void;
  docked?: boolean;
  onOpenSubagent: (subagentId: string, returnFocusEl?: HTMLElement | null) => void;
  onOpenGit: (tab: GitTab, returnFocusEl?: HTMLElement | null) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null) => void;
}

export function RightSidebarButton(props: RightSidebarButtonProps) {
  let triggerEl: HTMLButtonElement | undefined;
  const open = () => props.layout.barPopover() === "rightSidebar";
  const expanded = () => (props.onToggle ? Boolean(props.docked) : open());
  const openDialog = (run: (returnFocusEl: HTMLElement | null) => void) =>
    batch(() => {
      run(triggerEl ?? null);
      props.layout.setBarPopoverOpen("rightSidebar", false);
    });

  return (
    <TopBarPopover
      open={open()}
      onOpenChange={(next) => props.layout.setBarPopoverOpen("rightSidebar", next)}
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
        recentThreads={props.recentThreads}
        sameWorktreeThreads={props.sameWorktreeThreads}
        onSelectThread={(id) => props.navigation.selectThread(id)}
        onOpenSubagent={(id) => openDialog((el) => props.onOpenSubagent(id, el))}
        onOpenGit={(git) => openDialog((el) => props.onOpenGit(git, el))}
        onOpenFiles={(path) => openDialog((el) => props.onOpenFiles(path, el))}
      />
    </TopBarPopover>
  );
}
