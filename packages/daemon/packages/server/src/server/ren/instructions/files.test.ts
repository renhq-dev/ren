import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInstructionsStore,
  createInstructionsWriter,
  createOpenRecorder,
  readAppliedOpen,
  readInstructions,
} from "./files.js";

describe("instructions files", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-instructions-files-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads missing or malformed instructions files as empty", async () => {
    const file = join(dir, "instructions.json");
    expect(await readInstructions(file)).toEqual({ harnesses: {}, families: {}, models: {} });
    await writeFile(file, "{ nope", "utf8");
    expect(await readInstructions(file)).toEqual({ harnesses: {}, families: {}, models: {} });
  });

  it("records applied opens and cleans up temp files when rename fails", async () => {
    const file = join(dir, "instructions-applied.json");
    const record = createOpenRecorder(file);
    await record("t1", { provider: "claude", at: "2026-12-20T00:00:00.000Z" });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      t1: { provider: "claude", at: "2026-12-20T00:00:00.000Z" },
    });

    const dirTarget = join(dir, "blocked");
    await mkdir(dirTarget);
    const broken = createOpenRecorder(dirTarget);
    await expect(
      broken("t1", { provider: "claude", at: "2026-12-20T00:00:00.000Z" }),
    ).rejects.toThrow(/EISDIR|EEXIST|ENOTEMPTY|EPERM/);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    await rm(dirTarget, { recursive: true, force: true });
    await broken("t2", { provider: "codex", at: "2026-12-20T00:01:00.000Z" });
    expect(JSON.parse(await readFile(dirTarget, "utf8"))).toEqual({
      t2: { provider: "codex", at: "2026-12-20T00:01:00.000Z" },
    });
  });
});

describe("createInstructionsWriter", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-instructions-writer-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("merges overlapping changes one at a time and drops cleared entries", async () => {
    const file = join(dir, "instructions.json");
    const update = createInstructionsWriter(file);
    await Promise.all([
      update({ scope: "harness", key: "claude", text: "Prefer small diffs." }),
      update({ scope: "family", key: "opus", text: "Stop after the plan." }),
      update({ scope: "model", key: "kimi-k3", text: "" }),
    ]);
    const saved = await readInstructions(file);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(saved.harnesses.claude?.text).toBe("Prefer small diffs.");
    expect(saved.families.opus?.text).toBe("Stop after the plan.");
    expect(saved.models["kimi-k3"]?.text).toBe("");

    expect((await update({ scope: "harness", key: "claude", text: "  " })).harnesses).toEqual({});
    expect((await update({ scope: "model", key: "kimi-k3", remove: true })).models).toEqual({});
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects invalid changes and never overwrites a file it can't read", async () => {
    const file = join(dir, "instructions.json");
    const update = createInstructionsWriter(file);
    const change = { scope: "family", key: "opus", text: "Keep it." };
    await expect(update({ ...change, text: "o".repeat(4001) })).rejects.toThrow("Invalid");
    await expect(update({ ...change, scope: "profile" })).rejects.toThrow("Invalid");
    await expect(update({ ...change, key: "" })).rejects.toThrow("Invalid");

    await writeFile(file, "{ nope", "utf8");
    await expect(update(change)).rejects.toThrow("nothing was changed");
    expect(await readFile(file, "utf8")).toBe("{ nope");
    await rm(file);
    expect((await update(change)).families.opus?.text).toBe("Keep it.");
  });

  it("publishes the current instructions snapshot on subscribe and broadcasts subsequent updates", async () => {
    const file = join(dir, "instructions.json");
    const store = createInstructionsStore(file);
    const seen: Array<string | undefined> = [];
    const unsubscribe = await store.subscribe((next) => {
      seen.push(next.harnesses.claude?.text);
    });
    expect(seen).toEqual([undefined]);

    await store.update({ scope: "harness", key: "claude", text: "Be brief." });
    expect(seen).toEqual([undefined, "Be brief."]);

    unsubscribe();
    await store.update({ scope: "harness", key: "claude", text: "Ignored after unsubscribe." });
    expect(seen).toEqual([undefined, "Be brief."]);
  });
});

describe("readAppliedOpen", () => {
  it("returns only the open recorded for that thread", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ren-instructions-applied-"));
    const file = join(dir, "instructions-applied.json");
    expect(await readAppliedOpen("t1", file)).toBeNull();
    await createOpenRecorder(file)("t1", { provider: "claude", at: "2026-12-20T00:00:00.000Z" });
    expect(await readAppliedOpen("t1", file)).toEqual({
      provider: "claude",
      at: "2026-12-20T00:00:00.000Z",
    });
    expect(await readAppliedOpen("__proto__", file)).toBeNull();
    await rm(dir, { recursive: true, force: true });
  });
});
