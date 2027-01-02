import { appendFile, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readExact, readSlice, type PositionalFileHandle } from "./file-io.js";
import { JsonlTailReader } from "./jsonl-tail-reader.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function createShortReadHandle(
  source: Buffer,
  stepPattern: readonly number[] = [1, 3, 2, 7, 5, 4, 6],
): PositionalFileHandle & { calls: number } {
  let cursor = 0;
  let stepIndex = 0;
  const handle: PositionalFileHandle & { calls: number } = {
    calls: 0,
    async read(buffer, offset, length, position) {
      handle.calls += 1;
      const start = position === null ? cursor : position;
      if (start >= source.length || length <= 0) {
        return { bytesRead: 0 };
      }
      const cap = stepPattern[stepIndex % stepPattern.length] ?? 1;
      stepIndex += 1;
      const count = Math.min(length, cap, source.length - start);
      source.copy(buffer, offset, start, start + count);
      if (position === null) {
        cursor = start + count;
      }
      return { bytesRead: count };
    },
  };
  return handle;
}

async function createTempFile(initialContent?: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ren-file-io-test-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, "sample.jsonl");
  if (initialContent !== undefined) {
    await writeFile(filePath, initialContent, "utf8");
  }
  return filePath;
}

describe("readExact and readSlice", () => {
  it("reassembles positional short reads byte-exact without trailing zeros or truncation", async () => {
    const payload = Buffer.from(Array.from({ length: 173 }, (_, i) => (i * 37 + 11) & 0xff));
    const handle = createShortReadHandle(payload);
    const target = Buffer.alloc(payload.length + 16, 0xaa);

    const bytesRead = await readExact(handle, target, 8, payload.length, 0);

    expect(bytesRead).toBe(payload.length);
    expect(handle.calls).toBeGreaterThan(20);
    expect(target.subarray(0, 8)).toEqual(Buffer.alloc(8, 0xaa));
    expect(target.subarray(8, 8 + payload.length)).toEqual(payload);
    expect(target.subarray(8 + payload.length)).toEqual(Buffer.alloc(8, 0xaa));
  });

  it("supports sequential null-position short reads and stops cleanly on EOF", async () => {
    const payload = Buffer.from("short-read-sequential-payload-0123456789", "utf8");
    const handle = createShortReadHandle(payload, [2, 5, 1, 7]);

    const first = await readSlice(handle, null, 15);
    const rest = await readSlice(handle, null, 1024);

    expect(first.toString("utf8")).toBe(payload.subarray(0, 15).toString("utf8"));
    expect(rest.toString("utf8")).toBe(payload.subarray(15).toString("utf8"));
    expect(rest.length).toBe(payload.length - 15);
  });

  it("returns empty slice and skips read() when length <= 0 or at EOF", async () => {
    const payload = Buffer.from("abcdef", "utf8");
    const handle = createShortReadHandle(payload);

    expect(await readExact(handle, Buffer.alloc(4), 0, 0, 0)).toBe(0);
    expect(await readSlice(handle, 0, 0)).toEqual(Buffer.alloc(0));
    expect(handle.calls).toBe(0);

    const pastEof = await readSlice(handle, 100, 16);
    expect(pastEof).toEqual(Buffer.alloc(0));
    expect(handle.calls).toBe(1);
  });
});

describe("JsonlTailReader", () => {
  it("reads multi-chunk lines in O(N) without quadratic Buffer.concat per chunk", async () => {
    const bigValue = "x".repeat(4096);
    const line1 = JSON.stringify({ id: 1, payload: bigValue });
    const line2 = JSON.stringify({ id: 2, payload: "ok" });
    const filePath = await createTempFile(`${line1}\r\n${line2}\n`);

    const concatSpy = vi.spyOn(Buffer, "concat");
    const reader = new JsonlTailReader(filePath, { readChunkBytes: 64 });

    const lines = await reader.readNewLines();
    expect(lines).toEqual([line1, line2]);
    expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("handles CRLF split across chunk boundaries and partial lines across polls", async () => {
    const filePath = await createTempFile('{"n":1}\r');
    const reader = new JsonlTailReader(filePath, { readChunkBytes: 4 });

    expect(await reader.readNewLines()).toEqual([]);

    await appendFile(filePath, '\n{"n":2}\r\n{"n":', "utf8");
    expect(await reader.readNewLines()).toEqual(['{"n":1}', '{"n":2}']);

    await appendFile(filePath, "3}\n", "utf8");
    expect(await reader.readNewLines()).toEqual(['{"n":3}']);
  });

  it("discards oversized lines cleanly until newline and recovers on the next line", async () => {
    const oversized = `{"big":"${"a".repeat(300)}"}`;
    const valid = '{"ok":true}';
    const filePath = await createTempFile(`${oversized}\n${valid}\n`);
    const reader = new JsonlTailReader(filePath, {
      readChunkBytes: 32,
      maxLineBytes: 128,
    });

    expect(await reader.readNewLines()).toEqual([valid]);
  });

  it("respects maxFileBytes and resetOnTruncate options", async () => {
    const filePath = await createTempFile('{"a":1}\n{"a":2}\n{"a":3}\n');
    const bounded = new JsonlTailReader(filePath, {
      readChunkBytes: 8,
      maxFileBytes: 16,
      resetOnTruncate: false,
    });
    expect(await bounded.readNewLines()).toEqual(['{"a":1}', '{"a":2}']);
    expect(await bounded.readNewLines()).toEqual([]);

    const resetting = new JsonlTailReader(filePath, { readChunkBytes: 8 });
    expect(await resetting.readNewLines()).toEqual(['{"a":1}', '{"a":2}', '{"a":3}']);
    await truncate(filePath, 0);
    expect(await resetting.readNewLines()).toEqual([]);
    await appendFile(filePath, '{"a":4}\n', "utf8");
    expect(await resetting.readNewLines()).toEqual(['{"a":4}']);
  });
});
