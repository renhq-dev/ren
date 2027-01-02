import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isPlatform } from "../test-utils/platform.js";
import { encodeFrame, FrameDecoder, TerminalWorkerFrameError } from "./terminal-worker-frames.js";
import { createConnection, createServer, type Server } from "node:net";
import { randomUUID } from "node:crypto";
import {
  connectTerminalWorker,
  probeTerminalWorkerSocket,
  TerminalWorkerConnectError,
} from "./terminal-worker-client.js";
import { launchTerminalWorker } from "./terminal-worker-launch.js";
import { terminalWorkerRecordPath } from "./terminal-worker-record.js";

const temporaryDirs: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("terminal worker frames", () => {
  it("decodes frames split across chunks and several frames in one chunk", () => {
    const first = encodeFrame({ type: "a", data: new Map([["k", 1]]) });
    const second = encodeFrame({ type: "b" });
    const joined = Buffer.concat([first, second]);
    const decoder = new FrameDecoder();
    expect(decoder.push(joined.subarray(0, 3))).toEqual([]);
    expect(decoder.push(joined.subarray(3, first.length + 2))).toEqual([
      { type: "a", data: new Map([["k", 1]]) },
    ]);
    expect(decoder.push(joined.subarray(first.length + 2))).toEqual([{ type: "b" }]);
  });

  it("rejects a frame header announcing an oversized payload", () => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(0xffffffff, 0);
    expect(() => new FrameDecoder().push(header)).toThrow(TerminalWorkerFrameError);
  });

  it("rejects an oversized frame header split across chunks", () => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(0x10000001, 0);
    const decoder = new FrameDecoder();
    expect(decoder.push(Buffer.alloc(0))).toEqual([]);
    expect(decoder.push(header.subarray(0, 1))).toEqual([]);
    expect(decoder.push(header.subarray(1, 3))).toEqual([]);
    expect(() => decoder.push(header.subarray(3, 4))).toThrow(TerminalWorkerFrameError);
  });

  it("decodes frames split across 1-byte chunks, empty chunks, and large multi-chunk frames with trailing frames", () => {
    const tiny = encodeFrame({ type: "tiny", ok: true });
    const largePayload = Buffer.alloc(128 * 1024, 0x5a);
    const large = encodeFrame({ type: "large", data: largePayload });
    const tail = encodeFrame({ type: "tail", seq: 3 });

    const decoder = new FrameDecoder();
    const received: unknown[] = [];
    for (let i = 0; i < tiny.length; i += 1) {
      received.push(...decoder.push(Buffer.alloc(0)));
      received.push(...decoder.push(tiny.subarray(i, i + 1)));
    }
    const combined = Buffer.concat([large, tail]);
    const chunkSize = 1024;
    for (let offset = 0; offset < combined.length; offset += chunkSize) {
      received.push(
        ...decoder.push(combined.subarray(offset, Math.min(combined.length, offset + chunkSize))),
      );
    }

    expect(received).toEqual([
      { type: "tiny", ok: true },
      { type: "large", data: largePayload },
      { type: "tail", seq: 3 },
    ]);
  });

  it("throws on a zero-length or corrupt payload frame", () => {
    const zeroHeader = Buffer.alloc(4);
    expect(() => new FrameDecoder().push(zeroHeader)).toThrow();
    const corrupt = Buffer.alloc(8);
    corrupt.writeUInt32BE(4, 0);
    corrupt.writeUInt32BE(0xdeadbeef, 4);
    expect(() => new FrameDecoder().push(corrupt)).toThrow();
  });
});

describe("terminal worker authentication", () => {
  it("closes a connection with the wrong secret and accepts the record's secret", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "tw-auth-"));
    temporaryDirs.push(renHome);
    const { record, recordPath } = await launchTerminalWorker({
      renHome,
      renVersion: "0.0.0-test",
    });
    expect(recordPath).toBe(terminalWorkerRecordPath(renHome, record.pid));
    if (!isPlatform("win32")) {
      expect(statSync(recordPath).mode & 0o777).toBe(0o600);
      expect(statSync(record.socketPath).mode & 0o777).toBe(0o600);
    }

    await expect(
      connectTerminalWorker({ socketPath: record.socketPath, secret: "wrong-secret" }),
    ).rejects.toBeInstanceOf(TerminalWorkerConnectError);

    const connection = await connectTerminalWorker({
      socketPath: record.socketPath,
      secret: record.secret,
    });
    expect(connection.workerPid).toBe(record.pid);
    // With no terminals, a worker whose controller leaves exits and removes its record.
    connection.disconnect();
    await waitUntil(() => !existsSync(recordPath), 10_000);
  });
});

it("bounds a stalled framed writer to one chunk and resumes in order", async () => {
  const { attachFramedSocket } = await import("./terminal-worker-frames.js");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test address");
  const accepted = new Promise<import("node:net").Socket>((resolve) =>
    server.once("connection", resolve),
  );
  const reader = createConnection(address.port, "127.0.0.1");
  reader.pause();
  const writer = await accepted;
  const framed = attachFramedSocket(writer, () => {});
  let completed = 0;
  let peakQueuedBytes = 0;
  const received: number[] = [];
  attachFramedSocket(reader, (value) => received.push((value as { index: number }).index));
  const sending = (async () => {
    for (let index = 0; index < 512; index++) {
      const pending = framed.sendAndWait({ index, data: Buffer.alloc(64 * 1024) });
      peakQueuedBytes = Math.max(peakQueuedBytes, writer.writableLength);
      await pending;
      completed++;
    }
  })();
  try {
    await waitUntil(() => writer.writableLength > 0, 10000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(completed).toBeLessThan(512);
    expect(peakQueuedBytes).toBeLessThan(65 * 1024);
    reader.resume();
    await sending;
    await waitUntil(() => received.length === 512, 10000);
    expect(received).toEqual(Array.from({ length: 512 }, (_, index) => index));
    expect(writer.destroyed).toBe(false);
  } finally {
    reader.destroy();
    writer.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// The probe decides whether a live pid named by an unidentifiable worker record is still the
// worker. A refused answer retires the record, so it must hold for a Windows named pipe too.
describe("terminal worker socket probe", () => {
  function socketPath(): string {
    if (isPlatform("win32")) return `\\\\.\\pipe\\ren-tw-probe-${randomUUID()}`;
    const directory = mkdtempSync(path.join(tmpdir(), "tw-probe-"));
    temporaryDirs.push(directory);
    return path.join(directory, "w.sock");
  }

  async function serve(at: string): Promise<Server> {
    const server = createServer((socket) => socket.on("error", () => {}));
    await new Promise<void>((resolve) => server.listen(at, resolve));
    return server;
  }

  it("answers accepting while a worker serves the socket", async () => {
    const at = socketPath();
    const server = await serve(at);
    try {
      expect(await probeTerminalWorkerSocket(at)).toBe("accepting");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("answers refused for a socket nobody ever served", async () => {
    expect(await probeTerminalWorkerSocket(socketPath())).toBe("refused");
  });

  it("answers refused once the worker that served the socket closed it", async () => {
    const at = socketPath();
    const server = await serve(at);
    await new Promise((resolve) => server.close(resolve));
    expect(await probeTerminalWorkerSocket(at)).toBe("refused");
  });
});
