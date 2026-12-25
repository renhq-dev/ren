import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_FOLDER_ID_LEN,
  normalizeSidebarState,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";

interface SidebarMutationResult<T> {
  result: T;
  changed: boolean;
}

export interface SidebarStore {
  read(): Promise<SidebarState>;
  mutate<T>(
    fn: (state: SidebarState) => SidebarMutationResult<T> | Promise<SidebarMutationResult<T>>,
  ): Promise<T>;
  save(next: { rev: number }): Promise<{ saved: boolean; state: SidebarState }>;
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
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };

  const read = async (): Promise<SidebarState> => {
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    const raw: unknown = text.trim() ? JSON.parse(text) : {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("sidebar.json must contain a JSON object.");
    }
    return normalizeSidebarState(raw);
  };

  const write = async (next: unknown, rev: number): Promise<SidebarState> => {
    const state = normalizeSidebarState(next, rev);
    await writeJsonAtomic(file, state, 0o600);
    for (const listener of listeners) listener(state);
    return state;
  };

  return {
    read,
    mutate: (fn) =>
      enqueue(async () => {
        const state = await read();
        const { result, changed } = await fn(state);
        if (changed) await write(state, state.rev + 1);
        return result;
      }),
    save: (next) =>
      enqueue(async () => {
        const current = await read();
        if (next.rev !== current.rev) return { saved: false, state: current };
        return { saved: true, state: await write(next, current.rev + 1) };
      }),
    subscribe: (listener) =>
      enqueue(async () => {
        listener(await read());
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }),
  };
}
