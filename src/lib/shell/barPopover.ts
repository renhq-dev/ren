import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import { createDeferredClose } from "../interaction/dialog";

type BarPopover = "title" | "rightSidebar" | "context";

interface BarPopoverControllerOptions {
  hasRightSidebarContent: () => boolean;
  rightSidebarDockable: () => boolean;
  leftSidebarVisible: () => boolean;
  readyThreadId: () => string | undefined;
}

export function createBarPopoverController(options: BarPopoverControllerOptions) {
  const [barPopover, setName] = createSignal<BarPopover | null>(null);
  const [barPopoverMotion, setMotion] = createSignal<"none">();
  const [barPopoverByKeyboard, setByKeyboard] = createSignal(false);
  const [barPopoverReturnFocus, setReturnFocus] = createSignal<HTMLElement | null>(null);
  const deferredClose = createDeferredClose();

  const close = (name?: BarPopover) => {
    setName((current) => (name === undefined || current === name ? null : current));
  };

  const closeStaleRightSidebar = createMemo(
    () => !options.hasRightSidebarContent() && barPopover() === "rightSidebar",
  );

  createEffect(closeStaleRightSidebar, (shouldClose) => {
    if (!shouldClose) return;
    deferredClose.cancel();
    close("rightSidebar");
  });

  createEffect(
    () => [options.rightSidebarDockable(), options.leftSidebarVisible()] as const,
    () => {
      deferredClose.cancel();
      close();
    },
    { defer: true },
  );

  createEffect(
    options.readyThreadId,
    () => {
      const current = untrack(barPopover);
      if (current === "rightSidebar") {
        deferredClose.schedule(() => close("rightSidebar"));
        return;
      }
      deferredClose.cancel();
      if (current !== null) close();
    },
    { defer: true },
  );

  const setBarPopoverOpen = (
    name: BarPopover,
    open: boolean,
    motion?: "none",
    byKeyboard?: boolean,
    returnFocus?: HTMLElement | null,
  ) => {
    deferredClose.cancel();
    if (open) {
      setName(name);
      setMotion(motion);
      setByKeyboard(byKeyboard ?? motion === "none");
      setReturnFocus(returnFocus ?? null);
    } else {
      if (motion) setMotion(motion);
      close(name);
    }
  };

  return {
    barPopover,
    barPopoverMotion,
    barPopoverByKeyboard,
    barPopoverReturnFocus,
    setBarPopoverOpen,
  };
}
