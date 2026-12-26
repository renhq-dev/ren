import type { DaemonClient } from "@ren/client/internal/daemon-client";

export function subscribeWithRenewal(
  daemon: Pick<DaemonClient, "subscribeConnectionStatus">,
  open: (lost: () => void, renewed: boolean) => () => void,
): () => void {
  let disposed = false;
  let lost = false;
  let generation = 0;
  let close = () => {};
  const start = (renewed: boolean) => {
    if (disposed) return;
    const gen = ++generation;
    lost = false;
    const nextClose = open(() => {
      if (!disposed && gen === generation) lost = true;
    }, renewed);
    if (gen !== generation) {
      nextClose();
      return;
    }
    close = nextClose;
  };
  const off = daemon.subscribeConnectionStatus(({ status }) => {
    if (disposed || status !== "connected" || !lost) return;
    const prevClose = close;
    close = () => {};
    prevClose();
    start(true);
  });
  start(false);
  return () => {
    if (disposed) return;
    disposed = true;
    generation++;
    if (typeof off === "function") off();
    const prevClose = close;
    close = () => {};
    prevClose();
  };
}
