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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isWatchRecord(value: unknown): value is Watch {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.agentId === "string" &&
    Array.isArray(value.prs) &&
    Array.isArray(value.wakeOn) &&
    Array.isArray(value.ignore) &&
    typeof value.startedAt === "string" &&
    (value.status === "active" || value.status === "ended") &&
    typeof value.seq === "number" &&
    isRecord(value.cursors) &&
    isRecord(value.statuses) &&
    Array.isArray(value.wakes)
  );
}

export async function loadState(file: string): Promise<WatchStateFile> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return emptyState();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.watches)) {
      return emptyState();
    }
    return {
      version: 1,
      watches: parsed.watches.filter(isWatchRecord),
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
