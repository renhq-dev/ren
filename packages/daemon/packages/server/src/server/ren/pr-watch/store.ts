import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  EndReasonSchema,
  PrStateSchema,
  PrStatusSchema,
  WakeEventKindSchema,
  WakeEventSchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import { isRecord } from "@ren/protocol/ren/records";
import { z } from "zod";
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

const WakeRecordSchema = z.object({
  seq: z.number(),
  messageId: z.string(),
  at: z.string(),
  events: z.array(WakeEventSchema),
  sent: z.boolean(),
  ending: EndReasonSchema.nullable(),
});

const PendingBatchSchema = z
  .object({
    events: z.array(WakeEventSchema),
    firstAt: z.number(),
    ending: EndReasonSchema.nullable(),
  })
  .nullable();

const PrCursorSchema = z.object({
  baselined: z.boolean(),
  head: z.string().nullable(),
  failedKeys: z.array(z.string()),
  finishedChecks: z.string().nullable(),
  seenActivity: z.array(z.string()),
  ready: z.boolean().nullable(),
  conflicting: z.boolean().nullable(),
  state: PrStateSchema.nullable(),
  mergeCommitSha: z.string().nullable(),
  mergedAt: z.number().nullable(),
  workflowRunId: z.number().nullable(),
  afterMerge: z.array(z.string()).nullable(),
  afterMergeBase: z.string().nullable(),
  done: z.boolean(),
});

const WatchSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  prs: z.array(z.string()),
  wakeOn: z.array(WakeEventKindSchema),
  workflow: z.string().nullable(),
  ignore: z.array(z.string()),
  startedAt: z.string(),
  status: z.enum(["active", "ended"]),
  endReason: EndReasonSchema.nullable(),
  endedAt: z.string().nullable(),
  endDetail: z.string().nullable(),
  seq: z.number(),
  cursors: z.record(z.string(), PrCursorSchema),
  statuses: z.record(z.string(), PrStatusSchema),
  pending: PendingBatchSchema,
  wakes: z.array(WakeRecordSchema),
}) satisfies z.ZodType<Watch>;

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
    const watches: Watch[] = [];
    for (const entry of parsed.watches) {
      const checked = WatchSchema.safeParse(entry);
      if (checked.success) watches.push(checked.data);
    }
    return { version: 1, watches };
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
  return writeJsonAtomic(file, state);
}
