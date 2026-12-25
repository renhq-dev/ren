import type { PluginServerContext } from "@ren/plugin/server";
import { CREDENTIALS_PLUGIN_ID, type ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { handleRenRpcs, renRpc } from "../rpc.js";
import { createKeyStore, type KeyStore } from "./key-store.js";
import { modeRpc, removeRpc, saveRpc, viewRpc } from "./rpc.js";

export function contributeCredentials(server: PluginServerContext) {
  const stores: Record<ApiKeyHarness, KeyStore> = {
    antigravity: createKeyStore("antigravity"),
    claude: createKeyStore("claude"),
  };
  handleRenRpcs(server, CREDENTIALS_PLUGIN_ID, {
    view: renRpc(viewRpc, ({ harness }) => stores[harness].view()),
    save: renRpc(saveRpc, ({ harness, apiKey }) => stores[harness].save(apiKey)),
    remove: renRpc(removeRpc, ({ harness }) => stores[harness].remove()),
    mode: renRpc(modeRpc, ({ harness, mode }) => stores[harness].setMode(mode)),
  });
  return () => undefined;
}
