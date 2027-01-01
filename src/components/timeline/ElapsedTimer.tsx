import { createMemo, createSignal, Show } from "solid-js";
import { prefersReducedMotion } from "../../lib/platform/media";
import { createPresenceValue } from "../../lib/motion/presence";
import { createInterval } from "../../lib/platform/clock";
import { STATUS_TIMER_EXIT_MS } from "../../lib/timeline/statusRow";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import styles from "./ElapsedTimer.module.css";

interface ElapsedClockOptions {
  startedAtMs: () => number | null | undefined;
  resetKey?: () => string | null | undefined;
  minMs?: number;
  frozen?: () => boolean | undefined;
  exitMs?: number;
}

interface ElapsedClock {
  text: () => string | null;
  exiting: () => boolean;
}

export function createElapsedClock(options: ElapsedClockOptions): ElapsedClock {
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

  const ticking = createMemo(() => (options.frozen?.() ? null : activeStart()));
  const [nowMs, setNowMs] = createSignal<number>((prev) =>
    ticking() === null && prev !== undefined ? prev : Date.now(),
  );
  createInterval(() => setNowMs(Date.now()), 1000, { when: ticking });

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
        data-minutes={formatElapsedSeconds((59 * 60 + 59) * 1000)}
        data-hours={formatElapsedSeconds((23 * 60 + 59) * 60_000)}
        data-state={props.clock.exiting() ? "closed" : "open"}
        aria-hidden={props.clock.exiting() ? "true" : undefined}
      >
        {props.clock.text()}
      </span>
    </Show>
  );
}
