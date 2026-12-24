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

export interface RightSidebarContentProps {
  thread: RenAgent | null;
  details: StageDetails;
  held: boolean;
  newThreadOpen?: boolean;
  recentThreads: readonly SidebarNode[];
  sameWorktreeThreads: readonly SidebarNode[];
  docked?: boolean;
  showEmpty?: boolean;
  class: string;
  onSelectThread: (threadId: string) => void;
  onOpenSubagent: (subagentId: string) => void;
  onOpenGit: (tab: GitTab) => void;
  onOpenFiles: (path: string) => void;
}

export function RightSidebarContent(props: RightSidebarContentProps) {
  const { details } = props;
  const isDraft = () => Boolean(props.newThreadOpen) && !props.thread;
  const creating = () => !isDraft() && !props.thread && Boolean(details.draft());
  const recent = createMemo(() => {
    const draft = isDraft() ? details.draft() : null;
    return draft ? { project: draft.projectLabel, threads: props.recentThreads } : null;
  });

  return (
    <Show
      when={props.thread || details.draft()}
      fallback={
        <Show when={props.showEmpty ?? true}>
          <InlineEmpty class={styles.empty}>{DRAFT_DETAILS_EMPTY}</InlineEmpty>
        </Show>
      }
    >
      <RightSidebar
        class={props.class}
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
        docked={props.docked}
        onSelectThread={props.onSelectThread}
        onOpenSubagent={props.onOpenSubagent}
        onOpenGit={(git) => props.onOpenGit(git)}
        onOpenFiles={(path) => props.onOpenFiles(path)}
      />
    </Show>
  );
}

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
      <RightSidebarContent
        class={styles.scroll}
        thread={props.thread}
        details={props.details}
        held={props.held}
        newThreadOpen={props.newThreadOpen}
        recentThreads={props.recentThreads}
        sameWorktreeThreads={props.sameWorktreeThreads}
        docked
        showEmpty={props.newThreadOpen}
        onSelectThread={props.onSelectThread}
        onOpenSubagent={props.onOpenSubagent}
        onOpenGit={props.onOpenGit}
        onOpenFiles={props.onOpenFiles}
      />
    </aside>
  );
}
