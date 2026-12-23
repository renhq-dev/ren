import { createMemo, Show } from "solid-js";
import type { RenAgent } from "@ren/client";
import { DRAFT_DETAILS_EMPTY } from "../../lib/threads/newThreadSidebar";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { StageDetails } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import { chromeDragRegion } from "../../lib/platform/platform";
import { InlineEmpty } from "../ui/States";
import { RightSidebar } from "./RightSidebar";
import styles from "./RightSidebarPanel.module.css";

interface RightSidebarPanelProps {
  ref?: (el: HTMLElement) => void;
  thread: RenAgent | null;
  details: StageDetails;
  held: boolean;
  newThreadOpen: boolean;
  recentThreads: readonly SidebarNode[];
  sameWorktreeThreads: readonly SidebarNode[];
  onSelectThread: (threadId: string) => void;
  onOpenSubagent: (subagentId: string) => void;
  onOpenGit: (tab: GitTab) => void;
  onOpenFiles: (path: string) => void;
  glide: "in" | "out" | undefined;
  onClick: (e: MouseEvent) => void;
}

export function RightSidebarPanel(props: RightSidebarPanelProps) {
  const { details } = props;
  const isDraft = () => props.newThreadOpen && !props.thread;
  const creating = () => !isDraft() && !props.thread && Boolean(details.draft());
  const recent = createMemo(() => {
    const draft = isDraft() ? details.draft() : null;
    return draft ? { project: draft.projectLabel, threads: props.recentThreads } : null;
  });

  return (
    <aside
      ref={props.ref}
      class={styles.panel}
      data-glide={props.glide}
      aria-label="Details"
      onClick={(e) => props.onClick(e)}
    >
      <div
        class={styles.header}
        data-tauri-drag-region={chromeDragRegion(document.documentElement.dataset.shell)}
      />
      <Show
        when={props.thread || details.draft()}
        fallback={
          <Show when={props.newThreadOpen}>
            <InlineEmpty class={styles.empty}>{DRAFT_DETAILS_EMPTY}</InlineEmpty>
          </Show>
        }
      >
        <RightSidebar
          class={styles.scroll}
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
          docked
          onSelectThread={props.onSelectThread}
          onOpenSubagent={props.onOpenSubagent}
          onOpenGit={(git) => props.onOpenGit(git)}
          onOpenFiles={(path) => props.onOpenFiles(path)}
        />
      </Show>
    </aside>
  );
}
