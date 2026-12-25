import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeJsonAtomic } from "./json-file.js";

describe("writeJsonAtomic", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-json-file-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("enforces 0o600 by default and preserves a restrictive process umask for non-private modes", async () => {
    const privateFile = join(dir, "private.json");
    const sharedFile = join(dir, "shared.json");
    const previous = process.umask(0o077);
    try {
      await writeJsonAtomic(privateFile, { secret: true });
      await writeJsonAtomic(sharedFile, { modelProvider: "gemini" }, 0o644);
    } finally {
      process.umask(previous);
    }
    expect((await stat(privateFile)).mode & 0o777).toBe(0o600);
    expect((await stat(sharedFile)).mode & 0o777).toBe(0o600);
  });
});
