import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  MAX_SIDEBAR_ENTRIES,
  SidebarFolderSchema,
  SidebarPoliciesSchema,
  SidebarEntriesSchema,
  type SidebarReplySchema,
  type SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import { normalizeSidebarState, type SidebarFolder } from "@ren/protocol/ren/sidebar";
import { z } from "zod";
import { writeJsonAtomic } from "../json-file.js";
import { createSerialQueue, errorCode } from "../utils.js";
import {
  applyMutation,
  sidebarView,
  type SidebarExecute,
  type SidebarResult,
} from "./operations.js";
import { controlSidebar } from "./controller.js";
import { generateFolderId, type SidebarStore } from "./store.js";

const OutboxSchema = z.object({
  controllerId: z.string().min(1),
  folders: z.array(SidebarFolderSchema).nullable(),
  streamId: z.uuid(),
  seq: z.int().nonnegative(),
  entries: SidebarEntriesSchema,
  batchStartSeq: z.int().positive().optional(),
});
type Outbox = z.infer<typeof OutboxSchema>;
type Controller = {
  linkId: string;
  push(request: z.infer<typeof SidebarRequestSchema>): Promise<void>;
  signal: AbortSignal;
};

type Peer = {
  selfId: string;
  client: DaemonClient;
  control?: ReturnType<typeof controlSidebar>;
};

const TIMEOUT_MS = 5000;

