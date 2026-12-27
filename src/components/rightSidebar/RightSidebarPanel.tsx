import type { OpenHeartbeat } from "../../lib/threads/heartbeatDialog";
import { createMemo, Show, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { draftDetailsEmpty } from "../../lib/locations/newThreadSidebar";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { RightSidebarState } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import { chromeDragRegion } from "../../lib/platform/platform";
import { t } from "../../lib/i18n/runtime";
import { InlineEmpty } from "../ui/States";
import { RightSidebar } from "./RightSidebar";
import styles from "./RightSidebarPanel.module.css";

export interface RightSidebarContentProps {
  thread: RenAgent | null;
  rightSidebar: RightSidebarState;
  held: boolean;
  newThreadOpen?: boolean | undefined;
  sameWorktreeThreads: readonly SidebarNode[];
  docked?: boolean;
  freezeOrder?: boolean;
  freezeResetKey?: string | number | undefined;
  showEmpty?: boolean;
  class: string | undefined;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread?: ((threadId: string, handOff?: boolean) => void) | undefined;
  onPeekThread?: ((threadId: string) => void) | undefined;
  onOpenGit: (tab: GitTab, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, byKeyboard?: boolean) => void;
  onOpenHeartbeat?: OpenHeartbeat | undefined;
  onOpenSetup?: ((returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void) | undefined;
}

export function RightSidebarContent(props: RightSidebarContentProps) {
  const rightSidebar = untrack(() => props.rightSidebar);
  const hasContent = createMemo(() => Boolean(props.thread || rightSidebar.draft()));
  const showEmpty = createMemo(() => props.showEmpty ?? true);
  const worktreeBase = createMemo(() =>
    props.thread ? null : (rightSidebar.draft()?.worktreeBase ?? null),
  );
  const draftTarget = createMemo(() => (props.thread ? null : rightSidebar.draftTarget()));
  const onOpenGit = createMemo(() => props.onOpenGit);
  const onOpenFiles = createMemo(() => props.onOpenFiles);
  const onOpenSetup = createMemo(() => props.onOpenSetup);

  return (
    <Show
      when={hasContent()}
      fallback={
        <Show when={showEmpty()}>
          <InlineEmpty class={styles.empty}>{draftDetailsEmpty()}</InlineEmpty>
        </Show>
      }
    >
      <RightSidebar
        class={props.class}
        thread={props.thread}
        host={rightSidebar.host()}
        remote={rightSidebar.remote()}
        view={rightSidebar.view}
        activity={rightSidebar.activity}
        worktreeSetup={rightSidebar.worktreeSetup}
        held={props.held}
        sameWorktreeThreads={props.sameWorktreeThreads}
        worktreeBase={worktreeBase()}
        draftTarget={draftTarget()}
        docked={props.docked}
        freezeOrder={props.freezeOrder}
        freezeResetKey={props.freezeResetKey}
        onOpenSubagent={props.onOpenSubagent}
        onSelectThread={props.onSelectThread}
        onPeekThread={props.onPeekThread}
        onOpenGit={(git, byKeyboard) => onOpenGit()(git, byKeyboard)}
        onOpenFiles={(path, byKeyboard) => onOpenFiles()(path, byKeyboard)}
        onOpenHeartbeat={props.onOpenHeartbeat}
        onOpenSetup={(returnFocusEl, byKeyboard) => onOpenSetup()?.(returnFocusEl, byKeyboard)}
      />
    </Show>
  );
}

interface RightSidebarPanelProps {
  ref?: (el: HTMLElement) => void;
  thread: RenAgent | null;
  rightSidebar: RightSidebarState;
  held: boolean;
  newThreadOpen: boolean;
  sameWorktreeThreads: readonly SidebarNode[];
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread?: (threadId: string, handOff?: boolean) => void;
  onPeekThread?: (threadId: string) => void;
  onOpenGit: (tab: GitTab, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, byKeyboard?: boolean) => void;
  onOpenHeartbeat?: OpenHeartbeat | undefined;
  onOpenSetup?: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  glide: "in" | "out" | undefined;
  onClick: (e: MouseEvent) => void;
}

export function RightSidebarPanel(props: RightSidebarPanelProps) {
  return (
    <aside
      ref={props.ref}
      class={styles.panel}
      data-glide={props.glide}
      aria-label={t("rightSidebar.landmark")}
      onClick={(e) => props.onClick(e)}
    >
      <div
        class={styles.header}
        data-tauri-drag-region={chromeDragRegion(document.documentElement.dataset.shell)}
      />
      <RightSidebarContent
        class={styles.scroll}
        thread={props.thread}
        rightSidebar={props.rightSidebar}
        held={props.held}
        newThreadOpen={props.newThreadOpen}
        sameWorktreeThreads={props.sameWorktreeThreads}
        docked
        showEmpty={props.newThreadOpen}
        onOpenSubagent={props.onOpenSubagent}
        onSelectThread={props.onSelectThread}
        onPeekThread={props.onPeekThread}
        onOpenGit={props.onOpenGit}
        onOpenFiles={props.onOpenFiles}
        onOpenHeartbeat={props.onOpenHeartbeat}
        onOpenSetup={props.onOpenSetup}
      />
    </aside>
  );
}
