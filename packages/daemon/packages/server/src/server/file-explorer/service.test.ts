import { promises as fs } from "node:fs";
import { appendFile, mkdir, mkdtemp, realpath, stat, rm, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTempDir as createTestTempDir } from "../../test-utils/temp-dir.js";
import { type EntryFileSystem, listDirectoryEntries, streamExplorerFile } from "./service.js";

async function readExplorerFile(target: { root: string; relativePath: string }) {
  const parts: Uint8Array[] = [];
  let result: { path: string; kind: string; encoding: string; mimeType: string } | undefined;
  await streamExplorerFile(target, async ({ chunks, path: filePath, kind, encoding, mimeType }) => {
    result = { path: filePath, kind, encoding, mimeType };
    for await (const chunk of chunks) parts.push(chunk);
  });
  if (!result) throw new Error("Expected the file to be streamed");
  return { ...result, content: Buffer.concat(parts).toString("utf8") };
}

async function createHomeTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.homedir(), prefix));
}

async function createTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

async function createCrowdedDir(entryCount: number): Promise<string> {
  const root = await createTestTempDir("ren-file-explorer-crowded-");
  await Promise.all(
    Array.from({ length: entryCount }, (_, index) => writeFile(path.join(root, `${index}`), "")),
  );
  return root;
}

