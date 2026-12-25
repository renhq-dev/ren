import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

function startInterval(fn: () => void, intervalMs: number): ReturnType<typeof setInterval> {
  return typeof window !== "undefined"
    ? window.setInterval(fn, intervalMs)
    : globalThis.setInterval(fn, intervalMs);
}

function stopInterval(id: ReturnType<typeof setInterval>): void {
  if (typeof window !== "undefined") window.clearInterval(id);
  else globalThis.clearInterval(id);
}

interface IntervalOptions {
  when?: Accessor<unknown>;
  immediate?: boolean;
}

const isActive = (value: unknown) => value !== false && value !== null && value !== undefined;

export function createInterval(
  callback: () => void,
  intervalMs: number,
  options?: IntervalOptions,
): void {
  const whenOption = options?.when;
  const active = createMemo(() => (whenOption ? whenOption() : true));
  const immediate = options?.immediate ?? false;
  createEffect(() => {
    if (!isActive(active())) return;
    if (immediate) untrack(callback);
    const id = startInterval(callback, intervalMs);
    onCleanup(() => stopInterval(id));
  });
}

export function createSharedClock(intervalMs: number): () => Accessor<number> {
  const [nowMs, setNowMs] = createSignal(0);
  let subscribers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  return () => {
    if (subscribers === 0) {
      setNowMs(Date.now());
      timer = startInterval(() => setNowMs(Date.now()), intervalMs);
    }
    subscribers++;
    onCleanup(() => {
      subscribers--;
      if (subscribers === 0 && timer !== undefined) {
        stopInterval(timer);
        timer = undefined;
      }
    });
    return nowMs;
  };
}
