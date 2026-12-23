import type { DaemonClient } from "../daemon-client.js";

export function reconnectWithOrigin(origin: DaemonClient, client: DaemonClient): () => void {
  let dropped = false;
  return origin.subscribeConnectionStatus((state) => {
    if (state.status === "disposed") {
      queueMicrotask(() => void client.close());
      return;
    }
    if (state.status !== "connected") {
      dropped = true;
      return;
    }
    if (!dropped) return;
    dropped = false;
    client.ensureConnected({ verify: true });
  });
}
