import { useShell } from "../../lib/shell/shellContext";
import { createMemo, lazy, Show, untrack } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import { emptyDraftSidebarMessage } from "../../lib/locations/newThreadSidebar";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { RightSidebarState } from "../../lib/threads/rightSidebarState";
import { chromeDragRegion } from "../../lib/platform/platform";
import { ownedRef } from "../../lib/ownedRef";
import { t } from "../../lib/i18n/runtime";
import { InlineEmpty } from "../ui/EmptyPane";
import { LazyBoundary } from "../shared/LazyBoundary";
import type { RightSidebarActions, RightSidebarProps } from "./RightSidebar";
import styles from "./RightSidebarPanel.module.css";

const RightSidebar = lazy(() =>
  import("./RightSidebar").then((m) => ({ default: m.RightSidebar })),
);

export interface RightSidebarContentProps {
  thread: Thread | null;
  rightSidebar: Pick<
    RightSidebarState,
    "selectedThreadId" | "host" | "remote" | "draft" | "draftTarget"
  > &
    Pick<RightSidebarProps, "activity" | "worktreeSetup" | "view">;
  held: boolean;
  sameWorktreeThreads: readonly SidebarNode[];
  docked?: boolean;
  freezeOrder?: boolean;
  freezeResetKey?: string | number | undefined;
  showEmpty: boolean;
  class: string | undefined;
  actions: RightSidebarActions;
}

export function RightSidebarContent(props: RightSidebarContentProps) {
  const rightSidebar = untrack(() => props.rightSidebar);
  const hasContent = createMemo(() => Boolean(props.thread || rightSidebar.draft()));
  const worktreeBase = createMemo(() =>
    props.thread ? null : (rightSidebar.draft()?.worktreeBase ?? null),
  );
  const draftTarget = createMemo(() => (props.thread ? null : rightSidebar.draftTarget()));

  return (
    <Show
      when={hasContent()}
      fallback={
        <Show when={props.showEmpty}>
          <InlineEmpty class={styles.empty}>{emptyDraftSidebarMessage()}</InlineEmpty>
        </Show>
      }
    >
      <LazyBoundary title={t("startup.somethingWentWrong")} label={t("rightSidebar.landmark")}>
        <RightSidebar
          class={props.class}
          thread={props.thread}
          selectedThreadId={rightSidebar.selectedThreadId?.()}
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
          actions={props.actions}
        />
      </LazyBoundary>
    </Show>
  );
}

export function RightSidebarPanel() {
  const { layout, workspace, rightSidebarActions, onContentClick } = useShell();
  const glide = createMemo(() =>
    layout.rightSidebarGliding() ? (layout.rightSidebarSlot() ? "in" : "out") : undefined,
  );
  return (
    <aside
      ref={ownedRef((el) => {
        layout.refs.rightAside(el);
        return () => layout.refs.rightAside(undefined, el);
      })}
      tabindex={-1}
      class={styles.panel}
      data-panel-glide={glide()}
      aria-label={t("rightSidebar.landmark")}
      onClick={onContentClick}
    >
      <div
        class={styles.header}
        data-tauri-drag-region={chromeDragRegion(document.documentElement.dataset.shell)}
      />
      <RightSidebarContent
        class={styles.scroll}
        thread={workspace.presentedReadyThread()}
        rightSidebar={workspace.rightSidebar}
        held={workspace.stage.holding()}
        sameWorktreeThreads={workspace.sameWorktreeThreads()}
        docked
        showEmpty={workspace.draftPresented()}
        actions={rightSidebarActions}
      />
    </aside>
  );
}
