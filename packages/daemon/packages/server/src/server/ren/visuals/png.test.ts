import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPng, findChrome } from "./png.js";

describe("findChrome", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-visuals-png-"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("returns the first executable candidate", async () => {
    const plain = join(dir, "plain");
    const runnable = join(dir, "chrome");
    await writeFile(plain, "");
    await writeFile(runnable, "");
    await chmod(runnable, 0o755);
    vi.stubEnv("REN_VISUALS_CHROME", "");
    expect(await findChrome([join(dir, "missing"), plain, runnable])).toBe(runnable);
    expect(await findChrome([join(dir, "missing")])).toBeNull();
  });

  it("prefers REN_VISUALS_CHROME over the built-in candidates", async () => {
    const runnable = join(dir, "chrome");
    await writeFile(runnable, "");
    await chmod(runnable, 0o755);
    vi.stubEnv("REN_VISUALS_CHROME", runnable);
    expect(await findChrome([join(dir, "other")])).toBe(runnable);
    vi.stubEnv("REN_VISUALS_CHROME", join(dir, "missing"));
    expect(await findChrome([runnable])).toBeNull();
  });

  it("fails the export with a clear reason when no browser is available", async () => {
    vi.stubEnv("REN_VISUALS_CHROME", join(dir, "missing"));
    await expect(exportPng(join(dir, "a.html"))).rejects.toThrow("PNG export needs Chrome");
  });
});
