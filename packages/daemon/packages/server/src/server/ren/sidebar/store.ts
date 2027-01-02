import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_FOLDER_ID_LEN,
  normalizeSidebarState,
  type SidebarSaveResult,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { isRecord } from "@ren/protocol/ren/records";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";
import { createSerialQueue } from "../utils.js";

interface SidebarMutationResult<T> {
  result: T;
  changed: boolean;
}

export type SidebarStore = ReturnType<typeof createSidebarStore>;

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

export function createSidebarStore(file: string) {
  const listeners = new Set<(state: SidebarState) => void>();
  const enqueue = createSerialQueue();

  const read = async () => {
    const text = await readFile(file, "utf8").catch((error: unknown) => {
      if (isRecord(error) && error.code === "ENOENT") return "";
      throw error;
    });
    const raw: unknown = text.trim() ? JSON.parse(text) : {};
    if (!isRecord(raw)) {
      throw new Error("sidebar.json must contain a JSON object.");
    }
    return normalizeSidebarState(raw);
  };

  const write = async (next: unknown, rev: number): Promise<SidebarState> => {
    const state = normalizeSidebarState(next, rev);
    await writeJsonAtomic(file, state);
    for (const listener of listeners) listener(state);
    return state;
  };

  return {
    read,
    mutate: <T>(
      fn: (state: SidebarState) => SidebarMutationResult<T> | Promise<SidebarMutationResult<T>>,
    ): Promise<T> =>
      enqueue(async () => {
        const state = await read();
        const { result, changed } = await fn(state);
        if (changed) await write(state, state.rev + 1);
        return result;
      }),
    save: (next: Pick<SidebarState, "rev">): Promise<SidebarSaveResult> =>
      enqueue(async () => {
        const current = await read();
        if (next.rev !== current.rev) return { saved: false, state: current };
        return { saved: true, state: await write(next, current.rev + 1) };
      }),
    subscribe: (listener: (state: SidebarState) => void) =>
      enqueue(async () => {
        listener(await read());
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }),
  };
}
