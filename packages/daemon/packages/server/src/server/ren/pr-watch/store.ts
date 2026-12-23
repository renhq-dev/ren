import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";
import type { Watch, WatchStateFile } from "./types.js";

const ENDED_KEEP = 200;
const ENDED_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
export const WAKES_KEEP = 50;

export function defaultStateFile(): string {
  return join(renStateDir(), "pr-watch.json");
}

export function emptyState(): WatchStateFile {
  return { version: 1, watches: [] };
}

export async function loadState(file: string): Promise<WatchStateFile> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return emptyState();
  }
  try {
    const parsed = JSON.parse(raw) as Partial<WatchStateFile>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.watches)) return emptyState();
    return {
      version: 1,
      watches: parsed.watches.filter((watch): watch is Watch => typeof watch?.id === "string"),
    };
  } catch {
    return emptyState();
  }
}

export function prune(state: WatchStateFile, now: number): WatchStateFile {
  const active = state.watches.filter((watch) => watch.status === "active");
  const ended = state.watches
    .filter((watch) => watch.status === "ended")
    .filter((watch) => !watch.endedAt || now - Date.parse(watch.endedAt) < ENDED_MAX_AGE_MS)
    .slice(-ENDED_KEEP);
  const keep = new Set([...active, ...ended]);
  const watches = state.watches.filter((watch) => keep.has(watch));
  for (const watch of watches) {
    if (watch.wakes.length > WAKES_KEEP) {
      watch.wakes.splice(0, watch.wakes.length - WAKES_KEEP);
    }
  }
  return { ...state, watches };
}

export function saveState(file: string, state: WatchStateFile): Promise<void> {
  return writeJsonAtomic(file, state, 0o600);
}