export function createSidebarDelegation(store: SidebarStore, file: string) {
  const enqueue = createSerialQueue();
  const policyFile = join(dirname(file), "sidebar-delegation-policy.json");
  const peers = new Map<string, Peer>();
  let policies: Record<string, boolean> = {};
  let outbox: Outbox | null | undefined;
  let folderRev = -1;
  let controller: Controller | undefined;
  let pending: { requestId: string; finish(result: SidebarResult | null): void } | undefined;

  async function load() {
    if (outbox === undefined) {
      try {
        policies = SidebarPoliciesSchema.parse(JSON.parse(await readFile(policyFile, "utf8")));
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      try {
        outbox = OutboxSchema.parse(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
        outbox = null;
      }
    }
    return outbox;
  }

  const policyFor = (peerId: string) =>
    Object.hasOwn(policies, peerId) ? policies[peerId] : undefined;

  function reconcile(peerId: string) {
    const peer = peers.get(peerId);
    if (!peer) return;
    const enabled = policyFor(peerId) ?? !outbox;
    if (!enabled) {
      peer.control?.release();
    } else if (!peer.control) {
      peer.control = controlSidebar(store, peer.selfId, peerId, peer.client, () => {
        delete peer.control;
      });
    }
  }

  async function save(next: Outbox) {
    await writeJsonAtomic(file, next);
    outbox = next;
    return next;
  }

  function request(box: Outbox, entries: Outbox["entries"], replay: boolean, deadline: number) {
    const current = controller;
    const remaining = deadline - performance.now();
    if (!current || current.signal.aborted || remaining <= 0) return null;
    const requestId = randomUUID();
    return new Promise<SidebarResult | null>((resolve) => {
      const finish = (result: SidebarResult | null) => {
        if (pending?.requestId !== requestId) return;
        pending = undefined;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), remaining);
      pending = { requestId, finish };
      void current
        .push({
          requestId,
          streamId: box.streamId,
          entries,
          replay,
          batchStartSeq: box.batchStartSeq,
        })
        .catch(() => finish(null));
    });
  }

  async function flush(box: Outbox, deadline: number) {
    const last = box.entries.at(-1);
    if (!last) return box;
    const result = await request(box, box.entries, true, deadline);
    if (!result || !("ackSeq" in result) || result.ackSeq !== last.seq) return box;
    const saved = await save({
      ...box,
      entries: [],
      batchStartSeq: undefined,
      folders: normalizeSidebarState(result).folders,
    });
    folderRev = result.rev;
    return saved;
  }

  const run: SidebarExecute = (operation) => {
    const deadline = performance.now() + TIMEOUT_MS;
    return enqueue(async () => {
      let box = await load();
      const seq = (box?.seq ?? 0) + 1;
      const candidate =
        box && operation?.kind === "folder" && operation.action === "create"
          ? generateFolderId(new Set(box.folders?.map(({ id }) => id)))
          : undefined;
      if (controller && box) {
        box = await flush(box, deadline);
        if (!box.entries.length) {
          if (operation) await save({ ...box, seq });
          const result = await request(
            box,
            operation ? [{ seq, operation, createdId: candidate }] : [],
            false,
            deadline,
          );
          if (result) return result;
        }
      }
      const folders = box?.folders;
      if (!operation) {
        const state = await store.read();
        return sidebarView(folders ? normalizeSidebarState({ ...state, folders }) : state);
      }
      const { result, nextFolders } = await store.mutate((state) => {
        const local = state.folders;
        if (folders) state.folders = structuredClone(folders);
        const { result, changed } = applyMutation(state, operation, candidate);
        const nextFolders = state.folders;
        if (folders && changed) {
          const known = new Set(folders.map(({ id }) => id));
          state.folders = [...nextFolders, ...local.filter(({ id }) => !known.has(id))];
        }
        return { result: { result, nextFolders }, changed };
      });
      if ("created" in result && !result.created) return result;
      if (box && !("error" in result)) {
        const createdId = "created" in result ? result.folder.id : undefined;
        const target =
          "deleted" in result ? result.deleted : "folder" in result ? result.folder : null;
        const queued =
          !createdId && operation.folder?.trim() && target
            ? { ...operation, folder: target.id }
            : operation;
        const entries = [...box.entries, { seq, operation: queued, createdId }].slice(
          -MAX_SIDEBAR_ENTRIES,
        );
        const batchStartSeq = box.entries.length ? box.batchStartSeq : seq;
        await save({ ...box, seq, entries, batchStartSeq, folders: nextFolders });
      }
      return result;
    });
  };

  return {
    run,
    connect(selfId: string, peerId: string, client: DaemonClient) {
      const peer: Peer = { selfId, client };
      peers.set(peerId, peer);
      void enqueue(async () => {
        await load();
        if (peers.get(peerId) === peer) reconcile(peerId);
      }).catch(() => undefined);
      return () => {
        peer.control?.release();
        if (peers.get(peerId) === peer) peers.delete(peerId);
      };
    },
    getDelegationStatus: () =>
      enqueue(async () => {
        const box = await load();
        return {
          inboundControllerId: box?.controllerId ?? null,
          inboundConnected: Boolean(controller),
          outboxPendingCount: box?.entries.length ?? 0,
          controlledPeers: [...peers]
            .filter(([, peer]) => peer.control?.connected())
            .map(([id]) => id),
          peerPolicies: policies,
        };
      }),
    setPeerControl: ({ peerId, enabled }: { peerId: string; enabled: boolean }) =>
      enqueue(async () => {
        const box = await load();
        if (enabled && box?.controllerId === peerId) {
          if (controller || box.entries.length)
            throw new Error("Cannot control the sidebar of our active or pending controller.");
          await rm(file, { force: true });
          outbox = null;
          for (const id of peers.keys()) if (id !== peerId) reconcile(id);
        }
        const next = { ...policies, [peerId]: enabled };
        await writeJsonAtomic(policyFile, next);
        policies = next;
        reconcile(peerId);
        return null;
      }),
    folders: ({
      linkId,
      rev,
      folders,
    }: {
      linkId: string;
      rev: number;
      folders: SidebarFolder[];
    }) =>
      enqueue(async () => {
        if (controller?.linkId === linkId && rev > folderRev && outbox && !outbox.entries.length) {
          await save({ ...outbox, folders: normalizeSidebarState({ folders }).folders });
          folderRev = rev;
        }
        return null;
      }),
    attach(controllerId: string, next: Controller) {
      return enqueue(async () => {
        const isCancelled = () => next.signal.aborted;
        let box = await load();
        if (isCancelled()) return undefined;
        const peer = peers.get(controllerId);
        if (
          policyFor(controllerId) ||
          (peer?.control && (peer.control.connected() || peer.selfId < controllerId))
        )
          throw new Error("Sidebar delegation cycle: this daemon controls the requesting peer.");
        if (box?.controllerId !== controllerId) {
          if (controller || box?.entries.length)
            throw new Error("Sidebar already has a controller.");
          box = await save({
            controllerId,
            streamId: randomUUID(),
            seq: 0,
            entries: [],
            folders: null,
          });
        }
        if (isCancelled()) return undefined;
        controller = next;
        for (const peerId of peers.keys()) reconcile(peerId);
        folderRev = -1;
        const release = () => {
          if (controller !== next) return;
          controller = undefined;
          pending?.finish(null);
        };
        if (box.entries.length)
          void enqueue(async () => {
            if (controller === next && outbox) await flush(outbox, performance.now() + TIMEOUT_MS);
          });
        return release;
      });
    },
    reply: ({ requestId, result }: z.infer<typeof SidebarReplySchema>) => {
      if (pending?.requestId === requestId) pending.finish(result);
      return null;
    },
  };
}
