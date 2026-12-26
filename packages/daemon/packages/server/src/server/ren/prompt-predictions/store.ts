import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  PromptPredictionEntry,
  PromptPredictions,
  PromptPredictionsEvent,
} from "@ren/protocol/ren/prompt-predictions";
import { isRecord } from "@ren/protocol/ren/records";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";
import { createSerialQueue } from "../utils.js";

export const MAX_THREADS = 100;

export interface PredictionStore {
  write(threadId: string, entry: PromptPredictionEntry): Promise<void>;
  subscribe(listener: (event: PromptPredictionsEvent) => void): Promise<() => void>;
}

export function defaultPredictionsFile(): string {
  return join(renStateDir(), "prompt-predictions.json");
}

function isPredictionEntry(value: unknown): value is PromptPredictionEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.turnKey === "string" &&
    Array.isArray(value.predictions) &&
    typeof value.updatedAt === "string"
  );
}

function updatedAtTimestamp(entry: PromptPredictionEntry): number {
  const ts = Date.parse(entry.updatedAt);
  return Number.isFinite(ts) ? ts : Number.NEGATIVE_INFINITY;
}

function newestEntries(raw: unknown): PromptPredictions {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .filter(
        (entry): entry is [string, PromptPredictionEntry] =>
          Boolean(entry[0]) && isPredictionEntry(entry[1]),
      )
      .sort((a, b) => updatedAtTimestamp(b[1]) - updatedAtTimestamp(a[1]))
      .slice(0, MAX_THREADS),
  );
}

export function createPredictionStore(file: string): PredictionStore {
  const listeners = new Set<(event: PromptPredictionsEvent) => void>();
  const enqueue = createSerialQueue();

  const read = async (): Promise<PromptPredictions> => {
    try {
      return newestEntries(JSON.parse(await readFile(file, "utf8")));
    } catch {
      return {};
    }
  };

  return {
    write: (threadId, entry) =>
      enqueue(async () => {
        const prev = await read();
        const next = newestEntries({ ...prev, [threadId]: entry });
        await writeJsonAtomic(file, next);
        const changeEntries: Array<[string, PromptPredictionEntry | null]> = [];
        const updated = new Map(Object.entries(next)).get(threadId);
        if (updated !== undefined) changeEntries.push([threadId, updated]);
        for (const id of Object.keys(prev)) {
          if (!Object.hasOwn(next, id)) changeEntries.push([id, null]);
        }
        if (changeEntries.length > 0) {
          const changes: Record<string, PromptPredictionEntry | null> =
            Object.fromEntries(changeEntries);
          for (const listener of listeners) listener({ type: "update", changes });
        }
      }),
    subscribe: (listener) =>
      enqueue(async () => {
        listener({ type: "snapshot", entries: await read() });
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }),
  };
}
