import { appendFile, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { openSpy } = vi.hoisted(() => ({
  openSpy: vi.fn(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  openSpy.mockImplementation(actual.open);
  return {
    ...actual,
    open: openSpy,
  };
});

import { JsonlFileReader } from "./subagent-transcript.js";

const tempDirs: string[] = [];

afterEach(async () => {
  openSpy.mockClear();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createTempFile(initialContent?: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ren-jsonl-reader-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, "transcript.jsonl");
  if (initialContent !== undefined) {
    await writeFile(filePath, initialContent, "utf8");
  }
  return filePath;
}

describe("JsonlFileReader", () => {
  it("skips open() on missing files and idle polls", async () => {
    const missingPath = await createTempFile();
    const missingReader = new JsonlFileReader(missingPath);
    await expect(missingReader.readNewLines()).resolves.toEqual([]);
    expect(openSpy).not.toHaveBeenCalled();

    const filePath = await createTempFile('{"step_index":1}\n{"step_index":2}\n');
    const reader = new JsonlFileReader(filePath);
    await reader.seekToEnd();
    openSpy.mockClear();

    for (let i = 0; i < 5; i += 1) {
      await expect(reader.readNewLines()).resolves.toEqual([]);
    }
    expect(openSpy).not.toHaveBeenCalled();

    await appendFile(filePath, '{"step_index":3}\n', "utf8");
    await expect(reader.readNewLines()).resolves.toEqual(['{"step_index":3}']);
    expect(openSpy).toHaveBeenCalledTimes(1);

    openSpy.mockClear();
    await expect(reader.readNewLines()).resolves.toEqual([]);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("buffers partial lines across idle polls and handles CRLF", async () => {
    const filePath = await createTempFile('{"step_index":1}\r\n{"step_in');
    const reader = new JsonlFileReader(filePath);

    await expect(reader.readNewLines()).resolves.toEqual(['{"step_index":1}']);
    expect(openSpy).toHaveBeenCalledTimes(1);

    openSpy.mockClear();
    await expect(reader.readNewLines()).resolves.toEqual([]);
    expect(openSpy).not.toHaveBeenCalled();

    await appendFile(filePath, 'dex":2}\r\n\r\n{"step_index":3}\n', "utf8");
    await expect(reader.readNewLines()).resolves.toEqual([
      '{"step_index":2}',
      '{"step_index":3}',
    ]);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it("recovers from truncation and empty-file resets", async () => {
    const filePath = await createTempFile('{"step_index":1}\n{"step_index":2}\n{"partial":');
    const reader = new JsonlFileReader(filePath);

    await expect(reader.readNewLines()).resolves.toEqual([
      '{"step_index":1}',
      '{"step_index":2}',
    ]);

    await writeFile(filePath, '{"step_index":99}\n', "utf8");
    await expect(reader.readNewLines()).resolves.toEqual(['{"step_index":99}']);

    await truncate(filePath, 0);
    await expect(reader.readNewLines()).resolves.toEqual([]);

    await appendFile(filePath, '{"step_index":100}\n', "utf8");
    await expect(reader.readNewLines()).resolves.toEqual(['{"step_index":100}']);
  });
});
