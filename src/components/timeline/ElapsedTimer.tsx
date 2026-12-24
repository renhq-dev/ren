import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { createPresenceValue } from "../../lib/motion/presence";
import { STATUS_TIMER_EXIT_MS } from "../../lib/timeline/statusRow";
import { formatElapsedSeconds } from "../../lib/timeline/turns";
import styles from "./ElapsedTimer.module.css";

interface ElapsedClockOptions {
  startedAtMs: () => number | null | undefined;
  resetKey?: () => string | null | undefined;
  minMs?: number;
  exitMs?: number;
}

interface ElapsedClock {
  text: () => string | null;
  exiting: () => boolean;
}

export function createElapsedClock(options: ElapsedClockOptions): ElapsedClock {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const minMs = options.minMs ?? 0;
  const activeStart = () => {
    const start = options.startedAtMs();
    return typeof start === "number" ? start : null;
  };
  const presence = createPresenceValue(
    activeStart,
    () => (prefersReducedMotion() ? 0 : (options.exitMs ?? STATUS_TIMER_EXIT_MS)),
    () => options.resetKey?.(),
  );

  createEffect(() => {
    if (activeStart() === null) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    onCleanup(() => window.clearInterval(id));
  });

  return {
    text: () => {
      const start = presence.value();
      if (start === null) return null;
      const elapsed = nowMs() - start;
      if (minMs > 0 && elapsed < minMs) return null;
      return formatElapsedSeconds(elapsed);
    },
    exiting: () => presence.exiting(),
  };
}

export function ElapsedTimer(props: { clock: ElapsedClock }) {
  return (
    <Show when={props.clock.text() !== null}>
      <span
        class={styles.timer}
        data-state={props.clock.exiting() ? "closed" : "open"}
        aria-hidden={props.clock.exiting() ? "true" : undefined}
      >
        {props.clock.text()}
      </span>
    </Show>
  );
}
