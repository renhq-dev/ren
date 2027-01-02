import { constants } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  applyInstructionsChange,
  emptyInstructions,
  parseAppliedOpens,
  parseInstructionsFile,
  recordAppliedOpen,
  type AppliedOpen,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import { InstructionsChangeSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";
import { createSerialQueue, errorCode } from "../utils.js";

export const instructionsFile = (stateDir = renStateDir()) => join(stateDir, "instructions.json");
export const appliedOpensFile = (stateDir = renStateDir()) =>
  join(stateDir, "instructions-applied.json");

const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function readJson(file: string): Promise<unknown> {
  const bytes = await readFile(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  return JSON.parse(strictUtf8Decoder.decode(bytes));
}

async function readOpens(file: string) {
  return parseAppliedOpens(await readJson(file).catch(() => null));
}

async function readInstructionsStrict(file: string): Promise<InstructionsFile> {
  try {
    return parseInstructionsFile(await readJson(file));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return emptyInstructions();
    throw error;
  }
}

export function readInstructions(file = instructionsFile()): Promise<InstructionsFile> {
  return readInstructionsStrict(file).catch(() => emptyInstructions());
}

export async function readAppliedOpen(
  threadId: string,
  file = appliedOpensFile(),
): Promise<AppliedOpen | null> {
  const opens = await readOpens(file);
  return (Object.hasOwn(opens, threadId) ? opens[threadId] : null) ?? null;
}

export function createInstructionsStore(file = instructionsFile()) {
  const enqueue = createSerialQueue();
  const listeners = new Set<(next: InstructionsFile) => void>();

  return {
    read: () => readInstructions(file),
    update: async (raw: unknown): Promise<InstructionsFile> => {
      const parsed = InstructionsChangeSchema.safeParse(raw);
      if (!parsed.success) throw new Error("Invalid instructions change");
      const change = parsed.data;
      return enqueue(async () => {
        const current = await readInstructionsStrict(file).catch((error: unknown) => {
          throw new Error("Couldn't read the saved instructions, so nothing was changed.", {
            cause: error,
          });
        });
        const next = applyInstructionsChange(current, change, new Date().toISOString());
        await writeJsonAtomic(file, next);
        for (const listener of listeners) listener(next);
        return next;
      });
    },
    subscribe: (listener: (next: InstructionsFile) => void) =>
      enqueue(async () => {
        listener(await readInstructions(file));
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }),
  };
}

export function createInstructionsWriter(file = instructionsFile()) {
  return createInstructionsStore(file).update;
}

export function createOpenRecorder(file = appliedOpensFile()) {
  const enqueue = createSerialQueue();
  return (threadId: string, open: AppliedOpen): Promise<void> =>
    enqueue(async () => {
      const opens = await readOpens(file);
      await writeJsonAtomic(file, recordAppliedOpen(opens, threadId, open));
    });
}
