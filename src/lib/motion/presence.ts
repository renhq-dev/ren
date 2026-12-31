import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

export const PRESENCE_EXIT_MS = 160;
export const MODAL_EXIT_MS = 190;
export const PROMOTE_EXIT_MS = 250;
export const SHEET_EXIT_MS = 320;

type PresencePhase = "closed" | "instant" | "open" | "exiting";

export interface PresenceState {
  mounted: Accessor<boolean>;
  visible: Accessor<boolean>;
  exiting: Accessor<boolean>;
  animated: Accessor<boolean>;
}

interface PresenceValueState<T> extends Omit<PresenceState, "mounted"> {
  value: Accessor<T | null>;
}

export function createPresenceController(initialOpen: boolean) {
  let currentPhase: PresencePhase = initialOpen ? "instant" : "closed";
  const [phase, setPhase] = createSignal<PresencePhase>(currentPhase);
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const stopExitTimer = () => {
    if (exitTimer === undefined) return;
    clearTimeout(exitTimer);
    exitTimer = undefined;
  };
  const updatePhase = (next: PresencePhase) => {
    if (next === currentPhase) return;
    currentPhase = next;
    setPhase(next);
  };

  const mounted = () => phase() !== "closed";
  const visible = () => phase() === "open" || phase() === "instant";

  return {
    mounted,
    visible,
    exiting: () => phase() === "exiting",
    animated: () => phase() === "open",
    setOpen(isOpen: boolean, exitMs: number) {
      if (!isOpen && exitMs > 0 && currentPhase === "exiting") return;
      stopExitTimer();
      if (isOpen) {
        if (currentPhase !== "open" && currentPhase !== "instant") updatePhase("open");
      } else if (exitMs <= 0 || currentPhase === "closed") {
        updatePhase("closed");
      } else {
        updatePhase("exiting");
        exitTimer = setTimeout(() => {
          exitTimer = undefined;
          updatePhase("closed");
        }, exitMs);
      }
    },
    pauseExit() {
      if (currentPhase !== "exiting") return;
      stopExitTimer();
    },
    finishExit(this: void) {
      if (currentPhase !== "exiting") return;
      stopExitTimer();
      updatePhase("closed");
    },
    reset(isOpen: boolean) {
      stopExitTimer();
      updatePhase(isOpen ? "instant" : "closed");
    },
    dispose: stopExitTimer,
  };
}

function resolveExitMs(exitMs: number | (() => number)): number {
  return typeof exitMs === "function" ? exitMs() : exitMs;
}

export function createPresence(
  open: () => boolean,
  exitMs: number | (() => number) = PRESENCE_EXIT_MS,
): PresenceState {
  const controller = createPresenceController(untrack(open));
  createEffect(
    () => [open(), resolveExitMs(exitMs)] as const,
    ([isOpen, ms]) => controller.setOpen(isOpen, ms),
  );
  onCleanup(controller.dispose);
  return controller;
}

export function createDisclosurePresence(open: () => boolean) {
  const presence = createPresence(open, 0);
  return {
    mounted: presence.mounted,
    enter: () => (presence.animated() ? "true" : undefined),
  };
}

export function createPresenceValue<T>(
  source: () => T | null | undefined,
  exitMs: number | (() => number) = PRESENCE_EXIT_MS,
  resetKey?: () => unknown,
): PresenceValueState<T> {
  const initial = untrack(source) ?? null;
  const [cached, setCached] = createSignal<{ value: T | null }>({ value: initial });
  const controller = createPresenceController(initial !== null);
  let prevKey = resetKey && untrack(resetKey);

  createEffect(
    () => [source() ?? null, resetKey?.(), resolveExitMs(exitMs)] as const,
    ([current, nextKey, ms]) => {
      const keyChanged = nextKey !== prevKey;
      prevKey = nextKey;

      if (keyChanged || current !== null) setCached({ value: current });
      if (keyChanged) controller.reset(current !== null);
      else controller.setOpen(current !== null, ms);
    },
  );

  createEffect(
    controller.mounted,
    (isMounted) => {
      if (!isMounted) setCached({ value: null });
    },
    { defer: true },
  );

  onCleanup(controller.dispose);

  return {
    value: () => (controller.mounted() ? cached().value : null),
    visible: controller.visible,
    exiting: controller.exiting,
    animated: controller.animated,
  };
}

export function afterFirstPaint(run: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(run);
  });
  return () => cancelAnimationFrame(frame);
}

export function createEnterPhase(options: {
  mounted: Accessor<boolean>;
  visible: Accessor<boolean>;
  immediate: () => boolean;
}): Accessor<boolean> {
  let isEntered = false;
  const [entered, setEntered] = createSignal(false, { ownedWrite: true });
  const updateEntered = (next: boolean) => {
    isEntered = next;
    setEntered(next);
  };
  const mounted = createMemo(() => options.mounted());
  const visible = createMemo(() => options.visible());
  createRenderEffect(
    () => [mounted(), visible()] as const,
    ([isMounted, isVisible]) => {
      if (!isMounted) {
        updateEntered(false);
        return undefined;
      }
      if (!isVisible || isEntered) return undefined;
      if (untrack(options.immediate)) {
        updateEntered(true);
        return undefined;
      }
      return afterFirstPaint(() => updateEntered(true));
    },
  );
  return () => visible() && entered();
}
