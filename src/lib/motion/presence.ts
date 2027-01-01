import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";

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
  pauseExit: () => void;
  finishExit: () => void;
}

interface PresenceValueState<T> extends Omit<PresenceState, "mounted"> {
  value: Accessor<T | null>;
}

function resolveExitMs(exitMs: number | (() => number)): number {
  return typeof exitMs === "function" ? exitMs() : exitMs;
}

export function createPresence(
  open: () => boolean,
  exitMs: number | (() => number) = PRESENCE_EXIT_MS,
): PresenceState {
  const presence = createPresenceValue(() => open() || null, exitMs);
  return {
    mounted: () => presence.value() !== null,
    visible: presence.visible,
    exiting: presence.exiting,
    animated: presence.animated,
    pauseExit: presence.pauseExit,
    finishExit: presence.finishExit,
  };
}

export function createPresenceValue<T>(
  source: () => T | null | undefined,
  exitMs: number | (() => number) = PRESENCE_EXIT_MS,
  resetKey?: () => unknown,
): PresenceValueState<T> {
  type Frame = { key: unknown; value: T | null; phase: PresencePhase; delay: number };
  const [frame, setFrame] = createSignal((prev?: Frame): Frame => {
    const key = resetKey?.();
    const value = source() ?? null;
    const reset = !prev || key !== prev.key;
    if (value !== null) {
      const phase = reset || prev.phase === "instant" ? "instant" : "open";
      return { key, value, phase, delay: 0 };
    }
    if (!reset && prev.value !== null) {
      const delay = resolveExitMs(exitMs);
      if (delay > 0) {
        if (prev.phase === "exiting") return prev;
        return { ...prev, phase: "exiting", delay };
      }
    }
    return { key, value: null, phase: "closed", delay: 0 };
  });
  createEffect(frame, ({ key, delay }) => {
    if (!delay) return undefined;
    const timer = setTimeout(
      () => setFrame({ key, value: null, phase: "closed", delay: 0 }),
      delay,
    );
    return () => clearTimeout(timer);
  });
  return {
    value: () => frame().value,
    visible: () => frame().phase === "instant" || frame().phase === "open",
    exiting: () => frame().phase === "exiting",
    animated: () => frame().phase === "open",
    pauseExit: () => {
      setFrame((prev) => (prev.phase === "exiting" ? { ...prev, delay: 0 } : prev));
    },
    finishExit: () => {
      setFrame((prev) =>
        prev.phase === "exiting" ? { ...prev, phase: "closed", value: null, delay: 0 } : prev,
      );
    },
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
  const mounted = createMemo(options.mounted);
  const visible = createMemo(options.visible);
  const [entered, setEntered] = createSignal<boolean>(
    (prev = false) => mounted() && (prev || (visible() && options.immediate())),
  );
  createEffect(
    () => mounted() && visible() && !entered(),
    (waiting) => (waiting ? afterFirstPaint(() => setEntered(true)) : undefined),
  );
  return () => visible() && entered();
}
