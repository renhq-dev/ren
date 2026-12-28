import { readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_INSTRUCTIONS } from "@ren/protocol/ren/instructions";
import { expect, it } from "vitest";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import {
  appliedOpensFile,
  createInstructionsWriter,
  createOpenRecorder,
  instructionsFile,
  readAppliedOpen,
  readInstructions,
} from "./files.js";

it("keeps model paths as keys and commits only valid changes in submission order", async () => {
  const dir = await tempDir();
  const file = instructionsFile(dir);
  const update = createInstructionsWriter(file);
  const pick = seededPick(0x118a);
  const expected = new Map<string, string>();
  const edits = Array.from({ length: 36 }, (_, index) => {
    const key = pick(["vendor/model", "../model", join(dir, "model"), "界", "k".repeat(200)]);
    const text = pick(["", "hello\u0000🌿", "x".repeat(MAX_INSTRUCTIONS), String(index)]);
    const edit = { scope: "model", key, text };
    if (index % 3 === 0) {
      return update({ ...edit, text: pick([null, 1, "x".repeat(MAX_INSTRUCTIONS + 1)]) });
    }
    if (index % 4 === 0) {
      expected.delete(key);
      return update({ scope: "model", key, remove: true });
    }
    expected.set(key, text);
    return update(edit);
  });
  const outcomes = await Promise.allSettled(edits);
  for (const [index, outcome] of outcomes.entries()) {
    expect(outcome.status).toBe(index % 3 === 0 ? "rejected" : "fulfilled");
  }
  const { models } = await readInstructions(file);
  expect(
    Object.fromEntries(Object.entries(models).map(([key, entry]) => [key, entry.text])),
  ).toEqual(Object.fromEntries(expected));
  expect(await readdir(dir)).toEqual(["instructions.json"]);
});

it("preserves unreadable documents and accepts the next edit after recovery", async () => {
  const file = instructionsFile(await tempDir());
  const update = createInstructionsWriter(file);
  const edit = { scope: "harness", key: "app", text: "keep" };
  for (const byte of [0xff, 0xc0, 0x80]) {
    const bytes = Buffer.concat([
      Buffer.from('{"models":{"m":{"text":"'),
      Buffer.of(byte),
      Buffer.from('"}}}'),
    ]);
    await writeFile(file, bytes);
    await expect(update(edit)).rejects.toThrow("nothing was changed");
    expect(await readFile(file)).toEqual(bytes);
    await writeFile(file, "{}");
    expect((await update(edit)).harnesses.app?.text).toBe("keep");
  }
});

it.skipIf(process.platform === "win32")(
  "does not load linked instruction or open records",
  async () => {
    const dir = await tempDir();
    const original = join(await tempDir(), "original.json");
    const file = instructionsFile(dir);
    const applied = appliedOpensFile(dir);
    const saved = JSON.stringify({
      models: { m: { text: "draft" } },
      t: { provider: "app", at: "now" },
    });
    await writeFile(original, saved);
    await symlink(original, file);
    await symlink(original, applied);
    expect((await readInstructions(file)).models).toEqual({});
    expect(await readAppliedOpen("t", applied)).toBeNull();
    await expect(
      createInstructionsWriter(file)({ scope: "model", key: "m", text: "new" }),
    ).rejects.toThrow("nothing was changed");
    await createOpenRecorder(applied)("new", { provider: "app", at: "later" });
    expect(await readAppliedOpen("t", applied)).toBeNull();
    expect(await readFile(original, "utf8")).toBe(saved);
  },
);
