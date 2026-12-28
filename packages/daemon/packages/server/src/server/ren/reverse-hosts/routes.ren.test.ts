import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostClient } from "@ren/client/node";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ren/protocol/messages";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectedHosts, DaemonLinkEndpoint } from "../../connected-hosts/index.js";
import { SessionDelivery } from "../../session/owned-subscriptions/index.js";
import { registerReverseHost } from "./caller.js";
import { encodeFrame } from "./frames.js";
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
