import { DaemonRpcError, type DaemonClient } from "@ren/client/internal/daemon-client";
import { subscribeWithRenewal } from "./subscriptionRenewal";

export type PluginRpcClient = Pick<
  DaemonClient,
  "invokePluginRpc" | "observePluginRpc" | "subscribeConnectionStatus"
>;

export function isDaemonRejection(err: unknown): boolean {
  return err instanceof DaemonRpcError;
}

const RETRY_MS = [5_000, 15_000, 60_000];

export function subscribePlugin(
  client: PluginRpcClient,
  pluginId: string,
  handlers: { onEvent: (event: unknown) => void; onUnavailable?: () => void },
): () => void {
  return subscribeWithRenewal(
    client,
    (lost, _renewed, resetBackoff) => {
      let active = true;
      let released = false;
      let sub: ReturnType<PluginRpcClient["observePluginRpc"]>;
      try {
        sub = client.observePluginRpc(pluginId, "state", {});
      } catch {
        active = false;
        lost();
        return () => {
          released = true;
        };
      }
      const fail = () => {
        if (!active) return;
        active = false;
        lost();
      };
      const stop = sub.subscribe({
        snapshot: () => undefined,
        update: (message) => {
          if (!active) return;
          if (message.type === "plugin.rpc.event") {
            resetBackoff();
            handlers.onEvent((message.payload as { event?: unknown }).event);
          } else if (message.type === "plugin.rpc.closed") {
            fail();
          }
        },
        error: fail,
      });
      sub.ready.catch(fail);
      return () => {
        if (released) return;
        released = true;
        active = false;
        stop();
        void sub.release().catch(() => undefined);
      };
    },
    {
      retryDelaysMs: RETRY_MS,
      ...(handlers.onUnavailable ? { onLost: handlers.onUnavailable } : {}),
    },
  );
}
