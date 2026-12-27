import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  SidebarControllerSchema,
  SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import type { createSidebarDelegation } from "./delegation.js";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { z } from "zod";
import { handleRenRpcs } from "../rpc.js";
import type { SidebarStore } from "./store.js";

const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({}),
  event: z.unknown(),
});

const delegationSubscription = defineSubscription({
  name: "delegate",
  input: SidebarControllerSchema,
  event: SidebarRequestSchema,
});

export function contributeSidebar(
  store: SidebarStore,
  delegation: ReturnType<typeof createSidebarDelegation>,
) {
  return (server: PluginServerContext) => {
    handleRenRpcs(server, SIDEBAR_PLUGIN_ID, {
      "get-delegation-status": delegation.getDelegationStatus,
      "set-peer-control": delegation.setPeerControl,
      save: (next) => store.save(next),
      reply: delegation.reply,
      folders: delegation.folders,
    });
    server.handle(delegationSubscription, ({ controllerId, linkId }, ctx) =>
      delegation.attach(controllerId, {
        linkId,
        signal: ctx.signal,
        push: (request) => ctx.push(request),
      }),
    );
    server.handle(stateSubscription, async (_input, ctx) =>
      store.subscribe((state) => void ctx.push(state).catch(() => undefined)),
    );
    return () => undefined;
  };
}
