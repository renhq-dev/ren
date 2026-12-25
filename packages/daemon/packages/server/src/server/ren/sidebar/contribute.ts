import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { z } from "zod";
import { handleRenRpcs } from "../rpc.js";
import type { SidebarStore } from "./store.js";

const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({}),
  event: z.unknown(),
});

export function contributeSidebar(store: SidebarStore) {
  return (server: PluginServerContext) => {
    handleRenRpcs(server, SIDEBAR_PLUGIN_ID, {
      save: (next) => store.save(next),
    });
    server.handle(stateSubscription, async (_input, ctx) =>
      store.subscribe((state) => void ctx.push(state).catch(() => undefined)),
    );
    return () => undefined;
  };
}
