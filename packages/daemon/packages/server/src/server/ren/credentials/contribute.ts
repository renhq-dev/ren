import type { PluginServerContext } from "@ren/plugin/server";
import { CREDENTIALS_PLUGIN_ID, type ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { handleRenRpcs } from "../rpc.js";
import { createKeyStore, type KeyStore } from "./key-store.js";

export function contributeCredentials(server: PluginServerContext) {
  const stores: Record<ApiKeyHarness, KeyStore> = {
    antigravity: createKeyStore("antigravity"),
    claude: createKeyStore("claude"),
  };
  handleRenRpcs(server, CREDENTIALS_PLUGIN_ID, {
    view: ({ harness }) => stores[harness].view(),
    save: ({ harness, apiKey }) => stores[harness].save(apiKey),
    remove: ({ harness }) => stores[harness].remove(),
    mode: ({ harness, mode }) => stores[harness].setMode(mode),
  });
  return () => undefined;
}
