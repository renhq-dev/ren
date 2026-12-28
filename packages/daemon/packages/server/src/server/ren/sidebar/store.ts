import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_FOLDER_ID_LEN,
  normalizeSidebarState,
  type SidebarSaveResult,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { MAX_SIDEBAR_ENTRIES } from "@ren/protocol/ren/plugin-rpc-schemas";
import { isRecord } from "@ren/protocol/ren/records";
import { z } from "zod";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";
import { createSerialQueue } from "../utils.js";

const FolderIdSchema = z.string().min(1).max(MAX_FOLDER_ID_LEN);
const FolderAliasSchema = z.object({
  fromId: FolderIdSchema,
  toId: FolderIdSchema,
  seq: z.int().positive(),
});

const ReceiptsSchema = z.record(
  z.string(),
  z
    .object({
      streamId: z.uuid(),
      seq: z.int().positive(),
      skipped: z
        .object({
          count: z.int().positive(),
          lastSeq: z.int().positive(),
          reason: z.enum(["folder-unresolved", "folder-conflict", "invalid-mutation"]),
        })
        .optional(),
      folderIds: z.record(FolderIdSchema, FolderIdSchema).optional(),
      folderAliases: z.array(FolderAliasSchema).max(MAX_SIDEBAR_ENTRIES).optional(),
    })
    .refine(
      ({ seq, folderAliases }) =>
        folderAliases?.every((alias) => alias.seq <= seq && alias.fromId !== alias.toId) ?? true,
    ),
);
type Receipts = z.infer<typeof ReceiptsSchema>;
export type ReplaySkips = NonNullable<Receipts[string]["skipped"]>;

interface SidebarMutationResult<T> {
  result: T;
  changed: boolean;
  folderAliases?: Receipts[string]["folderAliases"];
  skipped?: Receipts[string]["skipped"];
}

export interface SidebarStore {
  read(): Promise<SidebarState>;
  mutate<T>(
    fn: (
      state: SidebarState,
      previous?: Receipts[string],
    ) => SidebarMutationResult<T> | Promise<SidebarMutationResult<T>>,
    delivery?: Receipts[string] & { peerId: string },
  ): Promise<T>;
  save(next: Pick<SidebarState, "rev">): Promise<SidebarSaveResult>;
  subscribe(listener: (state: SidebarState) => void): Promise<() => void>;
}

export function defaultStateFile(): string {
  return join(renStateDir(), "sidebar.json");
}

export function generateFolderId(existingIds: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = randomUUID().slice(0, 8);
    if (!existingIds.has(id)) return id;
  }
  return randomUUID().slice(0, MAX_FOLDER_ID_LEN);
}

export function createSidebarStore(file: string): SidebarStore {
  const listeners = new Set<(state: SidebarState) => void>();
  const enqueue = createSerialQueue();

  const load = async () => {
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    const raw: unknown = text.trim() ? JSON.parse(text) : {};
    if (!isRecord(raw)) {
      throw new Error("sidebar.json must contain a JSON object.");
    }
    return {
      state: normalizeSidebarState(raw),
      receipts: ReceiptsSchema.parse(raw.sidebarReceipts ?? {}),
    };
  };

  const read = async () => (await load()).state;

  const write = async (
    next: unknown,
    rev: number,
    receipts: Receipts,
    publish = true,
  ): Promise<SidebarState> => {
    const state = normalizeSidebarState(next, rev);
    await writeJsonAtomic(
      file,
      Object.keys(receipts).length ? { ...state, sidebarReceipts: receipts } : state,
    );
    if (publish) for (const listener of listeners) listener(state);
    return state;
  };

  return {
    read,
    mutate: (fn, delivery) =>
      enqueue(async () => {
        const { state, receipts } = await load();
        const prior = delivery && receipts[delivery.peerId];
        const previous = prior && prior.streamId === delivery.streamId ? prior : undefined;
        const { result, changed, folderAliases, skipped } = await fn(state, previous);
        if (delivery && delivery.seq > (previous?.seq ?? 0)) {
          const { peerId, streamId, seq } = delivery;
          await write(
            state,
            state.rev + Number(changed),
            {
              ...receipts,
              [peerId]: { streamId, seq, folderAliases, skipped: skipped ?? previous?.skipped },
            },
            changed,
          );
        } else if (changed) await write(state, state.rev + 1, receipts);
        return result;
      }),
    save: (next) =>
      enqueue(async () => {
        const { state: current, receipts } = await load();
        if (next.rev !== current.rev) return { saved: false, state: current };
        return { saved: true, state: await write(next, current.rev + 1, receipts) };
      }),
    subscribe: (listener) =>
      enqueue(async () => {
        listener(await read());
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }),
  };
}
