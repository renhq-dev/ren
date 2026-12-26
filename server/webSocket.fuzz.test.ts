import http from "node:http";
import net from "node:net";
import { Duplex } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../src/test/prng.ts";
import { acceptWebSocket, WS_NORMAL } from "./webSocket.ts";

const VALID_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const SEEDS = Array.from({ length: 24 }, (_, i) => 0x50c0_0001 + i * 2657);
const MAX_CONTROL_PAYLOAD = 125;
const MAX_FRAGMENTS = 256;

class MemoryDuplex extends Duplex {
  readonly written: Buffer[] = [];
  private readonly closeOnEnd: boolean;

  constructor(closeOnEnd = true) {
    super();
    this.closeOnEnd = closeOnEnd;
  }

  override _read(): void {}

  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.written.push(
      typeof chunk === "string" ? Buffer.from(chunk, encoding) : Buffer.from(chunk),
    );
    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    callback();
    if (this.closeOnEnd && !this.destroyed) {
      this.destroy();
    }
  }

  output(): Buffer {
    return Buffer.concat(this.written);
  }
}

interface ParsedServerFrame {
  fin: boolean;
  rsv: number;
  opcode: number;
  masked: boolean;
  payload: Buffer;
}

function assertInvariant(condition: boolean, detail: string): void {
  if (!condition) throw new Error(`WebSocket fuzz invariant failed: ${detail}`);
}

function makeUpgradeReq(overrides: Partial<http.IncomingMessage> = {}): http.IncomingMessage {
  const req = new http.IncomingMessage(new net.Socket());
  req.method = "GET";
  req.url = "/api/voice-live";
  req.headers = {
    upgrade: "websocket",
    connection: "Upgrade",
    "sec-websocket-version": "13",
    "sec-websocket-key": VALID_KEY,
  };
  return Object.assign(req, overrides);
}

function buildClientFrame(
  opcode: number,
  payload: Buffer,
  options: {
    fin?: boolean;
    rsv?: number;
    masked?: boolean;
    maskKey?: Buffer;
    lengthMode?: "auto" | "126" | "127";
    declaredLength?: bigint;
  } = {},
): Buffer {
  const fin = options.fin ?? true;
  const rsv = (options.rsv ?? 0) & 0x07;
  const masked = options.masked ?? true;
  const maskKey = options.maskKey ?? Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const lengthMode = options.lengthMode ?? "auto";
  const first = (fin ? 0x80 : 0) | (rsv << 4) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0;

  let header: Buffer;
  if (
    lengthMode === "127" ||
    options.declaredLength !== undefined ||
    (lengthMode === "auto" && payload.length >= 0x10000)
  ) {
    header = Buffer.alloc(10);
    header[0] = first;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(options.declaredLength ?? BigInt(payload.length), 2);
  } else if (lengthMode === "126" || (lengthMode === "auto" && payload.length >= 126)) {
    header = Buffer.alloc(4);
    header[0] = first;
    header[1] = maskBit | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.from([first, maskBit + payload.length]);
  }

  const body = Buffer.from(payload);
  if (masked) {
    for (let i = 0; i < body.length; i++) {
      body[i] = body.readUInt8(i) ^ maskKey.readUInt8(i & 3);
    }
  }
  return Buffer.concat([header, masked ? maskKey : Buffer.alloc(0), body]);
}

function parseServerFrames(raw: Buffer): ParsedServerFrame[] {
  const sep = raw.indexOf("\r\n\r\n");
  if (sep < 0) return [];
  let buf = raw.subarray(sep + 4);
  const frames: ParsedServerFrame[] = [];
  while (buf.length >= 2) {
    const first = buf.readUInt8(0);
    const second = buf.readUInt8(1);
    const fin = (first & 0x80) !== 0;
    const rsv = (first & 0x70) >> 4;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < 4) break;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) break;
      length = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    const maskLen = masked ? 4 : 0;
    if (buf.length < offset + maskLen + length) break;
    const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + length));
    frames.push({ fin, rsv, opcode, masked, payload });
    buf = buf.subarray(offset + maskLen + length);
  }
  return frames;
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

function randomBytes(rng: SeededPrng, length: number): Buffer {
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    out[i] = rng.int(256);
  }
  return out;
}

async function flushTicks(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await Promise.resolve();
}

