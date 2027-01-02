import { createMemo, Match, Switch } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import PanelRight from "@lucide/solid/icons/panel-right";
import { t } from "../../lib/i18n/runtime";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { RightSidebarActions } from "../rightSidebar/RightSidebar";
import { StatusDot } from "../ui/StatusDot";
import rows from "../ui/MenuRows.module.css";
import { IconBadge } from "../ui/IconBadge";
import { AlertGlyph, FailedGlyph } from "../shared/StateGlyph";
import { TopBarPopover } from "./TopBarPopover";
import {
  RightSidebarContent,
  type RightSidebarContentProps,
} from "../rightSidebar/RightSidebarPanel";
import styles from "./RightSidebarButton.module.css";

export interface RightSidebarButtonProps {
  layout: Pick<
    ShellLayout,
    | "barPopover"
    | "barPopoverMotion"
    | "barPopoverByKeyboard"
    | "barPopoverReturnFocus"
    | "setBarPopoverOpen"
  >;
  thread: Thread | null;
  rightSidebar: RightSidebarContentProps["rightSidebar"];
  held: boolean;
  sameWorktreeThreads: readonly SidebarNode[];
  onToggle?: ((e: MouseEvent) => void) | undefined;
  docked?: boolean | undefined;
  actions: RightSidebarActions;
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
    (prev = { open: false, session: 0 }) => {
      const isOpen = open();
      return {
        open: isOpen,
        session: isOpen && !prev.open ? prev.session + 1 : prev.session,
      };
    },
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
  const badgeTone = createMemo<"warn" | "danger" | undefined>(() => {
    const kind = badgeKind();
    if (kind === "setup_failed") return "danger";
    if (kind === "subagent_needs_input" || kind === "setup_blocked") return "warn";
    return undefined;
  });
  const hasBadge = createMemo(() => badgeKind() !== null);

  const actions = createMemo<RightSidebarActions>(() => {
    const {
      onOpenSubagent,
      onSelectThread,
      onPeekThread,
      onOpenGit,
      onOpenFiles,
      onOpenHeartbeat,
      onOpenSetup,
    } = props.actions;
    const layout = props.layout;
    const run = (action: () => void) => {
      action();
      layout.setBarPopoverOpen("rightSidebar", false);
    };
    return {
      onOpenSubagent: (id, _row, byKeyboard, parentId) =>
        run(() => onOpenSubagent(id, triggerEl ?? null, byKeyboard, parentId)),
      onSelectThread: onSelectThread && ((id, handOff) => run(() => onSelectThread(id, handOff))),
      onPeekThread:
        onPeekThread && ((id, byKeyboard) => run(() => onPeekThread(id, byKeyboard, triggerEl))),
      onOpenGit: (tab, _row, byKeyboard) =>
        run(() => onOpenGit(tab, triggerEl ?? null, byKeyboard)),
      onOpenFiles: (path, _row, byKeyboard) =>
        run(() => onOpenFiles(path, triggerEl ?? null, byKeyboard)),
      onOpenHeartbeat:
        onOpenHeartbeat &&
        ((target, _row, byKeyboard) =>
          run(() => onOpenHeartbeat(target, triggerEl ?? null, byKeyboard))),
      onOpenSetup:
        onOpenSetup &&
        ((_row, byKeyboard) => run(() => onOpenSetup(triggerEl ?? null, byKeyboard))),
    };
  });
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
      backdrop="mobile-dim"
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
      triggerDescription={badgeTooltipDetail()}
      triggerTooltipDetail={badgeTooltipDetail()}
      triggerTooltipTone={badgeTone()}
      triggerIcon
      triggerFocusKey="right-sidebar"
      triggerRef={(el) => (triggerEl = el)}
      trigger={
        <IconBadge
          badge={
            hasBadge() ? (
              <Switch fallback={<StatusDot pulse="live" />}>
                <Match when={badgeTone() === "warn"}>
                  <AlertGlyph size={10} strokeWidth={3.1} />
                </Match>
                <Match when={badgeTone() === "danger"}>
                  <FailedGlyph size={10} />
                </Match>
              </Switch>
            ) : null
          }
          mark={Boolean(badgeTone())}
        >
          <PanelRight size={18} strokeWidth={1.85} />
        </IconBadge>
      }
    >
      <RightSidebarContent
        class={`${rows.scroll} ${styles.content}`}
        thread={props.thread}
        rightSidebar={props.rightSidebar}
        held={props.held}
        sameWorktreeThreads={props.sameWorktreeThreads}
        showEmpty={false}
        freezeOrder
        freezeResetKey={openState().session}
        actions={actions()}
      />
    </TopBarPopover>
  );
}
