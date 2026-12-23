import { vi } from "vitest";
import type { PluginRpcClient } from "../lib/daemon/pluginSubscription";

interface FakeSub {
  observer: { update: (message: { type: string; payload: unknown }) => void } | null;
  released: boolean;
  reject: (err: Error) => void;
}

export function fakePluginClient(
  invoke: (pluginId: string, method: string, input: unknown) => Promise<unknown> = async (
    _plugin,
    method,
    input,
  ) => ({
    method,
    input,
  }),
) {
  const subs: FakeSub[] = [];
  const invoked = vi.fn(invoke);
  const listeners = new Set<(state: { status: string }) => void>();
  const client = {
    invokePluginRpc: invoked,
    subscribeConnectionStatus: (fn: (state: { status: string }) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    observePluginRpc: () => {
      const sub: FakeSub = { observer: null, released: false, reject: () => undefined };
      subs.push(sub);
      return {
        subscriptionId: null,
        ready: new Promise((_, reject) => {
          sub.reject = reject;
        }),
        subscribe: (observer: FakeSub["observer"]) => {
          sub.observer = observer;
          return () => undefined;
        },
        release: async () => {
          sub.released = true;
        },
      };
    },
  } as unknown as PluginRpcClient;
  return {
    client,
    subs,
    invoke: invoked,
    push: (event: unknown) =>
      subs[subs.length - 1].observer?.update({
        type: "plugin.rpc.event",
        payload: { subscriptionId: "s", event },
      }),
    fail: (message: string) => subs[subs.length - 1].reject(new Error(message)),
    close: () =>
      subs[subs.length - 1].observer?.update({
        type: "plugin.rpc.closed",
        payload: { subscriptionId: "s", error: "gone" },
      }),
    setStatus: (status: string) => listeners.forEach((fn) => fn({ status })),
  };
}
