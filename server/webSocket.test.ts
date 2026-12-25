import http from "node:http";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptWebSocket } from "./webSocket.ts";

const KEY = "dGhlIHNhbXBsZSBub25jZQ==";

function frame(opcode: number, payload: Buffer, { fin = true, masked = true } = {}): Buffer {
  const head = [(fin ? 0x80 : 0) | opcode];
  const mask = Buffer.from([1, 2, 3, 4]);
  if (payload.length < 126) head.push((masked ? 0x80 : 0) | payload.length);
  else head.push((masked ? 0x80 : 0) | 126, payload.length >> 8, payload.length & 0xff);
  const body = Buffer.from(payload);
  if (masked) {
    for (let i = 0; i < body.length; i++) body[i] = body.readUInt8(i) ^ mask.readUInt8(i & 3);
  }
  return Buffer.concat([Buffer.from(head), masked ? mask : Buffer.alloc(0), body]);
}

describe("acceptWebSocket", () => {
  let server: http.Server;
  let port: number;
  let received: { data: string; binary: boolean }[];
  let closed: number;

  beforeEach(async () => {
    received = [];
    closed = 0;
    server = http.createServer();
    server.on("upgrade", (req, socket, head) => {
      acceptWebSocket(
        req,
        socket,
        head,
        {
          onMessage: (data, binary) => received.push({ data: data.toString("utf8"), binary }),
          onClose: () => {
            closed += 1;
          },
        },
        64,
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const open = async (key = KEY) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    await new Promise<void>((resolve) => socket.on("connect", () => resolve()));
    socket.write(
      `GET /x HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`,
    );
    return { socket, output: () => Buffer.concat(chunks), ended };
  };

  it("answers the handshake and joins fragmented messages", async () => {
    const client = await open();
    await vi.waitFor(() => expect(client.output().toString()).toContain("101 Switching Protocols"));
    expect(client.output().toString()).toContain(
      "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
    );
    client.socket.write(frame(0x1, Buffer.from("hel"), { fin: false }));
    client.socket.write(frame(0x0, Buffer.from("lo")));
    client.socket.write(frame(0x2, Buffer.from([0x61, 0x62])));
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received).toEqual([
      { data: "hello", binary: false },
      { data: "ab", binary: true },
    ]);
    client.socket.destroy();
    await vi.waitFor(() => expect(closed).toBe(1));
  });

  it("answers a ping with a pong", async () => {
    const client = await open();
    await vi.waitFor(() => expect(client.output().length).toBeGreaterThan(0));
    const before = client.output().length;
    client.socket.write(frame(0x9, Buffer.from("p")));
    await vi.waitFor(() => expect(client.output().length).toBeGreaterThan(before));
    expect([...client.output().subarray(before)]).toEqual([0x8a, 1, 0x70]);
    client.socket.destroy();
  });

  it.each([
    ["an unmasked frame", () => frame(0x1, Buffer.from("x"), { masked: false }), 1002],
    ["a message over the limit", () => frame(0x2, Buffer.alloc(65)), 1009],
    ["a fragmented control frame", () => frame(0x9, Buffer.from("x"), { fin: false }), 1002],
    ["a reserved control opcode", () => frame(0xb, Buffer.from("x")), 1002],
    ["a close frame with a reserved code", () => frame(0x8, Buffer.from([0x03, 0xed])), 1002],
    ["a close frame with a one-byte payload", () => frame(0x8, Buffer.from([0x03])), 1002],
    ["text that isn't UTF-8", () => frame(0x1, Buffer.from([0xc3, 0x28])), 1007],
    [
      "endless empty continuation frames",
      () =>
        Buffer.concat([
          frame(0x1, Buffer.from("a"), { fin: false }),
          ...Array.from({ length: 300 }, () => frame(0x0, Buffer.alloc(0), { fin: false })),
        ]),
      1009,
    ],
  ])("closes on %s without delivering it", async (_name, build, code) => {
    const client = await open();
    client.socket.write(build());
    await client.ended;
    const out = client.output();
    const close = out.subarray(out.indexOf(Buffer.from([0x88])));
    expect(close.readUInt16BE(2)).toBe(code);
    expect(received).toEqual([]);
  });

  it("echoes a valid close code and releases the socket without waiting for the destroy timer", async () => {
    const client = await open();
    await vi.waitFor(() => expect(client.output().toString()).toContain("101"));
    client.socket.write(frame(0x8, Buffer.from([0x03, 0xe8])));
    const started = performance.now();
    await client.ended;
    expect(performance.now() - started).toBeLessThan(900);
    const out = client.output();
    const close = out.subarray(out.indexOf(Buffer.from([0x88])));
    expect(close.readUInt16BE(2)).toBe(1000);
  });

  it("rejects a malformed handshake", async () => {
    const client = await open("short");
    await client.ended;
    expect(client.output().toString()).toContain("400 Bad Request");
    expect(client.output().toString()).not.toContain("101");
  });
});
