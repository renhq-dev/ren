import { batch, createMemo, Show } from "solid-js";
import type { RenAgent } from "@ren/client";
import PanelRight from "lucide-solid/icons/panel-right";
import { DRAFT_DETAILS_EMPTY } from "../../lib/threads/newThreadSidebar";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { StageDetails } from "../../lib/threads/stageDetails";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import type { GitTab } from "../../lib/git/locationDiff";
import rows from "../ui/MenuRows.module.css";
import { InlineEmpty } from "../ui/States";
import { TopBarPopover } from "./TopBarPopover";
import { RightSidebar } from "../rightSidebar/RightSidebar";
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

function RightSidebarPopover(
  props: RightSidebarButtonProps & { getTrigger: () => HTMLElement | null },
) {
  const { details } = props;
  const isDraft = () => Boolean(props.newThreadOpen) && !props.thread;
  const creating = () => !isDraft() && !props.thread && Boolean(details.draft());
  const recent = createMemo(() => {
    const draft = isDraft() ? details.draft() : null;
    return draft ? { project: draft.projectLabel, threads: props.recentThreads } : null;
  });
  const openDialog = (open: (returnFocusEl: HTMLElement | null) => void) =>
    batch(() => {
      open(props.getTrigger());
      props.layout.setBarPopoverOpen("rightSidebar", false);
    });

  return (
    <Show
      when={props.thread || details.draft()}
      fallback={<InlineEmpty class={styles.empty}>{DRAFT_DETAILS_EMPTY}</InlineEmpty>}
    >
      <RightSidebar
        class={`${rows.scroll} ${styles.content}`}
        thread={props.thread}
        host={details.host()}
        remote={details.remote()}
        view={details.view}
        activity={details.activity}
        held={props.held}
        sameWorktreeThreads={props.sameWorktreeThreads}
        worktreeBase={isDraft() ? (details.draft()?.worktreeBase ?? null) : null}
        pendingBranch={creating() ? (details.draft()?.worktreeBase?.value ?? null) : null}
        creating={creating()}
        recent={recent()}
        onSelectThread={(id) => props.navigation.selectThread(id)}
        onOpenSubagent={(id) => openDialog((el) => props.onOpenSubagent(id, el))}
        onOpenGit={(git) => openDialog((el) => props.onOpenGit(git, el))}
        onOpenFiles={(path) => openDialog((el) => props.onOpenFiles(path, el))}
      />
    </Show>
  );
}

export function RightSidebarButton(props: RightSidebarButtonProps) {
  let triggerEl: HTMLButtonElement | undefined;
  const open = () => props.layout.barPopover() === "rightSidebar";
  const expanded = () => (props.onToggle ? Boolean(props.docked) : open());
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
      <RightSidebarPopover {...props} getTrigger={() => triggerEl ?? null} />
    </TopBarPopover>
  );
}
