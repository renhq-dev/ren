import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

export async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), "ren-fuzz-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export function seededPick(seed: number) {
  let state = seed;
  return <T>(values: readonly T[]): T => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const value = values[(state >>> 0) % values.length];
    if (value === undefined) throw new Error("Empty pick list");
    return value;
  };
}
