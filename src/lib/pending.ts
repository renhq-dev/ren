import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";

export const ACTION_PENDING_DELAY_MS = 400;
export const PANE_LOADING_DELAY_MS = 550;
export const AMBIENT_LOADING_DELAY_MS = 750;
export const SLOW_LOADING_DELAY_MS = 2500;
export const RECONNECT_NOTICE_DELAY_MS = 650;

export const LoadingStartContext = createContext<Accessor<number | undefined>>(() => undefined);

export const useLoadingStart = () => untrack(useContext(LoadingStartContext));

export function createDelayedPending(
  busy: Accessor<boolean>,
  delayMs = ACTION_PENDING_DELAY_MS,
  startedAt?: number,
): Accessor<boolean> {
  const isBusy = createMemo(busy);
  let waitedMs = startedAt !== undefined && untrack(isBusy) ? performance.now() - startedAt : 0;
  const [elapsed, setElapsed] = createSignal(waitedMs >= delayMs);
  createEffect(() => {
    const remainingMs = delayMs - waitedMs;
    waitedMs = 0;
    if (!isBusy()) {
      setElapsed(false);
      return;
    }
    const timer = remainingMs > 0 ? setTimeout(() => setElapsed(true), remainingMs) : undefined;
    onCleanup(() => {
      clearTimeout(timer);
      setElapsed(false);
    });
  });
  return () => isBusy() && elapsed();
}
