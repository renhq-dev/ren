import type { DaemonClient } from "../daemon-client.js";

export function reconnectWithOrigin(origin: DaemonClient, client: DaemonClient): () => void {
  let dropped = false;
  const reconnect = () => {
    if (!dropped || !origin.isConnected) return;
    dropped = false;
    client.ensureConnected({ verify: true });
  };
  const unsubscribe = origin.subscribeConnectionStatus((state) => {
    if (state.status === "disposed") {
      queueMicrotask(() => void client.close());
      return;
    }
    if (state.status !== "connected") {
      dropped = true;
      return;
    }
    if (!dropped) return;
    if (client.isConnected || client.isConnecting) queueMicrotask(reconnect);
    else reconnect();
  });
  return () => {
    dropped = false;
    unsubscribe();
  };
}
