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
import { AlertGlyph } from "../ui/StateGlyph";
import { TopBarPopover } from "./TopBarPopover";
import { RightSidebarContent } from "../rightSidebar/RightSidebarPanel";
import styles from "./RightSidebarButton.module.css";

interface RightSidebarButtonProps {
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
}

const POPOVER_INITIAL_FOCUS = [FIRST_MENU_ITEM, '[role="dialog"][tabindex="-1"]'] as const;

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
  const subagentBadgeKind = createMemo<"needs_input" | "working" | null>(() => {
    if (expanded()) return null;
    const tree = subagentTree();
    if (!tree?.hasTree) return null;
    if (tree.needsInput) return "needs_input";
    return tree.activeCount > 0 ? "working" : null;
  });
  const subagentTooltipDetail = createMemo(() => {
    const kind = subagentBadgeKind();
    if (kind === "needs_input") return t("chrome.topBar.subagentNeedsInput");
    if (kind === "working") return t("chrome.topBar.activeSubagents");
    return undefined;
  });
  const subagentBadge = createMemo(() => {
    const kind = subagentBadgeKind();
    if (kind === "needs_input") return <AlertGlyph size={10} strokeWidth={3.1} />;
    if (kind === "working") return <LiveDot />;
    return null;
  });
  const subagentBadgeIsMark = createMemo(() => subagentBadgeKind() === "needs_input");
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
      triggerTooltipDetail={subagentTooltipDetail()}
      triggerTooltipTone={subagentBadgeKind() === "needs_input" ? "warn" : undefined}
      triggerIcon
      triggerFocusKey="right-sidebar"
      triggerRef={(el) => (triggerEl = el)}
      trigger={
        <IconBadge badge={subagentBadge()} mark={subagentBadgeIsMark()}>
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
      />
    </TopBarPopover>
  );
}
