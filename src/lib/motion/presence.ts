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

interface PresenceController extends PresenceState {
  setOpen: (isOpen: boolean, exitMs: number) => void;
  pauseExit: () => void;
  finishExit: () => void;
  reset: (isOpen: boolean) => void;
  dispose: () => void;
}

export function createPresenceController(initialOpen: boolean): PresenceController {
  const [phase, setPhase] = createSignal<PresencePhase>(initialOpen ? "instant" : "closed");
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const stopExitTimer = () => {
    if (exitTimer === undefined) return;
    clearTimeout(exitTimer);
    exitTimer = undefined;
  };

  const mounted = () => phase() !== "closed";
  const visible = () => phase() === "open" || phase() === "instant";

  return {
    mounted,
    visible,
    exiting: () => phase() === "exiting",
    animated: () => phase() === "open",
    setOpen(isOpen, exitMs) {
      if (!isOpen && exitMs > 0 && untrack(phase) === "exiting") return;
      stopExitTimer();
      if (isOpen) {
        if (!untrack(visible)) setPhase("open");
      } else if (exitMs <= 0 || !untrack(mounted)) {
        setPhase("closed");
      } else {
        setPhase("exiting");
        exitTimer = setTimeout(() => {
          exitTimer = undefined;
          setPhase("closed");
        }, exitMs);
      }
    },
    pauseExit() {
      if (untrack(phase) !== "exiting") return;
      stopExitTimer();
    },
    finishExit() {
      if (untrack(phase) !== "exiting") return;
      stopExitTimer();
      setPhase("closed");
    },
    reset(isOpen) {
      stopExitTimer();
      setPhase(isOpen ? "instant" : "closed");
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
  createEffect(() => controller.setOpen(open(), resolveExitMs(exitMs)));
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
  const [cached, setCached] = createSignal<T | null>(initial);
  const controller = createPresenceController(initial !== null);
  let prevKey = resetKey && untrack(resetKey);

  createEffect(() => {
    const current = source() ?? null;
    const nextKey = resetKey?.();
    const keyChanged = nextKey !== prevKey;
    prevKey = nextKey;

    if (keyChanged || current !== null) setCached(() => current);
    if (keyChanged) controller.reset(current !== null);
    else controller.setOpen(current !== null, resolveExitMs(exitMs));
  });

  createEffect(() => {
    if (!controller.mounted()) setCached(null);
  });

  onCleanup(controller.dispose);

  return {
    value: () => (controller.mounted() ? cached() : null),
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
  const [entered, setEntered] = createSignal(false);
  const mounted = createMemo(() => options.mounted());
  const visible = createMemo(() => options.visible());
  createRenderEffect(() => {
    if (!mounted()) {
      setEntered(false);
      return;
    }
    if (!visible() || untrack(entered)) return;
    if (untrack(options.immediate)) {
      setEntered(true);
      return;
    }
    onCleanup(afterFirstPaint(() => setEntered(true)));
  });
  return () => visible() && entered();
}
