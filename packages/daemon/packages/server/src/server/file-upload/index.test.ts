import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@ren/protocol/binary-frames/index";
import type { FileUploadResponse } from "../messages.js";
import { FileUploadRequestSchema } from "@ren/protocol/messages";
import { FileUploadStore, MAX_UPLOADED_IMAGE_BYTES, writeUploadedFile } from "./index.js";

const tempDirs: string[] = [];

describe("file uploads", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const request = (requestId: string, size = 1) => ({
    type: "file.upload.request" as const,
    fileName: "file.txt",
    mimeType: "text/plain",
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId,
    size,
  });

  it("bounds upload metadata and size on the wire and at both storage entry points", async () => {
    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome });
    const valid = request("a", MAX_UPLOADED_IMAGE_BYTES);
    expect(FileUploadRequestSchema.parse(valid)).toEqual(valid);
    for (const patch of [
      { size: MAX_UPLOADED_IMAGE_BYTES + 1 },
      { fileName: "x".repeat(1025) },
      { mimeType: "x".repeat(256) },
      { requestId: "x".repeat(256) },
      { requestId: "図".repeat(86) },
      { modifiedAt: "x".repeat(129) },
    ]) {
      expect(FileUploadRequestSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
    }
    const finished = vi.fn();
    uploads.beginUpload(request("big", MAX_UPLOADED_IMAGE_BYTES + 1), undefined, finished);
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({
      payload: { requestId: "big", file: null, error: expect.any(String) },
    }));
    const bytes = new Uint8Array(MAX_UPLOADED_IMAGE_BYTES + 1);
    await expect(writeUploadedFile({ ...valid, renHome, bytes })).rejects.toThrow("50 MiB");
    uploads.beginUpload(valid);
    await uploads.receiveFrame(uploadBegins("a"));
    await expect(uploads.receiveFrame({
      opcode: FileTransferOpcode.FileChunk, requestId: "a", payload: bytes,
    })).resolves.toMatchObject({ payload: { file: null, error: expect.stringContaining("50 MiB") } });
    expect(readdirSync(join(renHome, "uploads"))).toEqual([]);
  });

  it("limits pending count and reserved bytes independently per source and releases capacity", async () => {
    const uploads = new FileUploadStore({ renHome: makeRenHome() });
    const source = {};
    const finished = vi.fn();
    const cancel = Array.from({ length: 16 }, (_, i) => uploads.beginUpload(request(String(i)), source, finished));
    expect(finished).not.toHaveBeenCalled();
    uploads.beginUpload(request("overflow"), source, finished);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished.mock.calls[0]?.[0].payload.error).toMatch(/too many/i);
    const other = {};
    const first = uploads.beginUpload(request("a", MAX_UPLOADED_IMAGE_BYTES), other, finished);
    const second = uploads.beginUpload(request("b", MAX_UPLOADED_IMAGE_BYTES), other, finished);
    expect(finished).toHaveBeenCalledTimes(1);
    uploads.beginUpload(request("c"), other, finished);
    expect(finished.mock.calls[1]?.[0].payload.error).toContain("100 MiB");
    await first();
    await cancel.pop()?.();
    finished.mockClear();
    const next = uploads.beginUpload(request("overflow"), source, finished);
    const retry = uploads.beginUpload(request("c", MAX_UPLOADED_IMAGE_BYTES), other, finished);
    expect(finished).not.toHaveBeenCalled();
    await Promise.all([...cancel, next, retry, second].map((stop) => stop()));
  });

  it("stores chunked upload bytes and returns an uploaded-file attachment", async () => {
    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-upload"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-upload", "hello"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-upload", " world"))).resolves.toBeNull();

    const path = uploadedPath(renHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-upload"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-upload",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("hello world");
  });

  it("keeps the original file name for non-ASCII and punctuated names", async () => {
    const uploads = new FileUploadStore({ renHome: makeRenHome() });

    for (const fileName of [
      "2026年9月绩效计划表.xlsx",
      "테스트 파일 (1).xlsx",
      "résumé [final] & notes, v2.pdf",
      "cafe\u0301 हिंदी.txt",
    ]) {
      const file = await uploadNamed(uploads, fileName);
      expect(file?.fileName).toBe(fileName);
      expect(basename(file!.path)).toBe(fileName);
      expect(readFileSync(file!.path, "utf8")).toBe("hello world");
    }
  });

  it("replaces path separators, control characters, and characters Windows rejects", async () => {
    const uploads = new FileUploadStore({ renHome: makeRenHome() });

    await expect(uploadNamed(uploads, "../../etc/passwd")).resolves.toMatchObject({
      fileName: "passwd",
    });
    const backslashed = await uploadNamed(uploads, "dir\\name.txt");
    expect(backslashed?.fileName).not.toContain("\\");
    expect(backslashed?.fileName).toMatch(/name\.txt$/);
    await expect(uploadNamed(uploads, 'a<b>:"c|?*.txt')).resolves.toMatchObject({
      fileName: "a_b___c___.txt",
    });
    await expect(uploadNamed(uploads, "line\nbreak.txt")).resolves.toMatchObject({
      fileName: "line_break.txt",
    });
  });

  it("shortens a long non-ASCII name to the file system limit and keeps its extension", async () => {
    const uploads = new FileUploadStore({ renHome: makeRenHome() });

    const file = await uploadNamed(uploads, `${"绩".repeat(100)}.xlsx`);

    expect(file?.fileName).toBe(`${"绩".repeat(83)}.xlsx`);
    expect(Buffer.byteLength(file!.fileName)).toBeLessThanOrEqual(255);
    expect(readFileSync(file!.path, "utf8")).toBe("hello world");
  });

  it("rejects chunks beyond the declared size and removes the partial file", async () => {
    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 5,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-overflow",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-overflow"))).resolves.toBeNull();

    const path = uploadedPath(renHome, "notes.txt");
    const uploadDir = dirname(path);
    await expect(uploads.receiveFrame(uploadChunk("req-overflow", "hello!"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-overflow",
        file: null,
        error: "Upload exceeded declared size: expected 5, received 6.",
      },
    });
    expect(existsSync(path)).toBe(false);
    expect(existsSync(uploadDir)).toBe(false);
  });

  it("preserves chunk order when frames arrive before earlier disk writes finish", async () => {
    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-queued",
    });

    const results = await Promise.all([
      uploads.receiveFrame(uploadBegins("req-queued")),
      uploads.receiveFrame(uploadChunk("req-queued", "hello")),
      uploads.receiveFrame(uploadChunk("req-queued", " world")),
      uploads.receiveFrame(uploadEnds("req-queued")),
    ]);

    expect(results.slice(0, 3)).toEqual([null, null, null]);
    expect(results[3]?.payload.error).toBeNull();
    expect(readFileSync(uploadedPath(renHome, "notes.txt"), "utf8")).toBe("hello world");
  });

  it("replaces duplicate upload starts without letting the old stale timeout evict the replacement", async () => {
    vi.useFakeTimers();

    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome, staleUploadTimeoutMs: 50 });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "old.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-duplicate",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-duplicate"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-duplicate", "old"))).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(25);
    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "new.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-duplicate",
    });
    await vi.advanceTimersByTimeAsync(30);

    await expect(uploads.receiveFrame(uploadBegins("req-duplicate"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-duplicate", "new"))).resolves.toBeNull();
    const path = uploadedPath(renHome, "new.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-duplicate"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-duplicate",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "new.txt",
          mimeType: "text/plain",
          size: 3,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("new");
  });

  it("keeps an active upload alive beyond the initial stale timeout", async () => {
    vi.useFakeTimers();

    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome, staleUploadTimeoutMs: 50 });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-slow-active",
    });

    await vi.advanceTimersByTimeAsync(25);
    await expect(uploads.receiveFrame(uploadBegins("req-slow-active"))).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30);
    await expect(uploads.receiveFrame(uploadChunk("req-slow-active", "hello"))).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30);
    await expect(
      uploads.receiveFrame(uploadChunk("req-slow-active", " world")),
    ).resolves.toBeNull();

    const path = uploadedPath(renHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-slow-active"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-slow-active",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("hello world");
  });
  it("rejects a repeated begin after data and removes the upload", async () => {
    const { renHome, uploads, receipts } = setupUpload("t1");
    await uploads.receiveFrame(uploadBegins("t1"));
    await uploads.receiveFrame(uploadChunk("t1", "abc"));
    const path = uploadedPath(renHome, "f.bin");
    const repeated = await uploads.receiveFrame(uploadBegins("t1"));
    const lateChunk = await uploads.receiveFrame(uploadChunk("t1", "d"));
    const lateEnd = await uploads.receiveFrame(uploadEnds("t1"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("Upload begin frame repeated.");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
    expect
      .soft(repeated?.payload)
      .toMatchObject({ file: null, error: "Upload begin frame repeated." });
    expect.soft(lateChunk).toBeNull();
    expect.soft(lateEnd).toBeNull();
    expect.soft(existsSync(path)).toBe(false);
    expect.soft(existsSync(dirname(path))).toBe(false);
  });

  it("rejects a repeated begin before any data", async () => {
    const { uploads, receipts } = setupUpload("t2");
    await uploads.receiveFrame(uploadBegins("t2"));
    const repeated = await uploads.receiveFrame(uploadBegins("t2"));
    const chunk = await uploads.receiveFrame(uploadChunk("t2", "abc"));
    const end = await uploads.receiveFrame(uploadEnds("t2"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("Upload begin frame repeated.");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
    expect
      .soft(repeated?.payload)
      .toMatchObject({ file: null, error: "Upload begin frame repeated." });
    expect.soft(chunk).toBeNull();
    expect.soft(end).toBeNull();
  });

  it("rejects a repeated begin sent without awaiting earlier frames", async () => {
    const { uploads, receipts } = setupUpload("t3");
    const results = await Promise.all([
      uploads.receiveFrame(uploadBegins("t3")),
      uploads.receiveFrame(uploadChunk("t3", "abc")),
      uploads.receiveFrame(uploadBegins("t3")),
      uploads.receiveFrame(uploadEnds("t3")),
    ]);
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("Upload begin frame repeated.");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
    expect.soft(results[3]).toBeNull();
  });

  it("rejects end without begin for a zero-byte upload", async () => {
    const { uploads, receipts } = setupUpload("t4", 0);
    await uploads.receiveFrame(uploadEnds("t4"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("Upload ended before file begin.");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("rejects end without begin for a non-empty upload", async () => {
    const { uploads, receipts } = setupUpload("t5");
    await uploads.receiveFrame(uploadEnds("t5"));
    await flushReceipts();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.error).toBe("Upload ended before file begin.");
    expect(receipts[0]?.hasFile).toBe(false);
    expect(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("rejects an upload whose file was deleted before end", async () => {
    const { renHome, uploads, receipts } = setupUpload("t6");
    await uploads.receiveFrame(uploadBegins("t6"));
    await uploads.receiveFrame(uploadChunk("t6", "abc"));
    const path = uploadedPath(renHome, "f.bin");
    rmSync(path);
    await uploads.receiveFrame(uploadEnds("t6"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("missing on disk");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("rejects an upload whose file was truncated before end", async () => {
    const { renHome, uploads, receipts } = setupUpload("t7");
    await uploads.receiveFrame(uploadBegins("t7"));
    await uploads.receiveFrame(uploadChunk("t7", "abc"));
    const path = uploadedPath(renHome, "f.bin");
    truncateSync(path, 1);
    await uploads.receiveFrame(uploadEnds("t7"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("found 1 on disk");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("rejects an upload whose file grew before end", async () => {
    const { renHome, uploads, receipts } = setupUpload("t8");
    await uploads.receiveFrame(uploadBegins("t8"));
    await uploads.receiveFrame(uploadChunk("t8", "abc"));
    const path = uploadedPath(renHome, "f.bin");
    appendFileSync(path, "d");
    await uploads.receiveFrame(uploadEnds("t8"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("found 4 on disk");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("rejects an upload whose file was replaced by a directory", async () => {
    const { renHome, uploads, receipts } = setupUpload("t9");
    await uploads.receiveFrame(uploadBegins("t9"));
    await uploads.receiveFrame(uploadChunk("t9", "abc"));
    const path = uploadedPath(renHome, "f.bin");
    rmSync(path);
    mkdirSync(path);
    await uploads.receiveFrame(uploadEnds("t9"));
    await flushReceipts();
    expect.soft(describeReceipts(receipts)).toContain("not a regular file");
    expect.soft(receipts).toHaveLength(1);
    expect.soft(receipts[0]?.hasFile).toBe(false);
    expect.soft(receipts[0]?.uploadEntries).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "rejects an upload whose file was replaced by a symbolic link",
    async () => {
      const { renHome, uploads, receipts } = setupUpload("t10");
      const target = join(renHome, "outside-target.bin");
      writeFileSync(target, "xyz");
      await uploads.receiveFrame(uploadBegins("t10"));
      await uploads.receiveFrame(uploadChunk("t10", "abc"));
      const path = uploadedPath(renHome, "f.bin");
      rmSync(path);
      symlinkSync(target, path);
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect(statSync(path).size).toBe(3);
      await uploads.receiveFrame(uploadEnds("t10"));
      await flushReceipts();
      expect.soft(describeReceipts(receipts)).toContain("not a regular file");
      expect.soft(receipts).toHaveLength(1);
      expect.soft(receipts[0]?.hasFile).toBe(false);
      expect.soft(receipts[0]?.uploadEntries).toEqual([]);
      expect.soft(existsSync(target)).toBe(true);
      expect.soft(readFileSync(target, "utf8")).toBe("xyz");
    },
  );

  it("rejects an upload that received fewer bytes than declared", async () => {
    const { uploads, receipts } = setupUpload("t11");
    await uploads.receiveFrame(uploadBegins("t11"));
    await uploads.receiveFrame(uploadChunk("t11", "ab"));
    await uploads.receiveFrame(uploadEnds("t11"));
    await flushReceipts();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.error).toContain("Upload size mismatch");
    expect(receipts[0]?.hasFile).toBe(false);
    expect(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("rejects chunks that arrive before begin", async () => {
    const { uploads, receipts } = setupUpload("t12");
    const chunk = await uploads.receiveFrame(uploadChunk("t12", "abc"));
    const begin = await uploads.receiveFrame(uploadBegins("t12"));
    const end = await uploads.receiveFrame(uploadEnds("t12"));
    await flushReceipts();
    expect(chunk?.payload).toMatchObject({
      file: null,
      error: "Upload chunks arrived before file begin.",
    });
    expect(begin).toBeNull();
    expect(end).toBeNull();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.error).toContain("Upload chunks arrived before file begin.");
    expect(receipts[0]?.hasFile).toBe(false);
    expect(receipts[0]?.uploadEntries).toEqual([]);
  });

  it("ignores chunks and a second end after a completed upload", async () => {
    const { renHome, uploads, receipts } = setupUpload("t13");
    await uploads.receiveFrame(uploadBegins("t13"));
    await uploads.receiveFrame(uploadChunk("t13", "abc"));
    await uploads.receiveFrame(uploadEnds("t13"));
    const chunk = await uploads.receiveFrame(uploadChunk("t13", "zzz"));
    const end = await uploads.receiveFrame(uploadEnds("t13"));
    await flushReceipts();
    expect(chunk).toBeNull();
    expect(end).toBeNull();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      error: null,
      hasFile: true,
      kind: "regular",
      diskSize: 3,
      content: "abc",
      responseSize: 3,
    });
    expect(readFileSync(uploadedPath(renHome, "f.bin"), "utf8")).toBe("abc");
  });

  it("accepts a zero-byte upload with begin then end", async () => {
    const { uploads, receipts } = setupUpload("t14", 0);
    await uploads.receiveFrame(uploadBegins("t14"));
    await uploads.receiveFrame(uploadEnds("t14"));
    await flushReceipts();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      error: null,
      hasFile: true,
      kind: "regular",
      diskSize: 0,
      responseSize: 0,
    });
  });

  it("holds the upload invariants for every short frame sequence", async () => {
    const renHome = makeRenHome();
    const uploads = new FileUploadStore({ renHome });
    const violations: string[] = [];
    let runs = 0;
    for (const size of DECLARED_SIZES) {
      for (const steps of sequencesUpTo(MAX_SEQUENCE_LENGTH)) {
        const requestId = `exhaustive-${runs++}`;
        let arrived = "";
        let chunkCount = 0;
        const receipts: ReceiptSnapshot[] = [];
        const cancel = beginRecordedUpload(
          uploads,
          renHome,
          requestId,
          size,
          receipts,
          () => arrived,
        );
        for (const step of steps) {
          if (step === "begin") await uploads.receiveFrame(uploadBegins(requestId));
          if (step === "chunk") {
            const text = String.fromCharCode(97 + chunkCount++);
            arrived += text;
            await uploads.receiveFrame(uploadChunk(requestId, text));
          }
          if (step === "end") await uploads.receiveFrame(uploadEnds(requestId));
          if (step === "tamper") deleteUploadedFile(renHome);
        }
        await flushReceipts();
        const prefix = `declared=${size} seq=${steps.join(">") || "<empty>"}: `;
        for (const receipt of receipts) collectReceiptViolations(violations, prefix, receipt, size);
        if (receipts.length > 1)
          violations.push(prefix + `more than one receipt (${receipts.length})`);
        if (steps.includes("end") && receipts.length === 0)
          violations.push(prefix + "end was sent but no receipt arrived");
        await cancel();
        rmSync(join(renHome, "uploads"), { recursive: true, force: true });
      }
    }
    expect(runs).toBe(2730);
    expect({ count: violations.length, first: violations.slice(0, 10) }).toEqual({
      count: 0,
      first: [],
    });
  }, 120_000);
});

let uploadCount = 0;

async function uploadNamed(uploads: FileUploadStore, fileName: string) {
  const requestId = `req-named-${uploadCount++}`;
  uploads.beginUpload({
    type: "file.upload.request",
    fileName,
    mimeType: "text/plain",
    size: 11,
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId,
  });
  await uploads.receiveFrame(uploadBegins(requestId));
  await uploads.receiveFrame(uploadChunk(requestId, "hello world"));
  const response = await uploads.receiveFrame(uploadEnds(requestId));
  expect(response?.payload.error).toBeNull();
  return response?.payload.file;
}

function makeRenHome(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "file-upload-test-")));
  tempDirs.push(root);
  return root;
}

function uploadBegins(requestId: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId,
      metadata: {
        mime: "text/plain",
        size: 11,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
        fileName: "notes.txt",
      },
    }),
  );
}

function uploadChunk(requestId: string, text: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId,
      payload: new TextEncoder().encode(text),
    }),
  );
}

function uploadEnds(requestId: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileEnd,
      requestId,
    }),
  );
}

function decodeUploadFrame(bytes: Uint8Array): FileTransferFrame {
  const frame = decodeFileTransferFrame(bytes);
  if (!frame) {
    throw new Error("Expected file transfer frame");
  }
  return frame;
}

function uploadedPath(renHome: string, fileName: string): string {
  const root = join(renHome, "uploads");
  const file = readdirSync(root)
    .map((id) => join(root, id, fileName))
    .find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`Upload file ${fileName} is missing`);
  return file;
}

interface ReceiptSnapshot {
  error: string | null;
  hasFile: boolean;
  filePath: string | null;
  responseSize: number | null;
  kind: "missing" | "regular" | "other";
  diskSize: number | null;
  content: string | null;
  uploadEntries: string[];
  arrived: string;
}

function describeReceipts(receipts: ReceiptSnapshot[]): string {
  if (receipts.length !== 1) return `<${receipts.length} receipts>`;
  return receipts[0].error ?? "<success: no error>";
}

function beginRecordedUpload(
  uploads: FileUploadStore,
  renHome: string,
  requestId: string,
  size: number,
  receipts: ReceiptSnapshot[],
  arrived: () => string = () => "",
): () => Promise<void> {
  return uploads.beginUpload(
    {
      type: "file.upload.request",
      fileName: "f.bin",
      mimeType: "text/plain",
      size,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId,
    },
    undefined,
    (response: FileUploadResponse | null) => {
      if (!response) return;
      const file = response.payload.file;
      const path = file?.path ?? null;
      let stats: ReturnType<typeof lstatSync> | null = null;
      if (path) {
        try {
          stats = lstatSync(path);
        } catch {
          /* File may be absent at delivery. */
        }
      }
      let kind: ReceiptSnapshot["kind"] = "missing";
      if (stats) kind = stats.isFile() ? "regular" : "other";
      const root = join(renHome, "uploads");
      receipts.push({
        error: response.payload.error,
        hasFile: file !== null,
        filePath: path,
        responseSize: file?.size ?? null,
        kind,
        diskSize: stats?.size ?? null,
        content: kind === "regular" && path ? readFileSync(path, "utf8") : null,
        uploadEntries: existsSync(root) ? readdirSync(root) : [],
        arrived: arrived(),
      });
    },
  );
}

function setupUpload(requestId: string, size = 3) {
  const renHome = makeRenHome();
  const uploads = new FileUploadStore({ renHome });
  const receipts: ReceiptSnapshot[] = [];
  beginRecordedUpload(uploads, renHome, requestId, size, receipts);
  return { renHome, uploads, receipts };
}

async function flushReceipts(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

type Step = "begin" | "chunk" | "end" | "tamper";
const STEPS: Step[] = ["begin", "chunk", "end", "tamper"];
const MAX_SEQUENCE_LENGTH = 5;
const DECLARED_SIZES = [0, 2];
function* sequencesUpTo(maxLength: number): Generator<Step[]> {
  let level: Step[][] = [[]];
  yield [];
  for (let length = 1; length <= maxLength; length++) {
    level = level.flatMap((prefix) => STEPS.map((step) => prefix.concat(step)));
    yield* level;
  }
}

function deleteUploadedFile(renHome: string): void {
  const root = join(renHome, "uploads");
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root)) rmSync(join(root, entry, "f.bin"), { force: true });
}

function collectReceiptViolations(
  violations: string[],
  prefix: string,
  receipt: ReceiptSnapshot,
  size: number,
): void {
  if (receipt.hasFile) {
    if (receipt.kind === "missing")
      violations.push(prefix + "success receipt names a missing file");
    if (receipt.kind === "other")
      violations.push(prefix + "success receipt names a non-regular file");
    if (receipt.diskSize !== size)
      violations.push(
        prefix + `success receipt but disk size ${receipt.diskSize} != declared ${size}`,
      );
    if (receipt.content !== receipt.arrived)
      violations.push(
        prefix +
          `success receipt but content "${receipt.content}" != arrival order "${receipt.arrived}"`,
      );
    if (receipt.responseSize !== size)
      violations.push(
        prefix + `success receipt response size ${receipt.responseSize} != declared ${size}`,
      );
  }
  if (receipt.error && receipt.uploadEntries.length)
    violations.push(
      prefix + `error receipt left uploads residue: ${receipt.uploadEntries.join(",")}`,
    );
}
