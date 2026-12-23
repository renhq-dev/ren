import PanelLeft from "lucide-solid/icons/panel-left";
import SquarePen from "lucide-solid/icons/square-pen";
import X from "lucide-solid/icons/x";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import type { ReturnTarget } from "../../lib/threads/returnTarget";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import { Button } from "../ui/Button";

export function LeftSidebarToggleButton(props: { layout: ShellLayout; open: boolean }) {
  return (
    <Button
      icon
      size="lg"
      onClick={props.layout.toggleLeftSidebar}
      aria-label={props.open ? "Close left sidebar" : "Open left sidebar"}
      data-focus-key="left-sidebar"
      aria-expanded={props.open}
      data-tooltip="Toggle left sidebar"
    >
      <PanelLeft size={20} strokeWidth={1.75} />
    </Button>
  );
}

export function NewThreadButton(props: {
  navigation: ThreadNavigation;
  class?: string;
  inert?: boolean;
}) {
  return (
    <Button
      icon
      size="lg"
      class={props.class}
      inert={props.inert}
      onClick={() => props.navigation.openNewThread()}
      aria-label="New thread"
      data-tooltip="New thread"
    >
      <SquarePen size={20} strokeWidth={1.75} />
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
      data-tooltip={`Back to ${props.target.title}`}
    >
      <X size={18} strokeWidth={2} />
    </Button>
  );
}
