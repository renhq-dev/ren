import { AsyncLocalStorage } from "node:async_hooks";
import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import {
  SidebarStateSchema,
  SidebarControllerSchema,
  SidebarRequestSchema,
} from "@ren/protocol/ren/sidebar-schemas";
import type { createSidebarDelegation } from "./delegation.js";
import { z } from "zod";
import { handleRenRpcs, handleStateSubscription } from "../rpc.js";
import { pruneSidebarThread } from "./operations.js";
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
    handleStateSubscription(server, z.object({}), SidebarStateSchema, (_input, push) =>
      store.subscribe(push),
    );
    const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => {
      await store
        .mutate((state) => ({
          result: undefined,
          changed: pruneSidebarThread(state, agent.id),
        }))
        .catch(() => undefined);
    });
    return () => {
      removeArchiveHook();
    };
  };
}
