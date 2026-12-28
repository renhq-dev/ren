import { randomUUID } from "node:crypto";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { SidebarRequestSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { SIDEBAR_PLUGIN_ID, type SidebarState } from "@ren/protocol/ren/sidebar";
import type { z } from "zod";
import { errorText } from "../utils.js";
import { applyMutation, sidebarView, type SidebarResult } from "./operations.js";
import type { SidebarStore } from "./store.js";

function translate(id: string, from: string, to: string): string {
  if (id.startsWith(`${to}:`)) return id.slice(to.length + 1);
  return id.includes(":") ? id : `${from}:${id}`;
}

export async function serveSidebarRequest(
  store: SidebarStore,
  primaryId: string,
  peerId: string,
  { entries, replay, streamId }: z.infer<typeof SidebarRequestSchema>,
): Promise<SidebarResult> {
  const project = (id: string) => translate(id, primaryId, peerId);
  const last = entries.at(-1);
  if (!last) return sidebarView(await store.read(), project);
  return store.mutate<SidebarResult>(
    (state, previous) => {
      let changed = false;
      const folderIds = new Map(Object.entries(previous?.folderIds ?? {}));
      const aliases = () => {
        if (!folderIds.size) return undefined;
        const live = new Set(state.folders.map(({ id }) => id));
        const kept = [...folderIds].filter(([from, to]) => !live.has(from) && live.has(to));
        return kept.length ? Object.fromEntries(kept.slice(-256)) : undefined;
      };
      for (const { seq, operation, createdId } of entries) {
        if (previous && seq <= previous.seq) continue;
        const scoped = { ...operation };
        if (scoped.kind === "organize")
          scoped.threadId = translate(scoped.threadId, peerId, primaryId);
        if (scoped.folder) scoped.folder = folderIds.get(scoped.folder.trim()) ?? scoped.folder;
        const applied = applyMutation(state, scoped, createdId);
        if (createdId && "created" in applied.result && createdId !== applied.result.folder.id)
          folderIds.set(createdId, applied.result.folder.id);
        if (!replay) {
          if ("threadId" in applied.result)
            applied.result.threadId = project(applied.result.threadId);
          return { ...applied, folderIds: aliases() };
        }
        changed ||= applied.changed;
      }
      return {
        changed,
        folderIds: aliases(),
        result: { ackSeq: last.seq, rev: state.rev + Number(changed), folders: state.folders },
      };
    },
    { peerId, streamId, seq: last.seq },
  );
}

export function controlSidebar(
  store: SidebarStore,
  primaryId: string,
  peerId: string,
  client: DaemonClient,
  onClosed: () => void,
) {
  const linkId = randomUUID();
  const subscription = client.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", {
    controllerId: primaryId,
    linkId,
  });
  let active = true;
  const stop = subscription.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (!active) return;
      if (message.type === "plugin.rpc.closed") {
        release();
        return;
      }
      if (message.type !== "plugin.rpc.event") return;
      const request = SidebarRequestSchema.safeParse(message.payload.event);
      if (!request.success) return;
      const { requestId } = request.data;
      void serveSidebarRequest(store, primaryId, peerId, request.data)
        .catch((error: unknown) => ({ error: errorText(error) }))
        .then(async (result) => {
          if (active)
            await client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "reply", { requestId, result });
        })
        .catch(() => undefined);
    },
  });
  let connected = false;
  let previous: string | undefined;
  const sendFolders = ({ rev, folders }: SidebarState) => {
    const key = JSON.stringify(folders);
    if (!active || previous === key) return;
    previous = key;
    void client
      .invokePluginRpc(SIDEBAR_PLUGIN_ID, "folders", { linkId, rev, folders })
      .then(() => {
        connected = true;
      })
      .catch(() => {
        previous = undefined;
      });
  };
  const forwarding = subscription.ready
    .then(
      () => store.subscribe(sendFolders),
      () => {
        release();
        return undefined;
      },
    )
    .catch(() => undefined);
  function release() {
    if (!active) return;
    active = false;
    onClosed();
    void forwarding.then((unsubscribe) => unsubscribe?.());
    stop();
    void subscription.release().catch(() => undefined);
  }
  return { connected: () => connected, release };
}
