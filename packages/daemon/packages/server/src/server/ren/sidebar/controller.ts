import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { SidebarRequestSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import type { z } from "zod";
import { createSerialQueue, errorText } from "../utils.js";
import { applyMutation, sidebarView, type SidebarResult } from "./operations.js";
import type { SidebarStore } from "./store.js";

function translate(id: string, from: string, to: string): string {
  if (id.startsWith(`${to}:`)) return id.slice(to.length + 1);
  return id.includes(":") ? id : `${from}:${id}`;
}

async function serveSidebarRequest(
  store: SidebarStore,
  primaryId: string,
  peerId: string,
  { operation }: z.infer<typeof SidebarRequestSchema>,
): Promise<SidebarResult> {
  const project = (id: string) => translate(id, primaryId, peerId);
  if (!operation) return sidebarView(await store.read(), project);
  if (operation.kind === "organize")
    operation.threadId = translate(operation.threadId, peerId, primaryId);
  return store.mutate((state) => {
    const applied = applyMutation(state, operation);
    if ("threadId" in applied.result) applied.result.threadId = project(applied.result.threadId);
    return applied;
  });
}

export function controlSidebar(
  store: SidebarStore,
  primaryId: string,
  peerId: string,
  client: DaemonClient,
  onClosed: () => void,
) {
  const enqueue = createSerialQueue();
  const subscription = client.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", {
    controllerId: primaryId,
  });
  let active = true;
  const isActive = () => active;
  let connected = false;
  const stop = subscription.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (!active) return;
      if (message.type === "plugin.rpc.closed") {
        release();
        return;
      }
      if (message.type !== "plugin.rpc.event") return;
      if (message.payload.event === "attached") {
        connected = true;
        return;
      }
      const request = SidebarRequestSchema.safeParse(message.payload.event);
      if (!request.success) return;
      void enqueue(async () => {
        if (!active) return;
        const result = await serveSidebarRequest(store, primaryId, peerId, request.data).catch(
          (error: unknown) => ({ error: errorText(error) }),
        );
        if (isActive())
          await client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "reply", {
            requestId: request.data.requestId,
            result,
          });
      }).catch(() => undefined);
    },
  });
  void subscription.ready.catch(release);
  function release() {
    if (!active) return;
    active = false;
    onClosed();
    stop();
    void subscription.release().catch(() => undefined);
  }
  return { connected: () => active && connected, release };
}
