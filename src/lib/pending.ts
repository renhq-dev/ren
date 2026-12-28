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
export const PENDING_MIN_VISIBLE_MS = 525;
export const PANE_LOADING_DELAY_MS = 550;
export const AMBIENT_LOADING_DELAY_MS = 750;
export const SLOW_LOADING_DELAY_MS = 2500;
export const RECONNECT_NOTICE_DELAY_MS = 650;
export const PEER_RECONNECT_NOTICE_DELAY_MS = 2_000;

export interface DelayedPendingOptions {
  minVisibleMs?: number;
}

export const LoadingStartContext = createContext<Accessor<number | undefined>>(() => undefined);

export const useLoadingStart = () => untrack(useContext(LoadingStartContext));

export function createDelayedPending(
  busy: Accessor<boolean>,
  delayMs = ACTION_PENDING_DELAY_MS,
  startedAt?: number,
  options?: DelayedPendingOptions,
): Accessor<boolean> {
  const isBusy = createMemo(busy);
  const minVisibleMs = options?.minVisibleMs ?? 0;
  const initialBusy = untrack(isBusy);
  let waitedMs = startedAt !== undefined && initialBusy ? performance.now() - startedAt : 0;
  const initiallyShown = initialBusy && waitedMs >= delayMs;
  const [shown, setShown] = createSignal(initiallyShown);
  let shownAt: number | null = initiallyShown ? performance.now() : null;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    clearTimeout(showTimer);
    showTimer = undefined;
    clearTimeout(holdTimer);
    holdTimer = undefined;
  };

  onCleanup(() => {
    clearTimers();
    shownAt = null;
    setShown(false);
  });

  createEffect(() => {
    const active = isBusy();
    const remainingMs = delayMs - waitedMs;
    waitedMs = 0;
    if (active) {
      clearTimeout(holdTimer);
      holdTimer = undefined;
      if (untrack(shown)) return;
      if (remainingMs <= 0) {
        shownAt = performance.now();
        setShown(true);
        return;
      }
      clearTimeout(showTimer);
      showTimer = setTimeout(() => {
        showTimer = undefined;
        shownAt = performance.now();
        setShown(true);
      }, remainingMs);
      return;
    }
    clearTimeout(showTimer);
    showTimer = undefined;
    if (!untrack(shown)) {
      shownAt = null;
      return;
    }
    const holdRemainingMs =
      minVisibleMs > 0 && shownAt !== null ? minVisibleMs - (performance.now() - shownAt) : 0;
    if (holdRemainingMs <= 0) {
      clearTimeout(holdTimer);
      holdTimer = undefined;
      shownAt = null;
      setShown(false);
      return;
    }
    if (holdTimer === undefined) {
      holdTimer = setTimeout(() => {
        holdTimer = undefined;
        shownAt = null;
        setShown(false);
      }, holdRemainingMs);
    }
  });

  if (minVisibleMs > 0) return shown;
  return () => isBusy() && shown();
}
