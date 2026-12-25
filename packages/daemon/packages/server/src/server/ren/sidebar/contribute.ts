import { defineRpc, defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { z } from "zod";
import type { SidebarStore } from "./store.js";

const saveRpc = defineRpc({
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
    server.handle(saveRpc, (next) => store.save(next));
    server.handle(stateSubscription, async (_input, ctx) =>
      store.subscribe((state) => void ctx.push(state).catch(() => undefined)),
    );
    return () => undefined;
  };
}
