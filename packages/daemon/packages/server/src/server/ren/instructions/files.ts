import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  applyInstructionsChange,
  emptyInstructions,
  parseAppliedOpens,
  parseInstructionsChange,
  parseInstructionsFile,
  recordAppliedOpen,
  type AppliedOpen,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";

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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyInstructions();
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
  return Object.hasOwn(opens, threadId) ? opens[threadId] : null;
}

function createQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run);
    tail = next.catch(() => undefined);
    return next;
  };
}

export function createInstructionsWriter(file = instructionsFile()) {
  const enqueue = createQueue();
  return async (raw: unknown): Promise<InstructionsFile> => {
    const change = parseInstructionsChange(raw);
    if (!change) throw new Error("Invalid instructions change");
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
  const enqueue = createQueue();
  return (threadId: string, open: AppliedOpen): Promise<void> =>
    enqueue(async () => {
      const opens = parseAppliedOpens(await readJson(file));
      await writeJsonAtomic(file, recordAppliedOpen(opens, threadId, open));
    });
}
