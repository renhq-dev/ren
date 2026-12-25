import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { z } from "zod";
import { defineRenRpc, handleRenRpcs, renRpc } from "../rpc.js";
import type { SidebarStore } from "./store.js";

const saveRpc = defineRenRpc(SIDEBAR_PLUGIN_ID, {
  name: "save",
  input: z.looseObject({ rev: z.number() }),
  output: z.unknown(),
});

const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({}),
  event: z.unknown(),
});

export function contributeSidebar(store: SidebarStore) {
  return (server: PluginServerContext) => {
    handleRenRpcs(server, SIDEBAR_PLUGIN_ID, {
      save: renRpc(saveRpc, (next) => store.save(next)),
    });
    server.handle(stateSubscription, async (_input, ctx) =>
      store.subscribe((state) => void ctx.push(state).catch(() => undefined)),
    );
    return () => undefined;
  };
}
