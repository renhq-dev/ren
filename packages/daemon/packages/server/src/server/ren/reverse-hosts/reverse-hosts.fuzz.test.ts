import { createHostClient } from "@ren/client/node";
import { MAX_HOST_CHANNEL_FRAME_BYTES } from "@ren/protocol/binary-frames/index";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ren/protocol/messages";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { ConnectedHosts } from "../../connected-hosts/index.js";
import { SessionDelivery } from "../../session/owned-subscriptions/index.js";
import { MAX_PHYSICAL_SOCKET_BUFFERED_BYTES } from "../../websocket/physical-socket.js";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { registerReverseHost } from "./caller.js";
import { decodeFrame, encodeFrame, MAX_ROUTES } from "./frames.js";
import { ReverseHosts } from "./index.js";

const self = { serverId: "local", label: "Local" };
const hello = JSON.stringify({
  type: "hello",
  clientId: "cli",
  clientType: "cli",
  protocolVersion: 1,
});
const info = JSON.stringify({
  type: "session",
  message: {
    type: "status",
    payload: { status: "server_info", serverId: "peer", features: { connectedHosts: true } },
  },
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("preserves canonical frames up to the byte limit and reserves socket headroom", () => {
  const pick = seededPick(0x4a01);
  const max = MAX_HOST_CHANNEL_FRAME_BYTES;
  for (const size of [0, 1, 2, 3, 4, 255, 4096, max]) {
    const bytes = Buffer.alloc(size, pick([0, 0xfe, 0xff, 42]));
    const text = "界".repeat(Math.floor(size / 3)) + pick(["\n", "a", '"']).repeat(size % 3);
    for (const data of [bytes, text]) {
      const frame = encodeFrame("route", data, 0);
      if (!frame) throw new Error(`Rejected ${size} bytes`);
      const decoded = decodeFrame(frame.payload);
      const matches =
        typeof data === "string"
          ? decoded === data
          : Buffer.isBuffer(decoded) && decoded.equals(data);
      expect(matches).toBe(true);
      const limit = MAX_PHYSICAL_SOCKET_BUFFERED_BYTES - 65536 - frame.bytes;
      expect(encodeFrame("route", data, limit)).not.toBeNull();
      expect(encodeFrame("route", data, limit + 1)).toBeNull();
    }
  }
  for (const size of [1, 2, 3, 4, 255, 4096]) {
    const encoded = Buffer.alloc(size, pick([0, 255])).toString("base64");
    for (const data of [encoded.slice(0, -1), encoded + "=", pick([" ", "\n", "\t"]) + encoded]) {
      expect(decodeFrame({ binary: true, data })).toBeNull();
    }
  }
  const oversized = "x".repeat(max + 1);
  expect(encodeFrame("route", oversized, 0)).toBeNull();
  expect(encodeFrame("route", Buffer.alloc(max + 1), 0)).toBeNull();
  expect(decodeFrame({ binary: false, data: oversized })).toBeNull();
  for (const data of ["AB==", "AA=A", "A===", "A".repeat(Math.ceil(max / 3) * 4 + 4)]) {
    expect(decodeFrame({ data, binary: true })).toBeNull();
  }
});

async function directory() {
  const reverse = new ReverseHosts(self.serverId);
  const explicit = new ConnectedHosts({ home: await tempDir(), self });
  const hosts = reverse.merge(explicit);
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((_, message) => {
    sent.push(message);
  });
  onTestFinished(async () => {
    await delivery.close();
    await explicit.close();
  });
  const dispatch = (socket: object, request: SessionInboundMessage, principal = "owner") =>
    reverse.dispatch(socket, delivery, request, principal, () => 0);
  async function request(socket: object, message: SessionInboundMessage, principal = "owner") {
    const before = sent.length;
    await delivery.request(socket, message, async () => dispatch(socket, message, principal));
    return sent.slice(before).at(-1)?.type;
  }
  const register = (socket: object, serverId: string, principal = "owner") =>
    request(
      socket,
      {
        type: "ren.reverse_host.register.request",
        serverId,
        label: serverId,
        version: null,
        requestId: serverId,
      },
      principal,
    );
  async function open(
    socket: object,
    frame = vi.fn<(data: string | Uint8Array) => void | Promise<void>>(),
  ) {
    const controller = new AbortController();
    const ended = vi.fn();
    const route = await hosts.openRoute({
      serverId: "peer",
      scopeId: "scope",
      originSessionId: "mcp",
      sourceId: "mcp",
      signal: controller.signal,
      permissions: [],
      ended,
      frame,
    });
    const message = sent.at(-1);
    if (message?.type !== "ren.reverse_host.open") throw new Error("Missing route");
    const { routeId } = message.payload;
    const receive = (data: string, binary = false) =>
      dispatch(socket, { type: "ren.reverse_host.frame.request", routeId, data, binary });
    const close = () =>
      dispatch(socket, {
        type: "ren.reverse_host.close.request",
        routeId,
        code: "permission_denied",
      });
    return { route, ended, frame, controller, receive, close };
  }
  return { hosts, reverse, delivery, register, open, request };
}

it("evicts offline peers in disconnect order and preserves live registrations under churn", async () => {
  const pick = seededPick(0x4a02);
  const { hosts, reverse, delivery, register, request } = await directory();
  const online = new Map<string, object>();
  const offline = new Set<string>();
  async function check() {
    const { hosts: rows } = await hosts.list();
    expect(rows.length).toBe(online.size + offline.size);
    expect(
      rows.every(
        ({ serverId, status }) =>
          serverId &&
          (online.has(serverId)
            ? status === "online"
            : offline.has(serverId) && status === "offline"),
      ),
    ).toBe(true);
    expect(new Set(rows.map((row) => row.serverId)).size).toBe(rows.length);
    expect(delivery.registrationCount).toBe(online.size);
  }
  const registerOk = "ren.reverse_host.register.response";
  async function add(i: number) {
    const id = `host-${i}`;
    const socket = {};
    expect(await register(socket, id)).toBe(registerOk);
    online.set(id, socket);
    if (online.size + offline.size > 128) {
      const oldest = offline.values().next().value;
      if (!oldest) throw new Error("No offline slot");
      offline.delete(oldest);
    }
    await check();
  }
  for (let i = 0; i < 128; i++) await add(i);
  expect(await register({}, "full")).toBe("rpc_error");
  for (let j = 0; j < 48; j++) {
    const [key, stale] = pick([...online]);
    reverse.disconnect(stale);
    online.delete(key);
    offline.add(key);
    await check();
  }
  for (let i = 128; i < 272; i++) {
    await add(i);
    const [serverId, current] = pick([...online]);
    expect(await register(current, "duplicate")).toBe("rpc_error");
    expect(await register({}, self.serverId)).toBe("rpc_error");
    expect(await register({}, serverId, "other")).toBe("rpc_error");
    const replacement = {};
    expect(await register(replacement, serverId)).toBe(registerOk);
    reverse.disconnect(current);
    await check();
    reverse.disconnect(replacement);
    online.delete(serverId);
    offline.add(serverId);
    expect(await register({}, serverId, "other")).toBe("rpc_error");
    await check();
  }
  for (const [requestId, socket] of online) {
    expect(await request(socket, { type: "ren.reverse_host.unregister.request", requestId })).toBe(
      "ren.reverse_host.unregister.response",
    );
    online.delete(requestId);
    await check();
  }
});

it.each([0x4a03, 0x4a04, 0x4a05])(
  "keeps each reverse route isolated through handshake and teardown, seed %i",
  async (seed) => {
    vi.useFakeTimers();
    const pick = seededPick(seed);
    const { reverse, register, open, delivery, request } = await directory();
    const socket = {};
    await register(socket, "peer");
    const routes: Awaited<ReturnType<typeof open>>[] = [];
    for (let i = 0; i < MAX_ROUTES; i++) {
      routes.push(await open(socket));
      expect(vi.getTimerCount()).toBe(i + 1);
    }
    await expect(open(socket)).rejects.toMatchObject({ code: "resource_limit" });
    const waiting = new Set(routes);
    const live = new Set(routes);
    function check() {
      expect(vi.getTimerCount()).toBe(waiting.size);
      for (const entry of routes) {
        expect(entry.ended.mock.calls.length).toBe(live.has(entry) ? 0 : 1);
      }
    }

    const negotiating = new Map(routes.map((entry) => [entry, "hello"]));
    while (negotiating.size) {
      const [entry, phase] = pick([...negotiating]);
      const { route, receive, controller, close } = entry;
      const first = phase === "hello";
      const invalid = first ? pick(["{}", "bad", new Uint8Array(1)]) : "before verification";
      expect(() => route.send(invalid)).toThrow(first ? /hello/ : /verified/);
      const action = first
        ? pick(["hello", "hello", "hello", "early"])
        : pick(["bad", "abort", "close", "stall", "verify", "verify"]);
      if (action !== "hello") negotiating.delete(entry);
      if (action !== "hello" && action !== "stall") waiting.delete(entry);
      if (action === "hello") {
        route.send(hello);
        negotiating.set(entry, "server_info");
      } else if (action === "verify") {
        receive(info);
        await Promise.resolve();
        route.send(pick(["verified", new Uint8Array(1)]));
      } else if (action !== "stall") {
        live.delete(entry);
        if (action === "early") receive(info);
        if (action === "bad") receive("bad", pick([true, false]));
        if (action === "abort") controller.abort();
        if (action === "close") close();
      }
      check();
    }
    for (const { route } of routes.filter((entry) => !live.has(entry))) {
      expect(() => route.send("late")).toThrow(/offline/);
    }
    for (const entry of routes) {
      expect(entry.frame.mock.calls).toEqual(
        live.has(entry) && !waiting.has(entry) ? [[info]] : [],
      );
    }
    expect(waiting.size).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(14999);
    check();
    await vi.advanceTimersByTimeAsync(1);
    for (const entry of waiting) live.delete(entry);
    waiting.clear();
    check();
    for (const entry of live) {
      if (pick([true, false])) continue;
      pick([entry.close, entry.route.close, () => entry.controller.abort()])();
      live.delete(entry);
      entry.route.close();
      check();
    }
    while (live.size < MAX_ROUTES) {
      const entry = await open(socket);
      routes.push(entry);
      waiting.add(entry);
      live.add(entry);
      check();
    }
    if (pick([true, false]))
      await request(socket, { type: "ren.reverse_host.unregister.request", requestId: "done" });
    reverse.disconnect(socket);
    live.clear();
    waiting.clear();
    check();
    await Promise.resolve();
    expect(delivery.registrationCount).toBe(0);
  },
);

it.each([
  { size: 1024 * 1024, count: 31 },
  { size: 1, count: 4094 },
])(
  "shares the pending budget for $size-byte frames and recovers after draining",
  async ({ size, count }) => {
    vi.useFakeTimers();
    const pick = seededPick(0x4a06);
    const { register, open, reverse } = await directory();
    const socket = {};
    await register(socket, "peer");
    const drain = Promise.withResolvers<void>();
    const blocked = vi.fn<(data: string | Uint8Array) => void | Promise<void>>(() => drain.promise);
    const routes = [await open(socket, blocked), await open(socket, blocked)];
    for (const entry of routes) {
      entry.route.send(hello);
      entry.receive(info);
    }
    await Promise.resolve();
    const chunk = "x".repeat(size);
    for (let i = 0; i < count; i++) pick(routes).receive(chunk);
    const full = pick(routes);
    expect(full.ended).not.toHaveBeenCalled();
    full.receive(chunk);
    expect(full.ended).toHaveBeenCalledWith("resource_limit", expect.any(String));
    drain.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const remaining = routes.find((entry) => entry !== full);
    if (!remaining) throw new Error("Missing survivor");
    remaining.receive(chunk);
    await vi.advanceTimersByTimeAsync(0);
    expect(remaining.ended).not.toHaveBeenCalled();
    expect(blocked).toHaveBeenLastCalledWith(chunk);
    reverse.disconnect(socket);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.each(["timeout", "disconnect", "unregister"] as const)(
  "reclaims caller sockets across %s",
  async (reason) => {
    vi.useFakeTimers();
    const pick = seededPick(reason === "disconnect" ? 0x4a07 : 0x4a08);
    const client = createHostClient("127.0.0.1:1234", { clientId: "caller" });
    onTestFinished(() => client.close());
    const unsubscribe = vi.fn();
    const subscribe = vi.spyOn(client, "subscribeRawMessages").mockReturnValue(unsubscribe);
    vi.spyOn(client, "isConnected", "get").mockReturnValue(true);
    const send = vi.spyOn(client, "sendReverseHostMessage").mockResolvedValue();
    const admit = vi.fn<Parameters<typeof registerReverseHost>[3]>().mockResolvedValue();
    const release = registerReverseHost(self, "peer", client, admit, ["daemon.read"]);
    const registration = send.mock.calls[0]?.[0];
    const receive = subscribe.mock.calls[0]?.[0];
    if (!receive || registration?.type !== "ren.reverse_host.register.request")
      throw new Error("Missing registration");
    const open = (routeId: string) =>
      receive({
        type: "ren.reverse_host.open",
        payload: { routeId, permissions: ["daemon.read"] },
      });
    const ids = Array.from(
      { length: MAX_ROUTES },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    );
    const overflow = "00000000-0000-4000-8000-000000000000";
    receive({ type: "ren.reverse_host.register.response", payload: { requestId: "unrelated" } });
    open(overflow);
    expect(admit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(14999);
    expect(unsubscribe).not.toHaveBeenCalled();
    if (reason === "timeout") await vi.advanceTimersByTimeAsync(1);
    expect(unsubscribe).toHaveBeenCalledTimes(reason === "timeout" ? 1 : 0);
    const exerciseRoutes = () => {
      receive({
        type: "ren.reverse_host.register.response",
        payload: { requestId: registration.requestId },
      });
      expect(vi.getTimerCount()).toBe(0);
      for (const id of ids) {
        open(id);
        open(id);
      }
      expect(admit).toHaveBeenCalledTimes(MAX_ROUTES);
      open(overflow);
      expect(send).toHaveBeenLastCalledWith({
        type: "ren.reverse_host.close.request",
        routeId: overflow,
        code: "resource_limit",
      });
      for (const [type, fields, code] of [
        ["frame", { binary: true, data: "AA=" }, "resource_limit"],
        [
          "frame",
          { binary: false, data: "x".repeat(MAX_HOST_CHANNEL_FRAME_BYTES + 1) },
          "resource_limit",
        ],
        ["frame", { binary: false, data: null }, "host_offline"],
        ["open", {}, "host_offline"],
        ["unknown", {}, "host_offline"],
      ] as const) {
        const routeId = pick(ids);
        receive({
          type: `ren.reverse_host.${type}`,
          payload: { routeId, ...fields },
        } as SessionOutboundMessage);
        expect(send).toHaveBeenLastCalledWith({
          type: "ren.reverse_host.close.request",
          routeId,
          code,
        });
        open(routeId);
        expect(admit.mock.calls.filter(([socket]) => socket.readyState === 1)).toHaveLength(
          MAX_ROUTES,
        );
      }
      for (const routeId of ids) {
        if (pick([true, false]))
          receive({ type: "ren.reverse_host.close", payload: { routeId, code: "host_offline" } });
      }
    };
    if (reason !== "timeout") exerciseRoutes();
    const stop = () => release(reason === "disconnect" ? "disconnect" : "unregister");
    const drop = () => release("disconnect");
    await Promise.all(
      pick([
        [stop, drop],
        [drop, stop],
      ]).map((run) => run()),
    );
    expect(unsubscribe).toHaveBeenCalled();
    expect(admit.mock.calls.every(([socket]) => socket.readyState === 3)).toBe(true);
    expect(
      send.mock.calls.filter(([msg]) => msg.type === "ren.reverse_host.unregister.request"),
    ).toHaveLength(reason === "unregister" ? 1 : 0);
    expect(vi.getTimerCount()).toBe(0);
  },
);
