import { DaemonRpcError, type DaemonClient } from "@ren/client/internal/daemon-client";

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
  let disposed = false;
  let attempt = 0;
  let token = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let release: (() => void) | null = null;
  let dropped = false;

  const reset = () => {
    token += 1;
    if (retry) clearTimeout(retry);
    retry = null;
    release?.();
    release = null;
    return token;
  };

  const fail = (owner: number) => {
    if (disposed || owner !== token) return;
    const next = reset();
    handlers.onUnavailable?.();
    const delay = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    attempt += 1;
    retry = setTimeout(() => {
      retry = null;
      if (next === token) start();
    }, delay);
  };

  function start() {
    if (disposed) return;
    const owner = reset();
    let sub: ReturnType<PluginRpcClient["observePluginRpc"]>;
    try {
      sub = client.observePluginRpc(pluginId, "state", {});
    } catch {
      fail(owner);
      return;
    }
    let closed = false;
    const stop = sub.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (closed || owner !== token) return;
        if (message.type === "plugin.rpc.event") {
          attempt = 0;
          handlers.onEvent((message.payload as { event?: unknown }).event);
        } else if (message.type === "plugin.rpc.closed") {
          closed = true;
          fail(owner);
        }
      },
      error: () => {
        if (closed) return;
        closed = true;
        fail(owner);
      },
    });
    release = () => {
      closed = true;
      stop();
      void sub.release().catch(() => undefined);
    };
    sub.ready.catch(() => {
      if (closed) return;
      closed = true;
      fail(owner);
    });
  }

  const offStatus = client.subscribeConnectionStatus((state) => {
    if (state.status !== "connected") {
      dropped = true;
      return;
    }
    if (!dropped) return;
    dropped = false;
    attempt = 0;
    if (retry) start();
  });
  start();
  return () => {
    disposed = true;
    offStatus();
    reset();
  };
}
