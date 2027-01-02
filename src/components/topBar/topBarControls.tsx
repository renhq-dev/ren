import { useShell } from "../../lib/shell/shellContext";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { createMemo, Show, useContext } from "solid-js";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import PanelLeft from "@lucide/solid/icons/panel-left";
import Search from "@lucide/solid/icons/search";
import SquarePen from "@lucide/solid/icons/square-pen";
import { crossHostLabel } from "../../lib/daemon/hostRef";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { t } from "../../lib/i18n/runtime";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { terminalsButtonLabel } from "../../lib/terminals/terminalsStore";
import type { HistoryNavTarget, ThreadNavigation } from "../../lib/threads/threadNavigation";
import { preloadTerminalCanvas } from "../terminals/terminalPaneLoader";
import { TerminalGlyph } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { IconBadge } from "../ui/IconBadge";
import { UpdateGlyph } from "../shared/StateGlyph";
export function useDesktopRightSidebarAvailability() {
  const { layout, workspace } = useShell();
  return createMemo(
    () =>
      workspace.hasRightSidebarContent() ||
      (layout.rightSidebarDockable() && workspace.draftPresented() && !workspace.harnessBlocked()),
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
      data-chrome-button=""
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
      data-chrome-button=""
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
      data-chrome-button=""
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

export function HistoryNavButtons(props: {
  backTarget: HistoryNavTarget | null;
  forwardTarget: HistoryNavTarget | null;
  currentThreadId: string | null;
  onBack: (byKeyboard: boolean) => void;
  onForward: (byKeyboard: boolean) => void;
  class?: string | undefined;
  buttonClass?: string | undefined;
}) {
  const runtime = useContext(HostRuntimeContext);
  const formatTarget = (target: HistoryNavTarget | null): string | null => {
    if (!target) return null;
    if (target.kind === "draft") return t("chrome.topBar.newThread");
    const host = crossHostLabel(target.id, props.currentThreadId, runtime.hostLabel);
    return host ? t("threads.nameOnHost", { name: target.title, host }) : target.title;
  };
  const backLabel = createMemo(() => formatTarget(props.backTarget));
  const forwardLabel = createMemo(() => formatTarget(props.forwardTarget));
  const backAriaLabel = createMemo(() => {
    const label = backLabel();
    return label ? t("chrome.threadTitle.backTo", { title: label }) : t("chrome.threadTitle.back");
  });
  const forwardAriaLabel = createMemo(() => {
    const label = forwardLabel();
    return label ? t("chrome.topBar.forwardTo", { title: label }) : t("chrome.topBar.forward");
  });

  return (
    <div class={props.class} data-history-nav-group="">
      <Button
        icon
        size="md"
        variant="ghost"
        class={props.buttonClass}
        data-chrome-button=""
        data-history-nav="back"
        disabled={!backLabel()}
        onClick={(e) => props.onBack(isKeyboardActivation(e))}
        aria-label={backAriaLabel()}
        data-tooltip={backLabel() ? t("chrome.threadTitle.back") : undefined}
        data-tooltip-detail={backLabel() ?? undefined}
      >
        <ChevronLeft size={16} strokeWidth={1.85} />
      </Button>
      <Button
        icon
        size="md"
        variant="ghost"
        class={props.buttonClass}
        data-chrome-button=""
        data-history-nav="forward"
        disabled={!forwardLabel()}
        onClick={(e) => props.onForward(isKeyboardActivation(e))}
        aria-label={forwardAriaLabel()}
        data-tooltip={forwardLabel() ? t("chrome.topBar.forward") : undefined}
        data-tooltip-detail={forwardLabel() ?? undefined}
      >
        <ChevronRight size={16} strokeWidth={1.85} />
      </Button>
    </div>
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
      data-chrome-button=""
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
