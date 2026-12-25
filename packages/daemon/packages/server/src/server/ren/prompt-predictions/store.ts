import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  PromptPredictionEntry,
  PromptPredictions,
  PromptPredictionsEvent,
} from "@ren/protocol/ren/prompt-predictions";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";

const MAX_THREADS = 100;

export interface PredictionStore {
  write(threadId: string, entry: PromptPredictionEntry): Promise<void>;
  subscribe(listener: (event: PromptPredictionsEvent) => void): Promise<() => void>;
}

export function defaultPredictionsFile(): string {
  return join(renStateDir(), "prompt-predictions.json");
}

function isPredictionEntry(value: unknown): value is PromptPredictionEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.turnKey === "string" &&
    Array.isArray(record.predictions) &&
    typeof record.updatedAt === "string"
  );
}

function newestEntries(raw: unknown): PromptPredictions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .filter(
        (entry): entry is [string, PromptPredictionEntry] =>
          Boolean(entry[0]) && isPredictionEntry(entry[1]),
      )
      .sort((a, b) => Date.parse(b[1].updatedAt) - Date.parse(a[1].updatedAt))
      .slice(0, MAX_THREADS),
  );
}

export function createPredictionStore(file: string): PredictionStore {
  const listeners = new Set<(event: PromptPredictionsEvent) => void>();
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };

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
        const changes: Record<string, PromptPredictionEntry | null> = {};
        if (threadId in next) changes[threadId] = next[threadId];
        for (const id of Object.keys(prev)) {
          if (!(id in next)) changes[id] = null;
        }
        if (Object.keys(changes).length > 0) {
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
