import { randomUUID } from "node:crypto";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { MAX_SIDEBAR_ENTRIES, SidebarRequestSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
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
  { entries, replay, streamId, batchStartSeq }: z.infer<typeof SidebarRequestSchema>,
): Promise<SidebarResult> {
  const project = (id: string) => translate(id, primaryId, peerId);
  const last = entries.at(-1);
  const first = entries.at(0);
  if (!first || !last) return sidebarView(await store.read(), project);
  return store.mutate<SidebarResult>(
    (state, previous) => {
      let changed = false;
      let skipped = previous?.skipped;
      const start = batchStartSeq ?? (entries.length === MAX_SIDEBAR_ENTRIES ? 1 : first.seq);
      const prior = previous?.folderIds
        ? Object.entries(previous.folderIds).map(([fromId, toId]) => ({
            fromId,
            toId,
            seq: previous.seq,
          }))
        : (previous?.folderAliases ?? []);
      const aliases = new Map(
        prior
          .filter((alias) => !replay || alias.seq >= start)
          .map((alias) => [alias.fromId, alias]),
      );
      const retained = () => {
        if (!aliases.size) return undefined;
        const live = new Set(state.folders.map(({ id }) => id));
        const kept = [...aliases.values()].filter(
          ({ seq, toId }) => seq >= start && live.has(toId),
        );
        return kept.length ? kept.slice(-MAX_SIDEBAR_ENTRIES) : undefined;
      };
      for (const { seq, operation, createdId } of entries) {
        if (previous && seq <= previous.seq) continue;
        const scoped = { ...operation };
        if (scoped.kind === "organize")
          scoped.threadId = translate(scoped.threadId, peerId, primaryId);
        const alias = scoped.folder && aliases.get(scoped.folder.trim());
        if (alias && (replay || !state.folders.some(({ id }) => id === alias.fromId)))
          scoped.folder = alias.toId;
        const applied = applyMutation(state, scoped, createdId);
        if (createdId && "created" in applied.result && createdId !== applied.result.folder.id)
          aliases.set(createdId, { fromId: createdId, toId: applied.result.folder.id, seq });
        if (!replay) {
          if ("threadId" in applied.result)
            applied.result.threadId = project(applied.result.threadId);
          return { ...applied, folderAliases: retained() };
        }
        if (applied.reason)
          skipped = { count: (skipped?.count ?? 0) + 1, lastSeq: seq, reason: applied.reason };
        changed ||= applied.changed;
      }
      return {
        changed,
        skipped,
        folderAliases: retained(),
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
