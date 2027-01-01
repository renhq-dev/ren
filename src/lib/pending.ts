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
  const [shownAt, setShownAt] = createSignal<number | null>((prev) => {
    const now = performance.now();
    if (!isBusy()) return prev != null && now - prev < minVisibleMs ? prev : null;
    if (prev != null) return prev;
    const waited = prev === undefined && startedAt !== undefined ? now - startedAt : 0;
    return waited >= delayMs ? now : null;
  });
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  createEffect(
    () => ({ busy: isBusy(), since: shownAt() }),
    ({ busy, since }, prev) => {
      if (busy === (since !== null)) return undefined;
      const now = performance.now();
      const delay =
        since !== null
          ? minVisibleMs - (now - since)
          : delayMs - (!prev && startedAt !== undefined ? now - startedAt : 0);
      const timer = setTimeout(() => setShownAt(busy ? performance.now() : null), delay);
      return () => clearTimeout(timer);
    },
  );
  return () => !disposed && shownAt() !== null;
}
