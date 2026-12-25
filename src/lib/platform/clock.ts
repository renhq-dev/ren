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

export interface IntervalOptions {
  enabled?: Accessor<boolean>;
  immediate?: boolean;
}

export function createInterval(
  callback: () => void,
  intervalMs: number,
  options?: IntervalOptions,
): void {
  const enabledOption = options?.enabled;
  const isEnabled = createMemo(() => enabledOption?.() ?? true);
  const immediate = options?.immediate ?? false;
  createEffect(() => {
    if (!isEnabled()) return;
    if (immediate) untrack(callback);
    const id = startInterval(callback, intervalMs);
    onCleanup(() => stopInterval(id));
  });
}

export function createSharedClock(
  intervalMs: number,
  now: () => number = () => Date.now(),
): () => Accessor<number> {
  const [nowMs, setNowMs] = createSignal(0);
  let subscribers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  return () => {
    if (subscribers === 0) {
      setNowMs(now());
      timer = startInterval(() => setNowMs(now()), intervalMs);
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