async function feedChunked(
  socket: MemoryDuplex,
  stream: Buffer,
  rng: SeededPrng,
  mode: "one-byte" | "random" | "coalesced",
): Promise<void> {
  if (mode === "coalesced") {
    if (stream.length > 0 && !socket.destroyed) socket.push(stream);
    await flushTicks();
    return;
  }
  let pos = 0;
  while (pos < stream.length && !socket.destroyed) {
    const step = mode === "one-byte" ? 1 : 1 + rng.int(Math.min(32, stream.length - pos));
    socket.push(stream.subarray(pos, pos + step));
    pos += step;
    if (rng.bool(0.25)) await Promise.resolve();
  }
  await flushTicks();
}

const MULTIBYTE_POOL = ["a", "Z", "é", "ñ", "Ж", "€", "語", "漢", "😀", "🚀", "🧪", "👩"] as const;

function randomUtf8String(rng: SeededPrng, minChars: number, maxChars: number): string {
  const count = minChars + rng.int(maxChars - minChars + 1);
  let out = "";
  for (let i = 0; i < count; i++) out += rng.pick(MULTIBYTE_POOL);
  return out;
}

describe("webSocket RFC 6455 adversarial fuzz", () => {
  it("never throws or delivers forbidden frames across seeded malformed and random byte streams", async () => {
    const maxMessageBytes = 128;

    for (const seed of SEEDS) {
      await runSeeded("ws-malformed", seed, async (rng) => {
        const cases: { label: string; wire: Buffer; expectedCode?: number }[] = [
          {
            label: "unmasked-text",
            wire: buildClientFrame(0x1, Buffer.from("hi"), { masked: false }),
            expectedCode: 1002,
          },
          {
            label: "rsv-bits",
            wire: buildClientFrame(0x1, Buffer.from("hi"), { rsv: 1 + rng.int(7) }),
            expectedCode: 1002,
          },
          {
            label: "reserved-data-opcode",
            wire: buildClientFrame(3 + rng.int(5), Buffer.from("x")),
            expectedCode: 1002,
          },
          {
            label: "reserved-control-opcode",
            wire: buildClientFrame(0xb + rng.int(5), Buffer.from("x")),
            expectedCode: 1002,
          },
          {
            label: "fragmented-control",
            wire: buildClientFrame(rng.pick([0x8, 0x9, 0xa]), Buffer.from("p"), { fin: false }),
            expectedCode: 1002,
          },
          {
            label: "oversized-control-126",
            wire: buildClientFrame(rng.pick([0x8, 0x9, 0xa]), Buffer.alloc(126, 0x41)),
            expectedCode: 1002,
          },
          {
            label: "oversized-control-127",
            wire: buildClientFrame(0x9, Buffer.alloc(0), {
              lengthMode: "127",
              declaredLength: 200n,
            }),
            expectedCode: 1002,
          },
          {
            label: "64bit-msb-set",
            wire: buildClientFrame(0x2, Buffer.alloc(0), {
              lengthMode: "127",
              declaredLength: (1n << 63n) | BigInt(rng.int(1024)),
            }),
            expectedCode: 1002,
          },
          {
            label: "64bit-too-large-msb-clear",
            wire: buildClientFrame(0x2, Buffer.alloc(0), {
              lengthMode: "127",
              declaredLength: BigInt(maxMessageBytes + 1 + rng.int(10_000)),
            }),
            expectedCode: 1009,
          },
          {
            label: "invalid-utf8-text",
            wire: buildClientFrame(
              0x1,
              rng.pick([
                Buffer.from([0x80]),
                Buffer.from([0xc0, 0xaf]),
                Buffer.from([0xe0, 0x80, 0xaf]),
                Buffer.from([0xed, 0xa0, 0x80]),
                Buffer.from([0xf4, 0x90, 0x80, 0x80]),
                Buffer.from([0xc3, 0x28]),
              ]),
            ),
            expectedCode: 1007,
          },
          {
            label: "over-max-bytes",
            wire: buildClientFrame(0x2, Buffer.alloc(maxMessageBytes + 1, 0x55)),
            expectedCode: 1009,
          },
          {
            label: "over-max-fragments",
            wire: Buffer.concat([
              buildClientFrame(0x1, Buffer.from("a"), { fin: false }),
              ...Array.from({ length: MAX_FRAGMENTS }, () =>
                buildClientFrame(0x0, Buffer.alloc(0), { fin: false }),
              ),
            ]),
            expectedCode: 1009,
          },
          {
            label: "orphan-continuation",
            wire: buildClientFrame(0x0, Buffer.from("bad")),
            expectedCode: 1002,
          },
          {
            label: "nested-data-frame-mid-fragment",
            wire: Buffer.concat([
              buildClientFrame(0x1, Buffer.from("a"), { fin: false }),
              buildClientFrame(0x2, Buffer.from("b"), { fin: true }),
            ]),
            expectedCode: 1002,
          },
          {
            label: "random-garbage",
            wire: randomBytes(rng, 1 + rng.int(256)),
          },
        ];

        for (const testCase of cases) {
          const socket = new MemoryDuplex();
          const delivered: { data: Buffer; binary: boolean }[] = [];
          let closeCount = 0;

          const headSplit = rng.bool(0.4) ? rng.int(Math.min(testCase.wire.length, 16) + 1) : 0;
          const head = testCase.wire.subarray(0, headSplit);
          const rest = testCase.wire.subarray(headSplit);

          const conn = acceptWebSocket(
            makeUpgradeReq(),
            socket,
            head,
            {
              onMessage: (data, binary) => delivered.push({ data: Buffer.from(data), binary }),
              onClose: () => {
                closeCount += 1;
              },
            },
            maxMessageBytes,
          );
          expect(conn).not.toBeNull();

          const chunkMode = rng.pick(["one-byte", "random", "coalesced"] as const);
          await feedChunked(socket, rest, rng, chunkMode);

          if (!socket.destroyed) {
            conn?.close(WS_NORMAL);
            await flushTicks();
          }

          expect(closeCount, `${testCase.label} should invoke onClose once`).toBe(1);
          expect(conn?.isOpen()).toBe(false);

          for (const msg of delivered) {
            assertInvariant(
              msg.data.length <= maxMessageBytes,
              `${testCase.label} delivered ${msg.data.length} > ${maxMessageBytes}`,
            );
            assertInvariant(
              msg.binary || isValidUtf8(msg.data),
              `${testCase.label} delivered invalid UTF-8 text frame`,
            );
          }

          if (testCase.expectedCode !== undefined) {
            assertInvariant(
              delivered.length === 0,
              `${testCase.label} must not deliver (${delivered.length})`,
            );
            const closeFrames = parseServerFrames(socket.output()).filter((f) => f.opcode === 0x8);
            assertInvariant(closeFrames.length >= 1, `${testCase.label} must send close`);
            const actualCode = closeFrames[0]?.payload.readUInt16BE(0);
            assertInvariant(
              actualCode === testCase.expectedCode,
              `${testCase.label} close code ${String(actualCode)} !== ${testCase.expectedCode}`,
            );
          }
        }
      });
    }
  });

  it("round-trips fragmented UTF-8 and binary messages interleaved with pings under random chunking", async () => {
    const maxMessageBytes = 4096;

    for (const seed of SEEDS) {
      await runSeeded("ws-fragmented-roundtrip", seed, async (rng) => {
        const socket = new MemoryDuplex();
        const delivered: { data: Buffer; binary: boolean }[] = [];
        let closeCount = 0;

        const expectedMessages: { data: Buffer; binary: boolean }[] = [];
        const expectedPings: Buffer[] = [];
        const wireParts: Buffer[] = [];

        const messageCount = 4 + rng.int(6);
        for (let m = 0; m < messageCount; m++) {
          const binary = rng.bool();
          const fullPayload = binary
            ? randomBytes(rng, rng.int(512))
            : Buffer.from(randomUtf8String(rng, 1, 90), "utf8");
          expectedMessages.push({ data: fullPayload, binary });

          const fragCount = 1 + rng.int(Math.min(8, Math.max(1, fullPayload.length)));
          const cuts: number[] = [0];
          for (let c = 1; c < fragCount; c++) {
            cuts.push(rng.int(fullPayload.length + 1));
          }
          cuts.push(fullPayload.length);
          cuts.sort((a, b) => a - b);

          for (let f = 0; f < cuts.length - 1; f++) {
            const start = cuts[f] ?? 0;
            const end = cuts[f + 1] ?? fullPayload.length;
            const slice = fullPayload.subarray(start, end);
            const opcode = f === 0 ? (binary ? 0x2 : 0x1) : 0x0;
            const fin = f === cuts.length - 2;
            const maskKey = randomBytes(rng, 4);
            wireParts.push(buildClientFrame(opcode, slice, { fin, maskKey }));

            if (rng.bool(0.35)) {
              const pingPayload = randomBytes(rng, rng.int(MAX_CONTROL_PAYLOAD + 1));
              expectedPings.push(pingPayload);
              wireParts.push(buildClientFrame(0x9, pingPayload, { maskKey: randomBytes(rng, 4) }));
            }
            if (rng.bool(0.2)) {
              const pongPayload = randomBytes(rng, rng.int(32));
              wireParts.push(buildClientFrame(0xa, pongPayload, { maskKey: randomBytes(rng, 4) }));
            }
          }
        }

        const wire = Buffer.concat(wireParts);
        const headSplit = rng.bool(0.5) ? rng.int(Math.min(wire.length, 48) + 1) : 0;

        const conn = acceptWebSocket(
          makeUpgradeReq(),
          socket,
          wire.subarray(0, headSplit),
          {
            onMessage: (data, binary) => delivered.push({ data: Buffer.from(data), binary }),
            onClose: () => {
              closeCount += 1;
            },
          },
          maxMessageBytes,
        );
        expect(conn).not.toBeNull();

        const mode = rng.pick(["one-byte", "random", "coalesced"] as const);
        await feedChunked(socket, wire.subarray(headSplit), rng, mode);

        expect(delivered.length).toBe(expectedMessages.length);
        for (let i = 0; i < expectedMessages.length; i++) {
          expect(delivered[i]?.binary).toBe(expectedMessages[i]?.binary);
          expect(delivered[i]?.data.equals(expectedMessages[i]?.data ?? Buffer.alloc(0))).toBe(
            true,
          );
        }

        const pongs = parseServerFrames(socket.output()).filter((f) => f.opcode === 0xa);
        expect(pongs.length).toBe(expectedPings.length);
        for (let i = 0; i < expectedPings.length; i++) {
          expect(pongs[i]?.payload.equals(expectedPings[i] ?? Buffer.alloc(0))).toBe(true);
        }

        conn?.close(WS_NORMAL, "done");
        await flushTicks();
        expect(closeCount).toBe(1);
      });
    }
  });

  it("validates boundary close codes and truncates multi-byte UTF-8 close reasons cleanly", async () => {
    const boundaryCodes: readonly [number, boolean][] = [
      [0, false],
      [999, false],
      [1000, true],
      [1001, true],
      [1004, false],
      [1005, false],
      [1006, false],
      [1007, true],
      [1014, true],
      [1015, false],
      [2999, false],
      [3000, true],
      [4999, true],
      [5000, false],
    ];

    for (const [code, valid] of boundaryCodes) {
      const socket = new MemoryDuplex();
      let closeCount = 0;
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      const conn = acceptWebSocket(
        makeUpgradeReq(),
        socket,
        buildClientFrame(0x8, payload),
        {
          onMessage: () => {},
          onClose: () => {
            closeCount += 1;
          },
        },
        128,
      );
      expect(conn).not.toBeNull();
      await flushTicks();
      expect(closeCount).toBe(1);
      const closeFrame = parseServerFrames(socket.output()).find((f) => f.opcode === 0x8);
      expect(closeFrame).toBeDefined();
      expect(closeFrame?.payload.readUInt16BE(0)).toBe(valid ? code : 1002);
    }

    const alignedReasons = [
      "a".repeat(122) + "é",
      "a".repeat(121) + "€",
      "a".repeat(122) + "€",
      "a".repeat(120) + "😀",
      "a".repeat(121) + "😀",
      "a".repeat(122) + "😀",
      "a".repeat(123) + "😀",
      "😀".repeat(40),
      "語".repeat(50),
      "é".repeat(70),
    ];

    await runSeeded("ws-close-reason-utf8", 0x9911_2233, async (rng) => {
      const reasons = [
        ...alignedReasons,
        ...Array.from({ length: 40 }, () => randomUtf8String(rng, 50, 140)),
      ];
      for (const reason of reasons) {
        const socket = new MemoryDuplex();
        let closeCount = 0;
        const conn = acceptWebSocket(
          makeUpgradeReq(),
          socket,
          Buffer.alloc(0),
          {
            onMessage: () => {},
            onClose: () => {
              closeCount += 1;
            },
          },
          128,
        );
        conn?.close(WS_NORMAL, reason);
        await flushTicks();
        expect(closeCount).toBe(1);

        const closeFrame = parseServerFrames(socket.output()).find((f) => f.opcode === 0x8);
        expect(closeFrame).toBeDefined();
        const payload = closeFrame?.payload ?? Buffer.alloc(0);
        expect(payload.length).toBeLessThanOrEqual(MAX_CONTROL_PAYLOAD);
        expect(payload.readUInt16BE(0)).toBe(WS_NORMAL);
        const reasonBytes = payload.subarray(2);
        expect(reasonBytes.length).toBeLessThanOrEqual(MAX_CONTROL_PAYLOAD - 2);
        expect(isValidUtf8(reasonBytes)).toBe(true);
        const decoded = reasonBytes.toString("utf8");
        expect(reason.startsWith(decoded)).toBe(true);
      }
    });
  });

  it("caps inbound buffers on oversized head and data chunks while allowing coalesced valid bursts", async () => {
    const overCap = 1024 * 1024 + 1;

    const headSocket = new MemoryDuplex();
    let headClosed = 0;
    const headDelivered: Buffer[] = [];
    const headConn = acceptWebSocket(
      makeUpgradeReq(),
      headSocket,
      Buffer.alloc(overCap, 0x41),
      {
        onMessage: (data) => headDelivered.push(Buffer.from(data)),
        onClose: () => {
          headClosed += 1;
        },
      },
      64,
    );
    expect(headConn).not.toBeNull();
    expect(headClosed).toBe(0);
    await flushTicks();
    expect(headClosed).toBe(1);
    expect(headDelivered).toEqual([]);
    const headClose = parseServerFrames(headSocket.output()).find((f) => f.opcode === 0x8);
    expect(headClose?.payload.readUInt16BE(0)).toBe(1009);

    const dataSocket = new MemoryDuplex();
    let dataClosed = 0;
    const dataDelivered: Buffer[] = [];
    const dataConn = acceptWebSocket(
      makeUpgradeReq(),
      dataSocket,
      Buffer.alloc(0),
      {
        onMessage: (data) => dataDelivered.push(Buffer.from(data)),
        onClose: () => {
          dataClosed += 1;
        },
      },
      64,
    );
    expect(dataConn).not.toBeNull();
    dataSocket.push(Buffer.alloc(overCap, 0x42));
    await flushTicks();
    expect(dataClosed).toBe(1);
    expect(dataDelivered).toEqual([]);
    const dataClose = parseServerFrames(dataSocket.output()).find((f) => f.opcode === 0x8);
    expect(dataClose?.payload.readUInt16BE(0)).toBe(1009);

    const burstSocket = new MemoryDuplex();
    const burstDelivered: string[] = [];
    let burstClosed = 0;
    const burstConn = acceptWebSocket(
      makeUpgradeReq(),
      burstSocket,
      Buffer.alloc(0),
      {
        onMessage: (data) => burstDelivered.push(data.toString("utf8")),
        onClose: () => {
          burstClosed += 1;
        },
      },
      64,
    );
    const frames = Array.from({ length: 40 }, (_, i) =>
      buildClientFrame(0x1, Buffer.from(`frame-${i}-${"x".repeat(40)}`)),
    );
    const coalesced = Buffer.concat(frames);
    expect(coalesced.length).toBeGreaterThan(64 * 10);
    burstSocket.push(coalesced);
    await flushTicks();
    expect(burstDelivered).toHaveLength(40);
    expect(burstDelivered[0]).toBe(`frame-0-${"x".repeat(40)}`);
    expect(burstDelivered[39]).toBe(`frame-39-${"x".repeat(40)}`);
    burstConn?.close(WS_NORMAL);
    await flushTicks();
    expect(burstClosed).toBe(1);
  });

  it("cancels destroy timers on early socket close and tears down stalled sockets on timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const earlySocket = new MemoryDuplex(false);
      let earlyCloseCount = 0;
      const earlyConn = acceptWebSocket(
        makeUpgradeReq(),
        earlySocket,
        Buffer.alloc(0),
        {
          onMessage: () => {},
          onClose: () => {
            earlyCloseCount += 1;
          },
        },
        64,
      );
      earlyConn?.close(WS_NORMAL);
      expect(vi.getTimerCount()).toBe(1);
      earlySocket.destroy();
      await flushTicks();
      expect(earlyCloseCount).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      const stalledSocket = new MemoryDuplex(false);
      let stalledCloseCount = 0;
      const stalledConn = acceptWebSocket(
        makeUpgradeReq(),
        stalledSocket,
        Buffer.alloc(0),
        {
          onMessage: () => {},
          onClose: () => {
            stalledCloseCount += 1;
          },
        },
        64,
      );
      stalledConn?.close(WS_NORMAL);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      await flushTicks();
      expect(stalledCloseCount).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