describe("file explorer service", () => {
  it("looks up at most 16 entries of a directory at once", async () => {
    const root = await createCrowdedDir(50);
    let running = 0;
    let peak = 0;
    async function count<T>(lookup: Promise<T>): Promise<T> {
      running += 1;
      peak = Math.max(peak, running);
      try {
        return await lookup;
      } finally {
        running -= 1;
      }
    }
    const entryFileSystem: EntryFileSystem = {
      realpath: (target) => count(realpath(target)),
      stat: (target) => count(stat(target)),
    };
    const listing = await listDirectoryEntries({ root, entryFileSystem });

    expect(listing.entries).toHaveLength(50);
    expect(peak).toBe(16);
  });

  it("fails the listing when entry lookups run out of file descriptors", async () => {
    const root = await createCrowdedDir(50);
    // Neither lookup reads the disk, so no queued entry is still running at cleanup.
    const entryFileSystem: EntryFileSystem = {
      realpath: async (target) => target,
      stat: () =>
        Promise.reject(Object.assign(new Error("too many open files"), { code: "EMFILE" })),
    };
    await expect(listDirectoryEntries({ root, entryFileSystem })).rejects.toMatchObject({
      code: "EMFILE",
    });
  });

  it("omits a literal ~ entry, whose listed path means the home directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ren-file-explorer-"));
    try {
      await mkdir(path.join(root, "~"));
      await writeFile(path.join(root, "notes.txt"), "notes");

      const listing = await listDirectoryEntries({ root });

      expect(listing.entries.map((entry) => entry.path)).toEqual(["notes.txt"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads .ex files as text", async () => {
    const root = await createTempDir("ren-file-explorer-");

    try {
      const filePath = path.join(root, "sample.ex");
      const content = "defmodule Sample do\nend\n";
      await writeFile(filePath, content, "utf-8");

      const result = await readExplorerFile({
        root,
        relativePath: "sample.ex",
      });

      expect(result.kind).toBe("text");
      expect(result.encoding).toBe("utf-8");
      expect(result.mimeType).toBe("text/plain");
      expect(result.content).toBe(content);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads unknown extension text files as text", async () => {
    const root = await createTempDir("ren-file-explorer-");

    try {
      const filePath = path.join(root, "notes.customext");
      const content = "hello from a custom text file\n";
      await writeFile(filePath, content, "utf-8");

      const result = await readExplorerFile({
        root,
        relativePath: "notes.customext",
      });

      expect(result.kind).toBe("text");
      expect(result.encoding).toBe("utf-8");
      expect(result.mimeType).toBe("text/plain");
      expect(result.content).toBe(content);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["report.pdf", Buffer.from("%PDF-1.4\n%\x00\xff\n%%EOF", "binary")],
    ["report.PDF", Buffer.from("%PDF-1.4\n%%EOF")],
  ])("reports application/pdf for %s", async (name, bytes) => {
    const root = await createTempDir("ren-file-pdf-");
    try {
      await writeFile(path.join(root, name), bytes);
      const target = { root, relativePath: name };
      await streamExplorerFile(target, async (file) => {
        expect(file.kind).toBe("binary");
        expect(file.mimeType).toBe("application/pdf");
        const chunks: Uint8Array[] = [];
        for await (const chunk of file.chunks) chunks.push(chunk);
        expect(Buffer.concat(chunks)).toEqual(bytes);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("classifies files with null bytes as binary", async () => {
    const root = await createTempDir("ren-file-explorer-");

    try {
      const filePath = path.join(root, "blob.weird");
      await writeFile(filePath, Buffer.from([0x48, 0x65, 0x00, 0x6c, 0x6f]));

      const result = await readExplorerFile({
        root,
        relativePath: "blob.weird",
      });

      expect(result.kind).toBe("binary");
      expect(result.encoding).toBe("binary");
      expect(result.mimeType).toBe("application/octet-stream");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails a stream when the file grows after its revision is advertised", async () => {
    const root = await createTempDir("ren-file-stream-growth-");

    try {
      const filePath = path.join(root, "growing.log");
      const initial = Buffer.alloc(300 * 1024, 0x61);
      await writeFile(filePath, initial);
      await expect(
        streamExplorerFile({ root, relativePath: "growing.log" }, async (file) => {
          await appendFile(filePath, Buffer.alloc(300 * 1024, 0x62));
          for await (const _chunk of file.chunks) {
            // Consume through the advertised prefix before validating the revision.
          }
        }),
      ).rejects.toThrow("File changed during transfer");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails a stream when the file shrinks below its advertised size", async () => {
    const root = await createTempDir("ren-file-stream-truncate-");

    try {
      const filePath = path.join(root, "shrinking.log");
      await writeFile(filePath, Buffer.alloc(300 * 1024, 0x61));

      await expect(
        streamExplorerFile({ root, relativePath: "shrinking.log" }, async (file) => {
          await truncate(filePath, 100 * 1024);
          for await (const _chunk of file.chunks) {
            // Consume until the stream detects the premature EOF.
          }
        }),
      ).rejects.toThrow("File changed during transfer");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails a stream when the file is overwritten in place", async () => {
    const root = await createTempDir("ren-file-stream-overwrite-");

    try {
      const filePath = path.join(root, "changing.log");
      const initial = Buffer.alloc(600 * 1024, 0x61);
      await writeFile(filePath, initial);

      await expect(
        streamExplorerFile({ root, relativePath: "changing.log" }, async (file) => {
          let chunkIndex = 0;
          for await (const _chunk of file.chunks) {
            chunkIndex += 1;
            if (chunkIndex === 1) {
              const replacement = Buffer.alloc(initial.byteLength, 0x62);
              await writeFile(filePath, replacement);
            }
          }
        }),
      ).rejects.toThrow("File changed during transfer");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("classifies sampled text when UTF-8 crosses the sample boundary", async () => {
    const root = await createTempDir("ren-file-stream-utf8-");

    try {
      const content = Buffer.concat([Buffer.alloc(8191, 0x61), Buffer.from("€"), Buffer.from("z")]);
      await writeFile(path.join(root, "sample.txt"), content);
      let kind: string | undefined;
      let encoding: string | undefined;

      await streamExplorerFile({ root, relativePath: "sample.txt" }, async (file) => {
        kind = file.kind;
        encoding = file.encoding;
      });

      expect(kind).toBe("text");
      expect(encoding).toBe("utf-8");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects incomplete UTF-8 when the whole file was sampled", async () => {
    const root = await createTempDir("ren-file-stream-invalid-utf8-");

    try {
      await writeFile(path.join(root, "invalid.txt"), Buffer.from([0x61, 0xe2, 0x82]));
      let kind: string | undefined;

      await streamExplorerFile({ root, relativePath: "invalid.txt" }, async (file) => {
        kind = file.kind;
      });

      expect(kind).toBe("binary");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("detects binary bytes beyond the initial classification block", async () => {
    const root = await createTempDir("ren-file-stream-late-binary-");

    try {
      const content = Buffer.concat([Buffer.alloc(8192, 0x61), Buffer.from([0xff])]);
      await writeFile(path.join(root, "late-binary.unknown"), content);
      let kind: string | undefined;

      await streamExplorerFile({ root, relativePath: "late-binary.unknown" }, async (file) => {
        kind = file.kind;
      });

      expect(kind).toBe("binary");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("expands a ~ prefix in relative paths against the user home directory", async () => {
    const root = await createHomeTempDir(".ren-file-explorer-home-");

    try {
      const filePath = path.join(root, "sample.txt");
      await writeFile(filePath, "hello from home\n", "utf-8");

      const tildePath = `~/${path.relative(os.homedir(), filePath)}`;
      const result = await readExplorerFile({
        root,
        relativePath: tildePath,
      });

      expect(result.kind).toBe("text");
      expect(result.content).toBe("hello from home\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("allows home to be the scoped root for tilde file previews", async () => {
    const root = await createHomeTempDir(".ren-file-explorer-home-root-");

    try {
      const filePath = path.join(root, "sample.txt");
      await writeFile(filePath, "hello from home root\n", "utf-8");

      const tildePath = `~/${path.relative(os.homedir(), filePath)}`;
      const result = await readExplorerFile({
        root: "~",
        relativePath: tildePath,
      });

      expect(result.kind).toBe("text");
      expect(result.path).toBe(path.relative(os.homedir(), filePath).split(path.sep).join("/"));
      expect(result.content).toBe("hello from home root\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves exact bytes across short reads on single-chunk files", async () => {
    const root = await createTempDir("ren-file-stream-short-read-");
    const realOpen = fs.open.bind(fs);
    const openSpy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await realOpen(...args);
      const realRead = handle.read.bind(handle);
      handle.read = ((...readArgs: unknown[]) => {
        if (Buffer.isBuffer(readArgs[0]) && typeof readArgs[2] === "number") {
          readArgs[2] = Math.min(readArgs[2], 3);
        }
        return (realRead as (...inner: unknown[]) => Promise<unknown>)(...readArgs);
      }) as typeof handle.read;
      return handle;
    });

    try {
      const content = "abcdefghij\nklmnop\n";
      await writeFile(path.join(root, "short.txt"), content, "utf-8");

      const result = await readExplorerFile({
        root,
        relativePath: "short.txt",
      });

      expect(result.kind).toBe("text");
      expect(result.content).toBe(content);
    } finally {
      openSpy.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects ~-prefixed paths that resolve outside the workspace", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ren-file-explorer-outside-home-"));

    try {
      await expect(
        readExplorerFile({
          root,
          relativePath: "~/some/file.txt",
        }),
      ).rejects.toThrow("Access outside of workspace is not allowed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
