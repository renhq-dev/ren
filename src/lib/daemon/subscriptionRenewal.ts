import type { OwnedSubscription, SubscriptionObserver } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";

export interface RenewalOptions {
  retryDelaysMs?: readonly number[];
  onLost?: () => void;
}

export function subscribeWithRenewal(
  daemon: Pick<DaemonClient, "subscribeConnectionStatus">,
  open: (lost: () => void, renewed: boolean, resetBackoff: () => void) => () => void,
  options?: RenewalOptions,
): () => void {
  const delays = options?.retryDelaysMs;
  const hasRetry = Boolean(delays && delays.length > 0);
  let disposed = false;
  let lost = false;
  let dropped = false;
  let generation = 0;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let close = () => {};

  const clearRetry = () => {
    if (!retry) return;
    clearTimeout(retry);
    retry = null;
  };

  const closeActive = () => {
    const prev = close;
    close = () => {};
    prev();
  };

  const isDisposed = () => disposed;
  const isLost = () => lost;

  const start = (renewed: boolean) => {
    if (isDisposed()) return;
    clearRetry();
    closeActive();
    const gen = ++generation;
    lost = false;
    const markLost = () => {
      if (isDisposed() || gen !== generation || isLost()) return;
      lost = true;
      if (hasRetry) closeActive();
      options?.onLost?.();
      if (isDisposed() || gen !== generation || dropped || !hasRetry || !delays) return;
      const delay = delays[Math.min(attempt, delays.length - 1)] ?? delays[delays.length - 1] ?? 0;
      attempt += 1;
      retry = setTimeout(() => {
        retry = null;
        if (!isDisposed() && gen === generation && isLost()) start(true);
      }, delay);
    };
    const nextClose = open(markLost, renewed, () => {
      if (!isDisposed() && gen === generation) attempt = 0;
    });
    if (isDisposed() || gen !== generation || (isLost() && hasRetry)) {
      nextClose();
      return;
    }
    close = nextClose;
  };

  const off = daemon.subscribeConnectionStatus(({ status }) => {
    if (disposed) return;
    if (status !== "connected") {
      dropped = true;
      clearRetry();
      return;
    }
    if (hasRetry) {
      if (!dropped) return;
      dropped = false;
      attempt = 0;
      if (lost) start(true);
      return;
    }
    dropped = false;
    if (lost) start(true);
  });

  start(false);
  return () => {
    if (disposed) return;
    disposed = true;
    generation++;
    clearRetry();
    if (typeof off === "function") off();
    closeActive();
  };
}

export function observeWithRenewal<T>(
  daemon: DaemonClient,
  observe: () => OwnedSubscription<T>,
  observer: SubscriptionObserver<T>,
  retry = true,
): () => void {
  return subscribeWithRenewal(
    daemon,
    (lost, _renewed, resetBackoff) => {
      const fail = (err: unknown) => {
        lost();
        observer.error?.(err);
      };
      let sub: OwnedSubscription<T>;
      try {
        sub = observe();
      } catch (err) {
        fail(err);
        return () => {};
      }
      const off = sub.subscribe({
        snapshot: (snapshot) => {
          resetBackoff();
          observer.snapshot(snapshot);
        },
        update: (msg) => observer.update(msg),
        error: fail,
      });
      return () => {
        off();
        void sub.release().catch(() => {});
      };
    },
    retry ? { retryDelaysMs: [1000, 2000, 4000, 8000, 16000, 30000] } : undefined,
  );
}
