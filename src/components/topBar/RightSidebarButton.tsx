import type { OpenHeartbeat } from "../../lib/threads/heartbeatDialog";
import { batch, createMemo } from "solid-js";
import type { RenAgent } from "@ren/client";
import PanelRight from "lucide-solid/icons/panel-right";
import { t } from "../../lib/i18n/runtime";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { RightSidebarState } from "../../lib/threads/stageDetails";
import type { GitTab } from "../../lib/git/locationDiff";
import rows from "../ui/MenuRows.module.css";
import { IconBadge } from "../ui/IconBadge";
import { LiveDot } from "../ui/LiveDot";
import { AlertGlyph, FailedGlyph } from "../ui/StateGlyph";
import { TopBarPopover } from "./TopBarPopover";
import { RightSidebarContent } from "../rightSidebar/RightSidebarPanel";
import styles from "./RightSidebarButton.module.css";

export interface RightSidebarButtonProps {
  layout: ShellLayout;
  thread: RenAgent | null;
  rightSidebar: RightSidebarState;
  held: boolean;
  newThreadOpen?: boolean;
  sameWorktreeThreads: readonly SidebarNode[];
  onToggle?: ((e: MouseEvent) => void) | undefined;
  docked?: boolean | undefined;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread?: ((threadId: string, handOff?: boolean) => void) | undefined;
  onPeekThread?: ((threadId: string) => void) | undefined;
  onOpenGit: (tab: GitTab, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenHeartbeat?: OpenHeartbeat | undefined;
  onOpenSetup?: ((returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void) | undefined;
}

const POPOVER_INITIAL_FOCUS = [FIRST_MENU_ITEM, '[role="dialog"][tabindex="-1"]'] as const;

type RightSidebarBadgeKind =
  | "subagent_needs_input"
  | "setup_failed"
  | "setup_blocked"
  | "subagent_working"
  | "setup_running";

export function RightSidebarButton(props: RightSidebarButtonProps) {
  let triggerEl: HTMLButtonElement | undefined;
  const open = () => props.layout.barPopover() === "rightSidebar";
  const openState = createMemo<{ open: boolean; session: number }>(
    (prev) => {
      const isOpen = open();
      return {
        open: isOpen,
        session: isOpen && !prev.open ? prev.session + 1 : prev.session,
      };
    },
    { open: false, session: 0 },
  );
  const expanded = () => (props.onToggle ? Boolean(props.docked) : open());
  const subagentTree = createMemo(() =>
    props.thread ? (props.rightSidebar.activity.subagentTree?.() ?? null) : null,
  );
  const setupState = createMemo(() =>
    props.thread ? (props.rightSidebar.worktreeSetup?.state() ?? null) : null,
  );
  const setupFolded = createMemo(() =>
    props.thread ? (props.rightSidebar.worktreeSetup?.folded() ?? false) : false,
  );
  const badgeKind = createMemo<RightSidebarBadgeKind | null>(() => {
    if (expanded()) return null;
    const tree = subagentTree();
    if (tree?.hasTree && tree.needsInput) return "subagent_needs_input";
    const setup = setupState();
    const folded = setupFolded();
    if (setup?.status === "failed" && !folded) return "setup_failed";
    if (setup?.status === "blocked" && !folded) return "setup_blocked";
    if (tree?.hasTree && tree.activeCount > 0) return "subagent_working";
    if (setup?.status === "running") return "setup_running";
    return null;
  });
  const badgeTooltipDetail = createMemo(() => {
    const kind = badgeKind();
    if (kind === "subagent_needs_input") return t("chrome.topBar.subagentNeedsInput");
    if (kind === "setup_failed") return t("locations.setup.failedTitle");
    if (kind === "setup_blocked") return t("locations.setup.blockedTitle");
    if (kind === "subagent_working") return t("chrome.topBar.activeSubagents");
    if (kind === "setup_running") return t("locations.setup.runningTitle");
    return undefined;
  });
  const badgeTooltipTone = createMemo<"warn" | "danger" | undefined>(() => {
    const kind = badgeKind();
    if (kind === "setup_failed") return "danger";
    if (kind === "subagent_needs_input" || kind === "setup_blocked") return "warn";
    return undefined;
  });
  const badge = createMemo(() => {
    const kind = badgeKind();
    if (kind === "subagent_needs_input" || kind === "setup_blocked") {
      return <AlertGlyph size={10} strokeWidth={3.1} />;
    }
    if (kind === "setup_failed") return <FailedGlyph size={10} />;
    if (kind === "subagent_working" || kind === "setup_running") return <LiveDot />;
    return null;
  });
  const badgeIsMark = createMemo(() => {
    const kind = badgeKind();
    return kind === "subagent_needs_input" || kind === "setup_failed" || kind === "setup_blocked";
  });
  const openHeartbeat = createMemo(() => props.onOpenHeartbeat);
  const closePopover = () => props.layout.setBarPopoverOpen("rightSidebar", false);
  const openedByKeyboard = createMemo(() => props.layout.barPopoverByKeyboard());
  const initialFocus = createMemo(() => (openedByKeyboard() ? POPOVER_INITIAL_FOCUS : undefined));
  const returnFocus = () => {
    const origin = props.layout.barPopoverReturnFocus();
    return origin?.isConnected ? origin : triggerEl;
  };

  return (
    <TopBarPopover
      open={open()}
      motion={props.layout.barPopoverMotion()}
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
      label={t("chrome.topBar.rightSidebar")}
      triggerLabel={
        expanded() ? t("chrome.topBar.closeRightSidebar") : t("chrome.topBar.openRightSidebar")
      }
      triggerTooltip={t("chrome.topBar.toggleRightSidebar")}
      triggerTooltipDetail={badgeTooltipDetail()}
      triggerTooltipTone={badgeTooltipTone()}
      triggerIcon
      triggerFocusKey="right-sidebar"
      triggerRef={(el) => (triggerEl = el)}
      trigger={
        <IconBadge badge={badge()} mark={badgeIsMark()}>
          <PanelRight size={20} strokeWidth={1.75} />
        </IconBadge>
      }
    >
      <RightSidebarContent
        class={`${rows.scroll} ${styles.content}`}
        thread={props.thread}
        rightSidebar={props.rightSidebar}
        held={props.held}
        newThreadOpen={props.newThreadOpen}
        sameWorktreeThreads={props.sameWorktreeThreads}
        showEmpty={false}
        freezeOrder
        freezeResetKey={openState().session}
        onOpenSubagent={(id, _row, byKeyboard, parentThreadId) =>
          batch(() => {
            if (byKeyboard) props.onOpenSubagent(id, triggerEl ?? null, true, parentThreadId);
            else props.onOpenSubagent(id, triggerEl ?? null, false, parentThreadId);
            closePopover();
          })
        }
        onSelectThread={
          props.onSelectThread
            ? (id, handOff) =>
                batch(() => {
                  props.onSelectThread?.(id, handOff);
                  closePopover();
                })
            : undefined
        }
        onPeekThread={
          props.onPeekThread
            ? (id) =>
                batch(() => {
                  props.onPeekThread?.(id);
                  closePopover();
                })
            : undefined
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
        onOpenHeartbeat={
          openHeartbeat() &&
          ((target, _row, byKeyboard) =>
            batch(() => {
              openHeartbeat()?.(target, triggerEl ?? null, byKeyboard);
              closePopover();
            }))
        }
        onOpenSetup={(_row, byKeyboard) =>
          batch(() => {
            if (byKeyboard) props.onOpenSetup?.(triggerEl ?? null, true);
            else props.onOpenSetup?.(triggerEl ?? null, false);
            closePopover();
          })
        }
      />
    </TopBarPopover>
  );
}
