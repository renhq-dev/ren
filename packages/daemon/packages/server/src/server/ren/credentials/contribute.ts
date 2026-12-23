import type { PluginServerContext } from "@ren/plugin/server";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { createKeyStore, type KeyStore } from "./key-store.js";
import { modeRpc, removeRpc, saveRpc, viewRpc } from "./rpc.js";

export function contributeCredentials(server: PluginServerContext) {
  const stores: Record<ApiKeyHarness, KeyStore> = {
    antigravity: createKeyStore("antigravity"),
    claude: createKeyStore("claude"),
  };
  server.handle(viewRpc, ({ harness }) => stores[harness].view());
  server.handle(saveRpc, ({ harness, apiKey }) => stores[harness].save(apiKey));
  server.handle(removeRpc, ({ harness }) => stores[harness].remove());
  server.handle(modeRpc, ({ harness, mode }) => stores[harness].setMode(mode));
  return () => undefined;
}
