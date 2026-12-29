import { AsyncLocalStorage } from "node:async_hooks";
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

export function isSidebarDelegation(pluginId: string, method: string): boolean {
  return pluginId === SIDEBAR_PLUGIN_ID && (method === "delegate" || method === "reply");
}

export const sidebarCaller = new AsyncLocalStorage<object>();

function caller() {
  const socket = sidebarCaller.getStore();
  if (!socket) throw new Error("Sidebar delegation requires a direct daemon link.");
  return socket;
}

const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({}),
  event: z.unknown(),
});

const delegationSubscription = defineSubscription({
  name: "delegate",
  input: SidebarControllerSchema,
  event: z.union([z.literal("attached"), SidebarRequestSchema]),
});

export function contributeSidebar(
  store: SidebarStore,
  delegation: ReturnType<typeof createSidebarDelegation>,
) {
  return (server: PluginServerContext) => {
    handleRenRpcs(server, SIDEBAR_PLUGIN_ID, {
      "get-delegation-status": delegation.getDelegationStatus,
      "release-controller": ({ controllerId }) => delegation.releaseController(controllerId),
      "set-peer-control": delegation.setPeerControl,
      save: (next) => store.save(next),
      reply: (input) => delegation.reply(input, caller()),
    });
    server.handle(delegationSubscription, async ({ controllerId }, ctx) => {
      const release = await delegation.attach(controllerId, { ...ctx, caller: caller() });
      if (release) await ctx.push("attached");
      return release;
    });
    server.handle(stateSubscription, async (_input, ctx) =>
      store.subscribe((state) => void ctx.push(state).catch(() => undefined)),
    );
    return () => undefined;
  };
}
