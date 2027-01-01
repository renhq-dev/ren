import { createMemo, Show } from "solid-js";
import PanelLeft from "@lucide/solid/icons/panel-left";
import Search from "@lucide/solid/icons/search";
import SquarePen from "@lucide/solid/icons/square-pen";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { t } from "../../lib/i18n/runtime";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { terminalsButtonLabel } from "../../lib/terminals/terminalsStore";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import { preloadTerminalCanvas } from "../terminals/terminalPaneLoader";
import { TerminalGlyph } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { IconBadge } from "../ui/IconBadge";
import { UpdateGlyph } from "../shared/StateGlyph";
import type { RightSidebarButtonProps } from "./RightSidebarButton";

export interface TopBarControlProps extends Omit<RightSidebarButtonProps, "docked" | "onToggle"> {
  layout: RightSidebarButtonProps["layout"] &
    Pick<
      ShellLayout,
      "leftSidebarOpen" | "rightSidebarSlot" | "rightSidebarDockable" | "toggleLeftSidebar"
    >;
  navigation: Pick<ThreadNavigation, "openNewThread">;
  newThreadOpen: boolean;
  hasDraft?: boolean;
  hasRightSidebarContent: boolean;
  harnessBlocked?: boolean;
  hasTerminals: boolean;
  updateDot?: "accent" | "warn" | null;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
}

export function createDesktopRightSidebarAvailability(props: TopBarControlProps) {
  return createMemo(
    () =>
      props.hasRightSidebarContent ||
      (props.layout.rightSidebarDockable() && props.newThreadOpen && !props.harnessBlocked),
  );
}

export function NewThreadGlyph(props: { active: boolean }) {
  return (
    <Show
      when={props.active}
      fallback={<SquarePen size={18} strokeWidth={1.85} aria-hidden="true" />}
    >
      <svg
        width={18}
        height={18}
        viewBox="0 0 24 24"
        fill="none"
        stroke-width="1.85"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        data-draft-active="true"
      >
        <rect x="3" y="3" width="18" height="18" rx="2" fill="var(--accent-soft)" stroke="none" />
        <path
          d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"
          stroke="var(--text-secondary)"
        />
        <path
          d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"
          stroke="var(--accent)"
          fill="var(--accent)"
        />
      </svg>
    </Show>
  );
}

export function LeftSidebarToggleButton(props: {
  layout: Pick<ShellLayout, "toggleLeftSidebar">;
  open: boolean;
  updateDot?: "accent" | "warn" | null | undefined;
}) {
  const updateTone = createMemo(() => (!props.open ? (props.updateDot ?? null) : null));
  const label = createMemo(() =>
    props.open
      ? t("chrome.topBar.closeLeftSidebar")
      : updateTone()
        ? t("chrome.topBar.openLeftSidebarUpdate")
        : t("chrome.topBar.openLeftSidebar"),
  );
  const tooltipDetail = createMemo(() =>
    updateTone() ? t("chrome.topBar.updateAvailable") : undefined,
  );
  const hasUpdate = createMemo(() => updateTone() !== null);
  const tooltipTone = createMemo(() => (updateTone() === "warn" ? "warn" : undefined));

  return (
    <Button
      icon
      size="lg"
      onClick={props.layout.toggleLeftSidebar}
      aria-label={label()}
      data-focus-key="left-sidebar"
      aria-expanded={props.open ? "true" : "false"}
      data-tooltip={t("chrome.topBar.toggleLeftSidebar")}
      data-tooltip-detail={tooltipDetail()}
      data-tooltip-tone={tooltipTone()}
    >
      <IconBadge
        badge={
          hasUpdate() ? (
            <UpdateGlyph size={10} tone={updateTone() === "warn" ? "warn" : "accent"} />
          ) : null
        }
        mark={hasUpdate()}
      >
        <PanelLeft size={18} strokeWidth={1.85} />
      </IconBadge>
    </Button>
  );
}

export function QuickSwitcherButton(props: { onOpen: (byKeyboard: boolean) => void }) {
  return (
    <Button
      icon
      size="lg"
      variant="ghost"
      onClick={(e) => props.onOpen(isKeyboardActivation(e))}
      aria-label={t("chrome.topBar.openQuickSwitcher")}
      data-tooltip={t("chrome.topBar.quickSwitcher")}
    >
      <Search size={18} strokeWidth={1.85} />
    </Button>
  );
}

export function NewThreadButton(props: {
  navigation: Pick<ThreadNavigation, "openNewThread">;
  hasDraft?: boolean;
  class?: string | undefined;
  inert?: boolean;
}) {
  const hasDraft = createMemo(() => Boolean(props.hasDraft));
  const label = createMemo(() =>
    hasDraft() ? t("chrome.topBar.newThreadWithDraft") : t("chrome.topBar.newThread"),
  );
  const tooltipDetail = createMemo(() =>
    hasDraft() ? t("chrome.topBar.draftInProgress") : undefined,
  );

  return (
    <Button
      icon
      size="lg"
      class={props.class}
      inert={props.inert}
      onClick={() => props.navigation.openNewThread()}
      aria-label={label()}
      data-tooltip={t("chrome.topBar.newThread")}
      data-tooltip-detail={tooltipDetail()}
    >
      <NewThreadGlyph active={hasDraft()} />
    </Button>
  );
}

const preloadTerminal = () => void preloadTerminalCanvas().catch(() => {});

export function TerminalsButton(props: {
  hasTerminals: boolean;
  onOpen: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
}) {
  return (
    <Button
      icon
      size="lg"
      data-focus-key="terminals"
      onClick={(e) => {
        const byKeyboard = e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType));
        props.onOpen(e.currentTarget, byKeyboard);
      }}
      onPointerEnter={preloadTerminal}
      onFocus={preloadTerminal}
      aria-label={terminalsButtonLabel(props.hasTerminals)}
      data-tooltip={t("chrome.topBar.terminals")}
      data-tooltip-detail={props.hasTerminals ? t("terminals.button.openDetail") : undefined}
    >
      <TerminalGlyph badge={props.hasTerminals} size={18} />
    </Button>
  );
}
