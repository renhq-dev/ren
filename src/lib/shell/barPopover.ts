import { createEffect, createMemo, createSignal, on } from "solid-js";
import { createDeferredClose } from "../interaction/dialog";

export type BarPopover = "title" | "rightSidebar";

export type BarPopoverState =
  | {
      kind: "closed";
      motion: "none" | undefined;
      lastByKeyboard: boolean;
      lastReturnFocus: HTMLElement | null;
    }
  | {
      kind: "open";
      name: BarPopover;
      motion: "none" | undefined;
      byKeyboard: boolean;
      returnFocus: HTMLElement | null;
    };

export type BarPopoverEvent =
  | {
      type: "open";
      name: BarPopover;
      motion: "none" | undefined;
      byKeyboard: boolean;
      returnFocus: HTMLElement | null;
    }
  | {
      type: "close";
      name?: BarPopover | undefined;
      motion?: "none" | undefined;
    };

export const INITIAL_BAR_POPOVER: BarPopoverState = {
  kind: "closed",
  motion: undefined,
  lastByKeyboard: false,
  lastReturnFocus: null,
};

export function reduceBarPopover(prev: BarPopoverState, event: BarPopoverEvent): BarPopoverState {
  if (event.type === "open") {
    return {
      kind: "open",
      name: event.name,
      motion: event.motion,
      byKeyboard: event.byKeyboard,
      returnFocus: event.returnFocus,
    };
  }
  const nextMotion = event.motion !== undefined ? event.motion : prev.motion;
  if (prev.kind === "closed") {
    return nextMotion === prev.motion ? prev : { ...prev, motion: nextMotion };
  }
  if (event.name !== undefined && prev.name !== event.name) {
    return nextMotion === prev.motion ? prev : { ...prev, motion: nextMotion };
  }
  return {
    kind: "closed",
    motion: nextMotion,
    lastByKeyboard: prev.byKeyboard,
    lastReturnFocus: prev.returnFocus,
  };
}

interface BarPopoverControllerOptions {
  hasRightSidebarContent: () => boolean;
  rightSidebarDockable: () => boolean;
  leftSidebarVisible: () => boolean;
  readyThreadId: () => string | undefined;
}

export function createBarPopoverController(options: BarPopoverControllerOptions) {
  const [state, setState] = createSignal<BarPopoverState>(INITIAL_BAR_POPOVER);
  const deferredClose = createDeferredClose();

  const dispatch = (event: BarPopoverEvent) => setState((prev) => reduceBarPopover(prev, event));

  const barPopover = createMemo<BarPopover | null>(() => {
    const current = state();
    return current.kind === "open" ? current.name : null;
  });
  const barPopoverMotion = createMemo<"none" | undefined>(() => state().motion);
  const barPopoverByKeyboard = createMemo(() => {
    const current = state();
    return current.kind === "open" ? current.byKeyboard : current.lastByKeyboard;
  });
  const barPopoverReturnFocus = createMemo<HTMLElement | null>(() => {
    const current = state();
    return current.kind === "open" ? current.returnFocus : current.lastReturnFocus;
  });

  createEffect(() => {
    if (!options.hasRightSidebarContent() && barPopover() === "rightSidebar") {
      deferredClose.cancel();
      dispatch({ type: "close", name: "rightSidebar" });
    }
  });

  createEffect(
    on(
      [options.rightSidebarDockable, options.leftSidebarVisible],
      () => {
        deferredClose.cancel();
        dispatch({ type: "close" });
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      options.readyThreadId,
      () => {
        const current = barPopover();
        if (current === "rightSidebar") {
          deferredClose.schedule(() => dispatch({ type: "close", name: "rightSidebar" }));
          return;
        }
        deferredClose.cancel();
        if (current !== null) dispatch({ type: "close" });
      },
      { defer: true },
    ),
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
      dispatch({
        type: "open",
        name,
        motion,
        byKeyboard: byKeyboard ?? motion === "none",
        returnFocus: returnFocus ?? null,
      });
      return;
    }
    dispatch({ type: "close", name, motion });
  };

  return {
    barPopover,
    barPopoverMotion,
    barPopoverByKeyboard,
    barPopoverReturnFocus,
    setBarPopoverOpen,
  };
}
