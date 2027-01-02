import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostClient } from "@ren/client/node";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ren/protocol/messages";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectedHosts, DaemonLinkEndpoint } from "../../connected-hosts/index.js";
import {
  SessionDelivery,
  type SerializedJsonFrame,
} from "../../session/owned-subscriptions/index.js";
import { MAX_PHYSICAL_SOCKET_BUFFERED_BYTES } from "../../websocket/physical-socket.js";
import { registerReverseHost } from "./caller.js";
import {
  createReverseHostFrameRequestSerializer,
  createReverseHostFrameSerializer,
  encodeFrame,
} from "./frames.js";
import { ReverseHosts } from "./index.js";

const self = { serverId: "local", label: "Local" };
const hello = JSON.stringify({
  type: "hello",
  clientId: "caller",
  clientType: "cli",
  protocolVersion: 1,
  hostLink: true,
});
const info = (serverId = "peer", connectedHosts = true) =>
  JSON.stringify({
    type: "session",
    message: {
      type: "status",
      payload: { status: "server_info", serverId, features: { connectedHosts } },
    },
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function directory() {
  const reverse = new ReverseHosts(self.serverId);
  const explicit = new ConnectedHosts({ home: join(tmpdir(), crypto.randomUUID()), self });
  const hosts = reverse.merge(explicit);
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((_, message) => {
    sent.push(message);
  });
  async function register(serverId: string, principalId = "owner") {
    const socket = {};
    const request = {
      type: "ren.reverse_host.register.request",
      requestId: crypto.randomUUID(),
      label: serverId,
      serverId,
      version: null,
    } as const;
    await delivery.request(socket, request, async () => {
      reverse.dispatch(socket, delivery, request, principalId, () => 0);
    });
    return socket;
  }
  const open = (frame: Parameters<ConnectedHosts["openRoute"]>[0]["frame"], ended: () => void) =>
    hosts.openRoute({
      serverId: "peer",
      scopeId: "scope",
      sourceId: "mcp",
      originSessionId: "mcp",
      permissions: [],
      signal: new AbortController().signal,
      frame,
      ended,
    });
  function receive(socket: object, data: string | Uint8Array) {
    const message = sent.findLast((entry) => entry.type === "ren.reverse_host.open");
    if (!message) throw new Error("Missing route");
    const frame = encodeFrame(message.payload.routeId, data, 0)!;
    reverse.dispatch(
      socket,
      delivery,
      { type: "ren.reverse_host.frame.request", ...frame.payload },
      "owner",
      () => 0,
    );
  }
  return { hosts, sent, register, reverse, open, receive };
}

it("only the registering principal can replace an online or reconnecting peer", async () => {
  const { hosts, sent, register, reverse, open } = directory();
  const first = await register("peer");
  const ended = vi.fn();
  await open(vi.fn(), ended);
  await register("peer", "other");
  expect(sent.at(-1)).toMatchObject({ type: "rpc_error" });
  expect(ended).not.toHaveBeenCalled();
  const next = await register("peer");
  expect(ended).toHaveBeenCalledOnce();
  reverse.disconnect(first);
  expect((await hosts.list()).hosts).toMatchObject([{ status: "online" }]);
  reverse.disconnect(next);
  await register("peer", "other");
  expect(sent.at(-1)).toMatchObject({ type: "rpc_error" });
  await register("peer");
  expect((await hosts.list()).hosts).toMatchObject([{ status: "online" }]);
});

it("only evicts the oldest disconnection and refuses a full set of online hosts", async () => {
  const { hosts, sent, register, reverse } = directory();
  const sockets = await Promise.all(Array.from({ length: 128 }, (_, i) => register(String(i))));
  await register("new");
  expect(sent.at(-1)).toMatchObject({
    type: "rpc_error",
    payload: { error: "Reverse host limit reached" },
  });
  reverse.disconnect(sockets.at(91)!);
  reverse.disconnect(sockets.at(3)!);
  await register("new");
  const { hosts: rows } = await hosts.list();
  expect(rows).toHaveLength(128);
  expect(rows.find((row) => row.serverId === "91")).toBeUndefined();
  expect(rows.find((row) => row.serverId === "3")?.status).toBe("offline");
  expect(rows.find((row) => row.serverId === "new")?.status).toBe("online");
});

it("permits one hello, filters early messages and frees all stalled slots after 15 seconds", async () => {
  vi.useFakeTimers();
  const { register, open, receive } = directory();
  const socket = await register("peer");
  const stalled = vi.fn();
  for (let i = 0; i < 31; i++) await open(vi.fn(), stalled);
  const frame = vi.fn();
  const ended = vi.fn();
  const route = await open(frame, ended);
  await expect(open(frame, ended)).rejects.toMatchObject({ code: "resource_limit" });
  expect(() => route.send("{}")).toThrow(expect.objectContaining({ code: "invalid_message" }));
  route.send(hello);
  receive(socket, JSON.stringify({ type: "pong" }));
  expect(() => route.send(hello)).toThrow(expect.objectContaining({ code: "host_offline" }));
  receive(socket, info());
  await vi.advanceTimersByTimeAsync(14_999);
  expect(frame.mock.calls).toEqual([[info()]]);
  expect(stalled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(stalled).toHaveBeenCalledTimes(31);
  expect(ended).not.toHaveBeenCalled();
  route.send(new Uint8Array([1]));
  for (let i = 0; i < 31; i++) (await open(frame, ended)).send(hello);
});

it.each([
  [new Uint8Array([1]), "host_offline"],
  ["bad JSON", "host_offline"],
  [
    JSON.stringify({ type: "hello.rejected", reason: "incorrect_password" }),
    "authentication_failed",
  ],
  [info("other"), "server_id_mismatch"],
  [info("peer", false), "unsupported_capability"],
] as const)("classifies handshake frame %s as %s", async (data, code) => {
  const { register, open, receive } = directory();
  const socket = await register("peer");
  const ended = vi.fn();
  const frame = vi.fn();
  (await open(frame, ended)).send(hello);
  receive(socket, data);
  expect(ended).toHaveBeenCalledWith(code, expect.any(String));
  expect(frame).not.toHaveBeenCalled();
});

it("orders async writes and closes a failed route without forwarding queued data", async () => {
  const { register, open, receive } = directory();
  const socket = await register("peer");
  const pending = Promise.withResolvers<void>();
  const frame = vi.fn(() => pending.promise);
  const ended = vi.fn();
  (await open(frame, ended)).send(hello);
  receive(socket, info());
  receive(socket, "next");
  await Promise.resolve();
  expect(frame.mock.calls).toHaveLength(1);
  pending.reject(new Error("consumer closed"));
  await expect.poll(() => ended.mock.calls).toEqual([["resource_limit", expect.any(String)]]);
  expect(frame).toHaveBeenCalledOnce();
});

it("unsubscribes a silent registration and skips unregister after timeout", async () => {
  vi.useFakeTimers();
  const client = createHostClient("127.0.0.1:1234", { clientId: "caller" });
  const unsubscribe = vi.fn();
  vi.spyOn(client, "subscribeRawMessages").mockReturnValue(unsubscribe);
  vi.spyOn(client, "isConnected", "get").mockReturnValue(true);
  const send = vi.spyOn(client, "sendReverseHostMessage").mockResolvedValue();
  const release = registerReverseHost(self, "peer", client, vi.fn(), ["tunnel.manage"]);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(unsubscribe).toHaveBeenCalledOnce();
  await release("unregister");
  expect(send).toHaveBeenCalledOnce();
  await client.close();
});

it("validates forward link hellos before rewriting them as one-hop sessions", async () => {
  const messages: string[] = [];
  const invalid = JSON.stringify({ type: "hello", clientId: "caller" });
  let input = invalid;
  const closed = vi.fn();
  const delivery = new SessionDelivery(() => {});
  const link = new DaemonLinkEndpoint({
    identity: "peer",
    permissions: () => [],
    routed: () => false,
    bufferedAmount: () => 0,
    delivery,
    admit: async (socket) => {
      socket.on("message", (data: string) => messages.push(data));
      socket.once("close", closed);
      socket.feed(input);
    },
  });
  const request: SessionInboundMessage = {
    type: "hosts.link.open.request",
    requestId: "id",
    channelId: "channel",
  };
  await delivery.request({}, request, () => link.dispatch(request));
  expect(messages).toEqual([]);
  expect(closed).toHaveBeenCalledOnce();
  input = hello;
  await delivery.request({}, request, () => link.dispatch(request));
  expect(JSON.parse(messages.at(0)!)).toMatchObject({ routed: true, hostLink: false });
  await delivery.close();
});

it("bounds tiny frames when a consumer stops draining", async () => {
  const { register, open, receive } = directory();
  const socket = await register("peer");
  const pending = Promise.withResolvers<void>();
  const ended = vi.fn();
  (await open(() => pending.promise, ended)).send(hello);
  receive(socket, info());
  await Promise.resolve();
  for (let i = 0; i < 4096; i++) receive(socket, "x");
  expect(ended).toHaveBeenCalledWith("resource_limit", expect.any(String));
  pending.resolve();
});

it("bounds escaped output across caller sockets until writes drain", async () => {
  const client = createHostClient("127.0.0.1:1234", { clientId: "caller" });
  const subscribe = vi.spyOn(client, "subscribeRawMessages");
  const drain = Promise.withResolvers<void>();
  const send = vi.spyOn(client, "sendReverseHostMessage").mockImplementation(async (message) => {
    if (message.type === "ren.reverse_host.frame.request") await drain.promise;
  });
  const admit = vi.fn<Parameters<typeof registerReverseHost>[3]>().mockResolvedValue();
  const release = registerReverseHost(self, "peer", client, admit, ["tunnel.manage"]);
  const registration = send.mock.calls.at(0)![0];
  if (registration.type !== "ren.reverse_host.register.request")
    throw new Error("Missing registration");
  const receive = subscribe.mock.calls.at(0)![0];
  receive({
    type: "ren.reverse_host.register.response",
    payload: { requestId: registration.requestId },
  });
  for (let i = 0; i < 2; i++)
    receive({
      type: "ren.reverse_host.open",
      payload: { routeId: crypto.randomUUID(), permissions: [] },
    });
  const [first] = admit.mock.calls.at(0)!;
  const [second] = admit.mock.calls.at(1)!;
  const data = "\0".repeat(1024 * 1024);
  const writes = Array.from({ length: 5 }, () => first.send(data));
  try {
    await expect(second.send(data)).rejects.toThrow("output limit");
    expect(second.readyState).toBe(3);
    expect(first.readyState).toBe(1);
  } finally {
    drain.resolve();
    await Promise.all(writes);
    await release("disconnect");
    await client.close();
  }
  expect(first.bufferedAmount).toBe(0);
});

it("serializes reverse-host frames once per frame and forwards SerializedJsonFrame through emitAndWait", async () => {
  for (const subscriptionId of [undefined, 'sub-"quoted"\\界😀']) {
    const serialize = createReverseHostFrameSerializer('route-"id"\\界', subscriptionId);
    for (const sample of [
      "",
      '{"type":"pong","text":"hello \\"world\\"\\n"}',
      "control:\u0000\u0008\u001f line:\u2028\u2029 bom:\ufeff 界😀",
      new Uint8Array([0, 1, 128, 255]),
      new Uint8Array([10, 20, 30, 40, 50]).subarray(1, 4),
    ]) {
      const prepared = serialize(sample, 0);
      if (!prepared) throw new Error("Expected frame");
      const expected = JSON.stringify({ type: "session", message: prepared.message });
      expect(prepared.serialized.payload).toBe(expected);
      expect(prepared.serialized.bytes).toBe(Buffer.byteLength(expected));
      expect(prepared.bytes).toBe(prepared.serialized.bytes);
    }
  }

  for (const modern of [true, false]) {
    const reverse = new ReverseHosts(self.serverId);
    const explicit = new ConnectedHosts({ home: join(tmpdir(), crypto.randomUUID()), self });
    const hosts = reverse.merge(explicit);
    const delivered: Array<{
      message: SessionOutboundMessage;
      serialized: SerializedJsonFrame | undefined;
    }> = [];
    const delivery = new SessionDelivery((_socket, message, serialized) => {
      delivered.push({ message, serialized });
    });
    try {
      const socket = {};
      let buffered = 0;
      delivery.attach(socket, modern);
      const registerReq: SessionInboundMessage = {
        type: "ren.reverse_host.register.request",
        requestId: crypto.randomUUID(),
        label: "peer",
        serverId: "peer",
        version: null,
      };
      await delivery.request(socket, registerReq, async () => {
        reverse.dispatch(socket, delivery, registerReq, "owner", () => buffered);
      });
      const route = await hosts.openRoute({
        serverId: "peer",
        scopeId: "scope",
        sourceId: "mcp",
        originSessionId: "mcp",
        permissions: [],
        signal: new AbortController().signal,
        frame: vi.fn(),
        ended: vi.fn(),
      });
      const openMessage = delivered.findLast(
        (entry) => entry.message.type === "ren.reverse_host.open",
      );
      if (openMessage?.message.type !== "ren.reverse_host.open") throw new Error("Missing open");
      route.send(hello);
      const infoFrame = encodeFrame(openMessage.message.payload.routeId, info(), 0)!;
      reverse.dispatch(
        socket,
        delivery,
        { type: "ren.reverse_host.frame.request", ...infoFrame.payload },
        "owner",
        () => buffered,
      );

      delivered.length = 0;
      const stringifySpy = vi.spyOn(JSON, "stringify");
      for (let i = 0; i < 6; i++) {
        route.send(`{"seq":${i},"text":"hello \\"world\\""}`);
      }
      expect(stringifySpy).toHaveBeenCalledTimes(6);
      route.send(new Uint8Array([0, 127, 255]));
      expect(stringifySpy).toHaveBeenCalledTimes(6);
      stringifySpy.mockRestore();

      const frames = delivered.filter((entry) => entry.message.type === "ren.reverse_host.frame");
      expect(frames).toHaveLength(7);
      for (const entry of frames) {
        expect(entry.serialized).toBeDefined();
        if (!entry.serialized) throw new Error("Missing serialized frame");
        expect(entry.serialized.payload).toBe(
          JSON.stringify({ type: "session", message: entry.message }),
        );
        expect(entry.serialized.bytes).toBe(Buffer.byteLength(entry.serialized.payload));
      }

      buffered = MAX_PHYSICAL_SOCKET_BUFFERED_BYTES - 65536;
      expect(() => route.send("overflow")).toThrow(
        expect.objectContaining({ code: "resource_limit" }),
      );
    } finally {
      await delivery.close();
      await explicit.close();
    }
  }
});

it("serializes reverse-host caller writes once through the client transport with exact byte accounting and strict disconnect behavior", async () => {
  const serializeReq = createReverseHostFrameRequestSerializer('route-"req"\\界');
  for (const sample of [
    "",
    '{"type":"ping","text":"hello \\"world\\"\\n"}',
    "control:\u0000\u0008\u001f line:\u2028\u2029 bom:\ufeff 界😀",
    new Uint8Array([0, 1, 128, 255]),
    new Uint8Array([10, 20, 30, 40, 50]).subarray(1, 4),
  ]) {
    const prepared = serializeReq(sample, 0);
    if (!prepared) throw new Error("Expected request frame");
    const expected = JSON.stringify({ type: "session", message: prepared.message });
    expect(prepared.serialized.payload).toBe(expected);
    expect(prepared.serialized.bytes).toBe(Buffer.byteLength(expected));
    expect(prepared.bytes).toBe(prepared.serialized.bytes);
  }

  let messageHandler: ((data: unknown, isBinary: boolean) => void | Promise<void>) | undefined;
  let closeHandler: ((event?: unknown) => void) | undefined;
  let gate: { promise: Promise<void>; resolve: () => void } | null = null;
  const wireFrames: string[] = [];
  const client = createHostClient("127.0.0.1:1234", {
    clientId: "caller",
    frameCodecs: [],
    livenessHeartbeat: false,
    reconnect: { enabled: false },
    transportFactory: () => ({
      supportsDrain: true,
      send: async (data) => {
        if (typeof data !== "string") return;
        const parsed: unknown = JSON.parse(data);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "type" in parsed &&
          parsed.type === "hello"
        ) {
          void messageHandler?.(
            JSON.stringify({
              type: "session",
              message: {
                type: "status",
                payload: {
                  status: "server_info",
                  serverId: "peer",
                  features: { ownedSubscriptions: true, connectedHosts: true },
                },
              },
            }),
            false,
          );
          return;
        }
        wireFrames.push(data);
        if (gate) await gate.promise;
      },
      close: () => {
        closeHandler?.({ code: 1000, reason: "closed" });
      },
      onMessage: (handler) => {
        messageHandler = handler;
        return () => {
          messageHandler = undefined;
        };
      },
      onOpen: (handler) => {
        queueMicrotask(handler);
        return () => {};
      },
      onClose: (handler) => {
        closeHandler = handler;
        return () => {
          closeHandler = undefined;
        };
      },
      onError: () => () => {},
    }),
  });

  const admit = vi.fn<Parameters<typeof registerReverseHost>[3]>().mockResolvedValue();
  await client.connect();
  const release = registerReverseHost(self, "peer", client, admit, ["tunnel.manage"]);
  try {
    await expect.poll(() => wireFrames.length).toBe(1);
    const regWire = wireFrames[0];
    if (regWire === undefined) throw new Error("Missing registration frame");
    const regEnvelope: unknown = JSON.parse(regWire);
    if (
      typeof regEnvelope !== "object" ||
      regEnvelope === null ||
      !("message" in regEnvelope) ||
      typeof regEnvelope.message !== "object" ||
      regEnvelope.message === null ||
      !("type" in regEnvelope.message) ||
      !("requestId" in regEnvelope.message) ||
      typeof regEnvelope.message.requestId !== "string"
    ) {
      throw new Error("Unexpected registration envelope");
    }
    expect(regEnvelope.message.type).toBe("ren.reverse_host.register.request");
    await messageHandler?.(
      JSON.stringify({
        type: "session",
        message: {
          type: "ren.reverse_host.register.response",
          payload: { requestId: regEnvelope.message.requestId },
        },
      }),
      false,
    );
    const routeId = crypto.randomUUID();
    await messageHandler?.(
      JSON.stringify({
        type: "session",
        message: {
          type: "ren.reverse_host.open",
          payload: { routeId, permissions: ["tunnel.manage"] },
        },
      }),
      false,
    );
    await expect.poll(() => admit.mock.calls.length).toBe(1);
    const admitted = admit.mock.calls[0];
    if (!admitted) throw new Error("Missing admitted socket");
    const socket = admitted[0];
    wireFrames.length = 0;

    gate = Promise.withResolvers<void>();
    const textPayload = '{"type":"pong","text":"hello \\"world\\" 界😀"}';
    const stringifySpy = vi.spyOn(JSON, "stringify");
    const textWrite = socket.send(textPayload);
    await expect.poll(() => wireFrames.length).toBe(1);
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    const textWire = wireFrames[0];
    if (textWire === undefined) throw new Error("Missing text wire frame");
    expect(socket.bufferedAmount).toBe(Buffer.byteLength(textWire));
    gate.resolve();
    await textWrite;
    expect(socket.bufferedAmount).toBe(0);
    stringifySpy.mockRestore();
    expect(textWire).toBe(
      JSON.stringify({
        type: "session",
        message: {
          type: "ren.reverse_host.frame.request",
          routeId,
          binary: false,
          data: textPayload,
        },
      }),
    );

    gate = Promise.withResolvers<void>();
    const binaryPayload = new Uint8Array([0, 1, 127, 255]);
    const binarySpy = vi.spyOn(JSON, "stringify");
    const binaryWrite = socket.send(binaryPayload);
    await expect.poll(() => wireFrames.length).toBe(2);
    expect(binarySpy).toHaveBeenCalledTimes(0);
    const binaryWire = wireFrames[1];
    if (binaryWire === undefined) throw new Error("Missing binary wire frame");
    expect(socket.bufferedAmount).toBe(Buffer.byteLength(binaryWire));
    gate.resolve();
    await binaryWrite;
    expect(socket.bufferedAmount).toBe(0);
    binarySpy.mockRestore();
    expect(binaryWire).toBe(
      JSON.stringify({
        type: "session",
        message: {
          type: "ren.reverse_host.frame.request",
          routeId,
          binary: true,
          data: Buffer.from(binaryPayload).toString("base64"),
        },
      }),
    );

    gate = null;
    const beforeDrop = wireFrames.length;
    closeHandler?.({ code: 1006, reason: "dropped" });
    await expect(socket.send("after-disconnect")).rejects.toThrow("Transport not connected");
    expect(socket.readyState).toBe(3);
    expect(wireFrames.length).toBe(beforeDrop);
  } finally {
    gate?.resolve();
    await release("disconnect");
    await client.close();
  }
});
