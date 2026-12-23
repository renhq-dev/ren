import type { ApiKeyHarness, HarnessKeyMode, HarnessKeyView } from "@ren/protocol/ren/credentials";
import type { DaemonRpcClient } from "../lib/daemon/daemonRpc";

const SWITCHED_AT = "2026-12-18T11:30:00.000Z";

export interface FakeKeyState {
  key: string | null;
  mode: HarnessKeyMode;
  failMode?: boolean;
}

export function fakeKeyHost(
  harness: ApiKeyHarness,
  state: FakeKeyState,
  order: string[] = [],
): { admin: DaemonRpcClient } {
  const view = (): HarnessKeyView => ({
    hasKey: Boolean(state.key),
    hint: state.key ? `…${state.key.slice(-4)}` : null,
    mode: state.mode,
    keySince: state.mode === "key" ? SWITCHED_AT : null,
  });
  const setMode = (mode: HarnessKeyMode) => {
    const changed = state.mode !== mode;
    state.mode = mode;
    order.push(`mode:${mode}`);
    return { ...view(), changed };
  };
  const fail = (message: string): never => {
    throw new Error(
      `Request failed: ${message} requestType=plugin.rpc.invoke.request code=handler_error`,
    );
  };
  return {
    admin: {
      invokePluginRpc: async (pluginId, method, raw) => {
        const input = raw as { harness: string; apiKey: string; mode: HarnessKeyMode };
        if (pluginId !== "ren-credentials" || input.harness !== harness)
          return fail(`Plugin is not available: ${pluginId}`);
        if (method === "view") return view();
        if (method === "save") {
          if (input.apiKey === "bad-key-0000") return fail("Gemini rejected the API key.");
          state.key = input.apiKey;
          return view();
        }
        if (method === "remove") {
          const changed = state.mode === "key";
          state.key = null;
          state.mode = "subscription";
          return { ...view(), changed };
        }
        if (state.failMode) return fail("Couldn't save the change.");
        if (input.mode === "key" && !state.key) return fail("Save an API key first.");
        return setMode(input.mode);
      },
    },
  };
}
