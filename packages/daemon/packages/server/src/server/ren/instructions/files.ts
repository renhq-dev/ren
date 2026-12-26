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

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function readInstructionsStrict(file: string): Promise<InstructionsFile> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return emptyInstructions();
    throw error;
  }
  return parseInstructionsFile(JSON.parse(raw));
}

export function readInstructions(file = instructionsFile()): Promise<InstructionsFile> {
  return readInstructionsStrict(file).catch(() => emptyInstructions());
}

export async function readAppliedOpen(
  threadId: string,
  file = appliedOpensFile(),
): Promise<AppliedOpen | null> {
  const opens = parseAppliedOpens(await readJson(file));
  return (Object.hasOwn(opens, threadId) ? opens[threadId] : null) ?? null;
}

export function createInstructionsWriter(file = instructionsFile()) {
  const enqueue = createSerialQueue();
  return async (raw: unknown): Promise<InstructionsFile> => {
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
      return next;
    });
  };
}

export function createOpenRecorder(file = appliedOpensFile()) {
  const enqueue = createSerialQueue();
  return (threadId: string, open: AppliedOpen): Promise<void> =>
    enqueue(async () => {
      const opens = parseAppliedOpens(await readJson(file));
      await writeJsonAtomic(file, recordAppliedOpen(opens, threadId, open));
    });
}
