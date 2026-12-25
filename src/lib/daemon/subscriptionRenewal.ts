import type { DaemonClient } from "@ren/client/internal/daemon-client";

export function subscribeWithRenewal(
  daemon: Pick<DaemonClient, "subscribeConnectionStatus">,
  open: (lost: () => void, renewed: boolean) => () => void,
): () => void {
  let lost = false;
  let close = () => {};
  const start = (renewed: boolean) => {
    lost = false;
    close = open(() => {
      lost = true;
    }, renewed);
  };
  const off = daemon.subscribeConnectionStatus(({ status }) => {
    if (status !== "connected" || !lost) return;
    close();
    start(true);
  });
  start(false);
  return () => {
    if (typeof off === "function") off();
    close();
  };
}
