import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  SidebarControllerSchema,
  SidebarEntriesSchema,
  type SidebarReplySchema,
  type SidebarRequestSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import { z } from "zod";
import { writeJsonAtomic } from "../json-file.js";
import { createSerialQueue, errorCode } from "../utils.js";
import {
  applyMutation,
  sidebarView,
  type SidebarExecute,
  type SidebarResult,
} from "./operations.js";
import type { SidebarStore } from "./store.js";

const OutboxSchema = SidebarControllerSchema.extend({
  streamId: z.uuid(),
  seq: z.int().nonnegative(),
  entries: SidebarEntriesSchema,
});
type Outbox = z.infer<typeof OutboxSchema>;
type Controller = {
  push(request: z.infer<typeof SidebarRequestSchema>): Promise<void>;
  signal: AbortSignal;
};

const TIMEOUT_MS = 5000;

export function createSidebarDelegation(store: SidebarStore, file: string) {
  const enqueue = createSerialQueue();
  let outbox: Outbox | null | undefined;
  let controller: Controller | undefined;
  let pending: { requestId: string; finish(result: SidebarResult | null): void } | undefined;

  async function load() {
    if (outbox === undefined) {
      try {
        outbox = OutboxSchema.parse(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
        outbox = null;
      }
    }
    return outbox;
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
        .push({ requestId, streamId: box.streamId, entries, replay })
        .catch(() => finish(null));
    });
  }

  async function flush(box: Outbox, deadline: number) {
    const last = box.entries.at(-1);
    if (!last) return box;
    const result = await request(box, box.entries, true, deadline);
    if (!result || !("ackSeq" in result) || result.ackSeq !== last.seq) return box;
    return save({ ...box, entries: [] });
  }

  const run: SidebarExecute = (operation) => {
    const deadline = performance.now() + TIMEOUT_MS;
    return enqueue(async () => {
      let box = await load();
      const seq = (box?.seq ?? 0) + 1;
      if (controller && box) {
        box = await flush(box, deadline);
        if (!box.entries.length) {
          if (operation) await save({ ...box, seq });
          const result = await request(box, operation ? [{ seq, operation }] : [], false, deadline);
          if (result) return result;
        }
      }
      if (!operation) return sidebarView(await store.read());
      const result = await store.mutate((state) => applyMutation(state, operation));
      if (box && !("error" in result)) {
        const createdId = "created" in result ? result.folder.id : undefined;
        const entries = [...box.entries, { seq, operation, createdId }].slice(-256);
        await save({ ...box, seq, entries });
      }
      return result;
    });
  };

  return {
    run,
    attach(controllerId: string, next: Controller) {
      return enqueue(async () => {
        let box = await load();
        if (box?.controllerId !== controllerId) {
          if (controller || box?.entries.length)
            throw new Error("Sidebar already has a controller.");
          box = await save({ controllerId, streamId: randomUUID(), seq: 0, entries: [] });
        }
        if (next.signal.aborted) return undefined;
        controller = next;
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
