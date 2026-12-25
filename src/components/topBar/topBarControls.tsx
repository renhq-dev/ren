import { createMemo, Show } from "solid-js";
import PanelLeft from "lucide-solid/icons/panel-left";
import Search from "lucide-solid/icons/search";
import SquarePen from "lucide-solid/icons/square-pen";
import X from "lucide-solid/icons/x";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import type { ReturnTarget } from "../../lib/threads/returnTarget";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { terminalsButtonLabel } from "../../lib/terminals/terminalsStore";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import { preloadTerminalCanvas } from "../terminals/terminalPaneLoader";
import { Button } from "../ui/Button";
import { StatusDot } from "../ui/StatusDot";
import { TerminalGlyph } from "../ui/TerminalGlyph";
import styles from "./topBarControls.module.css";

export function LeftSidebarToggleButton(props: {
  layout: ShellLayout;
  open: boolean;
  updateDot?: "accent" | "warn" | null;
}) {
  const dot = createMemo(() => (!props.open ? (props.updateDot ?? null) : null));
  const label = createMemo(() =>
    props.open
      ? "Close left sidebar"
      : dot()
        ? "Open left sidebar, update available"
        : "Open left sidebar",
  );
  const tooltipDetail = createMemo(() => (dot() ? "Update available" : undefined));
  const tooltipTone = createMemo(() => (dot() === "warn" ? "warn" : undefined));

  return (
    <Button
      icon
      size="lg"
      onClick={props.layout.toggleLeftSidebar}
      aria-label={label()}
      data-focus-key="left-sidebar"
      aria-expanded={props.open}
      data-tooltip="Toggle left sidebar"
      data-tooltip-detail={tooltipDetail()}
      data-tooltip-tone={tooltipTone()}
    >
      <span class={styles.glyph} aria-hidden="true">
        <PanelLeft size={20} strokeWidth={1.75} />
        <Show when={dot()}>
          {(tone) => <StatusDot tone={tone()} class={styles.updateDot} data-update-dot={tone()} />}
        </Show>
      </span>
    </Button>
  );
}

export function QuickSwitcherButton(props: { onOpen: () => void }) {
  return (
    <Button
      icon
      size="lg"
      variant="ghost"
      onClick={() => props.onOpen()}
      aria-label="Open quick switcher"
      data-tooltip="Quick switcher"
    >
      <Search size={20} strokeWidth={1.75} />
    </Button>
  );
}

export function NewThreadButton(props: {
  navigation: ThreadNavigation;
  hasDraft?: boolean;
  class?: string;
  inert?: boolean;
}) {
  const hasDraft = createMemo(() => Boolean(props.hasDraft));
  const label = createMemo(() => (hasDraft() ? "New thread, draft in progress" : "New thread"));
  const tooltipDetail = createMemo(() => (hasDraft() ? "Draft in progress" : undefined));

  return (
    <Button
      icon
      size="lg"
      class={props.class}
      inert={props.inert}
      onClick={() => props.navigation.openNewThread()}
      aria-label={label()}
      data-tooltip="New thread"
      data-tooltip-detail={tooltipDetail()}
    >
      <span class={styles.glyph} aria-hidden="true">
        <SquarePen size={20} strokeWidth={1.75} />
        <Show when={hasDraft()}>
          <StatusDot tone="accent" class={styles.updateDot} data-draft-dot="true" />
        </Show>
      </span>
    </Button>
  );
}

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
      onPointerEnter={() => void preloadTerminalCanvas().catch(() => {})}
      onFocus={() => void preloadTerminalCanvas().catch(() => {})}
      aria-label={terminalsButtonLabel(props.hasTerminals)}
      data-tooltip="Terminals"
    >
      <TerminalGlyph badge={props.hasTerminals} size={20} />
    </Button>
  );
}

export function ReturnToThreadButton(props: {
  navigation: ThreadNavigation;
  target: ReturnTarget;
  afterSwitch: (run: () => void) => void;
  class?: string;
  ref?: (el: HTMLElement) => void;
}) {
  const returnToThread = (e: MouseEvent) => {
    const handOff = e.currentTarget === document.activeElement;
    props.navigation.selectThread(props.target.id);
    if (handOff) props.afterSwitch(focusOpenedThread);
  };
  return (
    <Button
      ref={props.ref}
      class={props.class}
      icon
      size="lg"
      onClick={returnToThread}
      aria-label={`Back to ${props.target.title}`}
      data-tooltip="Back"
      data-tooltip-detail={props.target.title}
    >
      <X size={18} strokeWidth={2} />
    </Button>
  );
}
