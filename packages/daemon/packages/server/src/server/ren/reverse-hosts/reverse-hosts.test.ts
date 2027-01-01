import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { SessionOutboundMessage } from "@ren/protocol/messages";
import { DaemonClient } from "@ren/client/internal/daemon-client";
import { createHostChannelTransport, createHostClient } from "@ren/client/node";
import { HostDirectorySchema } from "@ren/protocol/hosts";
import { MAX_HOST_CHANNEL_FRAME_BYTES } from "@ren/protocol/binary-frames/index";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { createPluginDaemonTransportFactory } from "../../plugins/daemon-transport.js";
import type { PluginProcessRequest } from "../../plugins/plugin-process-protocol.js";
import { PluginSessionSocket } from "../../plugins/session-socket.js";
import { Session } from "../../session.js";
import { ConnectedHosts } from "../../connected-hosts/index.js";
import { ReverseHosts } from "./index.js";
import type { OwnedSubscription } from "../../session/owned-subscriptions/index.js";
import { OWNER_PERMISSIONS } from "../../authorization/index.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createTestRenDaemon } from "../../test-utils/ren-daemon.js";
import { VoiceAssistantWebSocketServer } from "../../websocket-server.js";
import { decodeFrame, encodeFrame } from "./frames.js";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

async function start(agentClients = createTestAgentClients()) {
  const accepting = vi.spyOn(VoiceAssistantWebSocketServer.prototype, "beginAcceptingConnections");
  const host = await createTestRenDaemon({ agentClients, mcpEnabled: true });
  cleanup.push(host.close);
  const server = accepting.mock.contexts[0] as VoiceAssistantWebSocketServer;
  accepting.mockRestore();
  const address = `127.0.0.1:${host.port}`;
  const client = createHostClient(address, { clientId: crypto.randomUUID() });
  cleanup.push(() => client.close());
  await client.connect();
  const id = host.daemon.getServerId();
  const tools = server.toolHosts(OWNER_PERMISSIONS);
  const hosts = async () => (await tools.directory()).hosts;
  return { ...host, server, address, id, client, tools, hosts };
}

async function interruptible(port: number) {
  let current: Socket | undefined;
  let offline = false;
  const proxy = createServer((socket) => {
    if (offline) {
      socket.destroy();
      return;
    }
    current = socket;
    const upstream = createConnection(port, "127.0.0.1");
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  cleanup.push(async () => {
    current?.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Missing TCP listener");
  return {
    connection: `127.0.0.1:${address.port}`,
    drop() {
      offline = true;
      current?.destroy();
    },
    resume() {
      offline = false;
    },
  };
}

it(
  "agent MCP uploads files and recovers a subscribed child across a reverse link outage",
  { timeout: 30000 },
  async () => {
    const notifications: string[] = [];
    const b = await start(
      createTestAgentClients({
        onStartTurn(prompt) {
          if (typeof prompt === "string" && prompt.includes('kind="agent-notification"'))
            notifications.push(prompt);
        },
      }),
    );
    const proxy = await interruptible(b.port);
    const finish = Promise.withResolvers<void>();
    let upload = "";
    const a = await start(
      createTestAgentClients({
        onStartTurn(prompt) {
          if (typeof prompt !== "string")
            upload = prompt.find((part) => part.type === "uploaded_file")?.path ?? "";
        },
        beforeTurnComplete: () => finish.promise,
      }),
    );
    cleanup.push(async () => finish.resolve());
    const parent = await b.client.createAgent({ provider: "claude", cwd: b.workDir });
    const mcp = new Client({ name: "reverse", version: "1" });
    cleanup.push(() => mcp.close());
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(`http://${b.address}/_internal/mcp/agents`), {
        requestInit: {
          headers: { Authorization: `Bearer ${b.daemon.agentManager.getAgentMcpToken(parent.id)}` },
        },
      }),
    );
    async function call(name: string, args = {}) {
      const response = await mcp.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
      return z.record(z.string(), z.unknown()).parse(response.structuredContent);
    }
    const hosts = async () => HostDirectorySchema.parse(await call("list_hosts")).hosts;
    const { registrationId } = await a.client.addHost({ connection: proxy.connection });
    const serverId = a.id;
    await expect
      .poll(hosts, { timeout: 10000 })
      .toMatchObject([{ serverId, status: "online", enabled: true }]);
    expect((await b.client.listHosts()).hosts).toEqual([]);
    const { workspaceId } = await call("create_workspace", {
      serverId,
      isolation: "local",
      path: a.workDir,
    });
    const file = join(b.workDir, "attachment.txt");
    const contents = Buffer.from([0, 255, 128, 48, 13, 10]);
    await writeFile(file, contents);
    const { agentId } = await call("create_agent", {
      serverId,
      workspaceId,
      provider: "claude/claude-test",
      title: "Reverse child",
      initialPrompt: "Respond with exactly: FIRST_TURN",
      subscribe: true,
      files: [file],
    });
    const target = { serverId, agentId };
    expect(await call("get_agent_status", target)).toMatchObject({
      serverId,
      snapshot: { id: agentId },
    });
    await expect.poll(() => upload).toContain(join(a.renHome, "uploads"));
    expect(await readFile(upload)).toEqual(contents);
    proxy.drop();
    await expect.poll(hosts, { timeout: 5000 }).toMatchObject([{ serverId, status: "offline" }]);
    finish.resolve();
    await a.client.waitForFinish(String(agentId), 5000);
    expect(notifications).toEqual([]);
    proxy.resume();
    await expect.poll(hosts, { timeout: 10000 }).toMatchObject([{ serverId, status: "online" }]);
    await expect.poll(() => notifications[0], { timeout: 10000 }).toContain('event="finished"');
    expect(notifications[0]).toContain(String(agentId));
    expect(
      await call("send_agent_prompt", { ...target, prompt: "Respond with exactly: SECOND_TURN" }),
    ).toMatchObject({ success: true });
    await expect.poll(() => notifications[1], { timeout: 10000 }).toContain("SECOND_TURN");
    expect(await call("get_agent_activity", target)).toMatchObject({
      ...target,
      content: expect.stringContaining("SECOND_TURN"),
    });
    await a.client.removeHost(registrationId);
    await expect.poll(hosts).toEqual([]);
    await expect
      .poll(() => notifications.at(-1), { timeout: 10000 })
      .toContain(`Host ${serverId} was removed`);
  },
);

async function registration(client: ReturnType<typeof createHostClient>, serverId: string) {
  const requestId = crypto.randomUUID();
  const result = Promise.withResolvers<string>();
  const stop = client.subscribeRawMessages((message) => {
    if (message.type === "rpc_error" && message.payload.requestId === requestId)
      result.resolve(message.payload.error);
    if (
      message.type === "ren.reverse_host.register.response" &&
      message.payload.requestId === requestId
    )
      result.resolve("accepted");
  });
  await client.sendReverseHostMessage({
    type: "ren.reverse_host.register.request",
    serverId,
    label: "Test",
    version: null,
    requestId,
  });
  return result.promise.finally(stop);
}

async function updatePeer(primary: Awaited<ReturnType<typeof start>>) {
  vi.stubEnv("REN_STATE_DIR", primary.workDir);
  cleanup.push(async () => vi.unstubAllEnvs());
  const peer = await createTestRenDaemon({ renFeatures: true });
  cleanup.push(peer.close);
  const address = `127.0.0.1:${peer.port}`;
  await primary.client.addHost({ connection: address });
  await expect.poll(primary.hosts, { timeout: 10000 }).toMatchObject([{ status: "online" }]);
  return { address, id: peer.daemon.getServerId() };
}

async function forwardRoute(origin: DaemonClient, peer: Awaited<ReturnType<typeof updatePeer>>) {
  const nested = createHostClient(peer.address, {
    clientId: "nested",
    reconnect: { enabled: false },
    transportFactory: createHostChannelTransport(origin, peer.id, "nested", null),
  });
  cleanup.push(() => nested.close());
  await nested.connect();
  expect(nested.getLastServerInfoMessage()?.permissions).toContain("daemon.manage");
  return nested;
}

async function expectUpdatesDenied(client: DaemonClient) {
  for (const method of ["status", "apply-now", "when-idle", "cancel"]) {
    const input = method === "status" || method === "cancel" ? {} : { targetVersion: "latest" };
    await expect(client.invokePluginRpc("ren-host-update", method, input)).rejects.toMatchObject({
      code: "access_denied",
    });
  }
}

it("keeps MCP and caller-scoped plugin authority on forward routes through nested CLI clients", async () => {
  const a = await start();
  const b = await updatePeer(a);
  const mcp = createHostClient(a.address, { clientId: "tools", clientType: "mcp" });
  cleanup.push(() => mcp.close());
  await mcp.connect();
  await expectUpdatesDenied(await forwardRoute(mcp, b));

  let receive: ((message: PluginProcessRequest) => void) | undefined;
  const socket = new PluginSessionSocket(
    {
      send(message, done) {
        receive?.(message);
        done?.(null);
        return true;
      },
    },
    "call",
  );
  await a.server.attachPluginScopedSocket(
    "probe",
    {
      principalId: "owner",
      authMethod: "unprotected",
      permissions: OWNER_PERMISSIONS,
    },
    socket,
  );
  const plugin = createHostClient(a.address, {
    clientId: "plugin:probe:scope:call",
    transportFactory: createPluginDaemonTransportFactory(
      {
        onMessage(handler) {
          receive = handler;
          return () => {
            receive = undefined;
          };
        },
        send(message) {
          if (message.type === "ren_frame") socket.receive(message.data, message.isBinary);
          else if (message.type === "ren_close") socket.peerClosed();
        },
      },
      "call",
    ),
  });
  cleanup.push(() => plugin.close());
  await plugin.connect();
  expect(plugin.getLastServerInfoMessage()?.sourceId).toBe("owner");
  await expectUpdatesDenied(await forwardRoute(plugin, b));
});

it("scoping an admin revokes existing routes and prevents updates on new forward routes", async () => {
  const a = await start();
  const b = await updatePeer(a);
  const admin = createHostClient(a.address, { clientId: "settings" });
  cleanup.push(() => admin.close());
  await admin.connect();
  const sessions = await admin.listConnectedClients({ includeInternal: true });
  const id = sessions.sessions.find((item) => item.isCurrentSession)!.sessionId;
  const before = await forwardRoute(admin, b);
  await expect(before.invokePluginRpc("ren-host-update", "status", {})).resolves.toMatchObject({
    canSelfUpdate: false,
  });
  await a.client.setAccessSessionScope(id, { workspaceIds: [] });
  await expect.poll(() => before.isConnected).toBe(false);
  const scoped = await forwardRoute(admin, b);
  await expectUpdatesDenied(scoped);
  await a.client.setAccessSessionScope(id, null);
  await expect.poll(() => scoped.isConnected).toBe(false);
  const restored = await forwardRoute(admin, b);
  await expect(restored.invokePluginRpc("ren-host-update", "status", {})).resolves.toMatchObject({
    canSelfUpdate: false,
  });
});

it("only direct daemon links register and reverse clients cannot open another hop", async () => {
  const a = await start();
  const b = await start();
  const c = await start();
  expect(await registration(b.client, a.id)).toContain("direct daemon link");
  const link = createHostClient(b.address, {
    clientId: "host-link-test",
    hostLink: true,
    clientInfo: { appKind: "daemon", platform: "linux", name: "Test" },
  });
  cleanup.push(() => link.close());
  await link.connect();
  expect(await registration(link, b.id)).toContain("Cannot register this daemon");
  expect(await registration(link, "test-caller")).toBe("accepted");
  const requestId = crypto.randomUUID();
  const acknowledged = vi.fn();
  link.on("ren.reverse_host.unregister.response", acknowledged);
  await link.sendReverseHostMessage({ type: "ren.reverse_host.unregister.request", requestId });
  expect(acknowledged).toHaveBeenCalledWith(expect.objectContaining({ payload: { requestId } }));
  expect(await b.hosts()).toEqual([]);
  await a.client.addHost({ connection: c.address });
  await a.client.addHost({ connection: b.address });
  await expect
    .poll(b.hosts, { timeout: 10000 })
    .toMatchObject([{ serverId: a.id, status: "online" }]);
  await expect
    .poll(c.hosts, { timeout: 10000 })
    .toMatchObject([{ serverId: a.id, status: "online" }]);
  for (const [origin, destination] of [
    [a, b],
    [b, a],
  ] as const) {
    await origin.tools.use(destination.id, expectUpdatesDenied);
  }
  await b.tools.use(a.id, async (routed) => {
    expect(routed.getLastServerInfoMessage()?.serverId).toBe(a.id);
    expect(routed.getLastServerInfoMessage()?.permissions).toEqual(OWNER_PERMISSIONS);
    await expect(routed.openHostRoute(c.id, "another")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    await expect(routed.openHostLink("another")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    expect(await registration(routed, c.id)).toContain("direct daemon link");
  });
  b.server.updatePrincipalPermissions("owner", ["daemon.read", "tunnel.manage"]);
  expect(await b.hosts()).toMatchObject([{ serverId: a.id, status: "online" }]);
  await b.server.toolHosts(["daemon.read"]).use(a.id, async (routed) => {
    expect(routed.getLastServerInfoMessage()?.permissions).toEqual(["daemon.read"]);
  });
  b.server.updatePrincipalPermissions("owner", ["daemon.read"]);
  expect(await b.hosts()).toEqual([]);
});

it(
  "explicit hosts win, even while disabled, and disabling the caller closes all 32 routes",
  { timeout: 30000 },
  async () => {
    const a = await start();
    const b = await start();
    const saved = await a.client.addHost({ connection: b.address });
    await expect.poll(b.hosts, { timeout: 10000 }).toMatchObject([{ serverId: a.id }]);
    const explicit = await b.client.addHost({ connection: a.address, label: "Explicit" });
    await expect
      .poll(b.hosts, { timeout: 10000 })
      .toMatchObject([{ serverId: a.id, label: "Explicit", status: "online" }]);
    await b.client.updateHost(explicit.registrationId, { enabled: false });
    await expect(b.tools.use(a.id, (client) => client.listHosts())).rejects.toMatchObject({
      code: "host_disabled",
    });
    await b.client.removeHost(explicit.registrationId);
    const release = Promise.withResolvers<void>();
    const clients = new Set<ReturnType<typeof createHostClient>>();
    const routes = Array.from({ length: 32 }, () =>
      b.tools.use(a.id, async (client) => {
        clients.add(client);
        await release.promise;
      }),
    );
    try {
      await expect.poll(() => clients.size, { timeout: 10000 }).toBe(32);
      await expect(b.tools.use(a.id, (client) => client.listHosts())).rejects.toMatchObject({
        code: "resource_limit",
      });
      await a.client.updateHost(saved.registrationId, { enabled: false });
      await expect.poll(b.hosts).toEqual([]);
      await expect.poll(() => [...clients].some((client) => client.isConnected)).toBe(false);
    } finally {
      release.resolve();
      await Promise.all(routes);
    }
  },
);

it("keeps an enabled registration offline across a caller daemon restart", async () => {
  const b = await start();
  const a = await createTestRenDaemon({ cleanup: false });
  const serverId = a.daemon.getServerId();
  const client = createHostClient(`127.0.0.1:${a.port}`, { clientId: crypto.randomUUID() });
  try {
    await client.connect();
    await client.addHost({ connection: b.address });
    await expect.poll(b.hosts, { timeout: 10000 }).toMatchObject([{ serverId, status: "online" }]);
  } finally {
    await client.close();
    await a.close();
  }
  await expect.poll(b.hosts).toMatchObject([{ serverId, status: "offline" }]);
  const restarted = await createTestRenDaemon({
    renHomeRoot: dirname(a.renHome),
    workDir: a.workDir,
  });
  cleanup.push(restarted.close);
  await expect.poll(b.hosts, { timeout: 10000 }).toMatchObject([{ serverId, status: "online" }]);
  expect(await b.tools.use(serverId, (routed) => routed.listHosts())).toMatchObject({
    self: { serverId },
  });
});

it("preserves the same reverse entry when changing a pinned address", async () => {
  const b = await start();
  const a = await start();
  const { registrationId } = await a.client.addHost({ connection: b.address });
  await expect
    .poll(b.hosts, { timeout: 10000 })
    .toMatchObject([{ serverId: a.id, status: "online" }]);
  const [before] = await b.hosts();
  if (!before) throw new Error("Missing reverse entry");
  const proxy = await interruptible(b.port);
  proxy.drop();
  await a.client.updateHost(registrationId, { connection: proxy.connection });
  await expect
    .poll(b.hosts)
    .toMatchObject([{ registrationId: before.registrationId, status: "offline" }]);
  proxy.resume();
  await expect
    .poll(b.hosts, { timeout: 10000 })
    .toMatchObject([{ registrationId: before.registrationId, status: "online" }]);
});

it("rejects malformed opens and frames without losing capacity", async () => {
  const a = await start();
  const b = await start();
  const dispatch = ReverseHosts.prototype.dispatch;
  const ready = Promise.withResolvers<OwnedSubscription>();
  const closed = new Set<string>();
  vi.spyOn(ReverseHosts.prototype, "dispatch").mockImplementation(function (
    this: ReverseHosts,
    ...args
  ) {
    const [, delivery, message] = args;
    dispatch.apply(this, args);
    if (message.type === "ren.reverse_host.register.request")
      ready.resolve(delivery.begin("test", undefined, () => {}));
    if (message.type === "ren.reverse_host.close.request") closed.add(message.routeId);
  });
  await a.client.addHost({ connection: b.address });
  const wire: OwnedSubscription = await ready.promise;
  const malformed = (message: unknown) => wire.emit(message as SessionOutboundMessage);
  for (let i = 0; i < 32; i++) {
    malformed({ type: "ren.reverse_host.open", payload: { routeId: crypto.randomUUID() } });
  }
  const routeId = crypto.randomUUID();
  wire.emit({ type: "ren.reverse_host.open", payload: { routeId, permissions: [] } });
  malformed({ type: "ren.reverse_host.frame", payload: { routeId, data: null, binary: false } });
  await expect.poll(() => closed.size).toBe(33);
  expect(await b.tools.use(a.id, (client) => client.listHosts())).toMatchObject({
    self: { serverId: a.id },
  });
});

it("an unknown registration RPC leaves the forward link usable", async () => {
  const a = await start();
  const b = await start();
  const legacy = vi
    .spyOn(ReverseHosts.prototype, "dispatch")
    .mockImplementation((socket, delivery, message) => {
      if (message.type !== "ren.reverse_host.register.request") return;
      delivery.protocolFailure(socket, {
        requestId: message.requestId,
        requestType: message.type,
        code: "unknown_schema",
        error: "Unknown request",
      });
    });
  await a.client.addHost({ connection: b.address });
  await expect.poll(() => legacy.mock.calls.length, { timeout: 10000 }).toBe(1);
  expect(await b.hosts()).toEqual([]);
  expect(await a.tools.use(b.id, (client) => client.listHosts())).toMatchObject({
    self: { serverId: b.id },
  });
});

it("frame limits apply to decoded bytes and escaped output across routes", () => {
  const bytes = Buffer.from([0, 128, 255]);
  expect(decodeFrame(encodeFrame("route", bytes, 0)!.payload)).toEqual(bytes);
  const oversized = "é".repeat(Math.floor(MAX_HOST_CHANNEL_FRAME_BYTES / 2) + 1);
  expect(decodeFrame({ data: oversized, binary: false })).toBeNull();
  expect(encodeFrame("route", oversized, 0)).toBeNull();
  expect(encodeFrame("route", "\0".repeat(1024 * 1024), 60 * 1024 * 1024)).toBeNull();
});

it("requires tunnel management to register and caps reverse admission at the outbound grant", async () => {
  const a = await start();
  const b = await start();
  const sends = vi.spyOn(DaemonClient.prototype, "sendReverseHostMessage");
  const grants = vi.spyOn(Session.prototype, "getPermissions").mockReturnValue(["daemon.read"]);
  const { registrationId } = await a.client.addHost({ connection: b.address });
  await expect
    .poll(a.hosts, { timeout: 10000 })
    .toMatchObject([{ status: "online", permissions: ["daemon.read"] }]);
  expect(sends).not.toHaveBeenCalled();
  grants.mockReturnValue(["daemon.read", "tunnel.manage"]);
  await a.client.updateHost(registrationId, { enabled: true });
  await expect
    .poll(b.hosts, { timeout: 10000 })
    .toMatchObject([{ serverId: a.id, status: "online" }]);
  grants.mockRestore();
  await b.tools.use(a.id, async (client) => {
    expect(client.getLastServerInfoMessage()?.permissions).toEqual([
      "daemon.read",
      "tunnel.manage",
    ]);
    await expect(client.fetchWorkspaces()).rejects.toMatchObject({ code: "access_denied" });
  });
});

it("finishes unregister and client close before replacement and awaits shutdown", async () => {
  const peer = await start();
  const clients: DaemonClient[] = [];
  const hosts = new ConnectedHosts({
    home: peer.workDir,
    self: { serverId: "caller", label: "Test" },
    admitReverse: async () => {},
    sidebar: {
      connect: (_self, _peer, client) => {
        clients.push(client);
        return () => {};
      },
    },
  });
  cleanup.push(() => hosts.close());
  const actor = { sourceId: "owner", manageSources: true };
  const connection = peer.address;
  const { registrationId } = await hosts.add({ connection }, actor);
  await expect.poll(peer.hosts, { timeout: 10000 }).toMatchObject([{ serverId: "caller" }]);
  const first = clients.at(0)!;
  const unregister = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const send = first.sendReverseHostMessage.bind(first);
  const release = vi.spyOn(first, "sendReverseHostMessage").mockImplementation(async (message) => {
    await unregister.promise;
    await send(message);
  });
  const close = first.close.bind(first);
  const finish = vi.spyOn(first, "close").mockImplementation(async () => {
    await closing.promise;
    await close();
  });
  const connect = vi.spyOn(DaemonClient.prototype, "connect");
  const updated = vi.fn();
  const replacement = hosts
    .update(registrationId, { connection, replaceIdentity: true }, actor)
    .then(updated);
  try {
    await expect.poll(() => release.mock.calls.length).toBe(1);
    expect(finish).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    unregister.resolve();
    await expect.poll(() => finish.mock.calls.length).toBe(1);
    expect(connect).not.toHaveBeenCalled();
    expect(updated).not.toHaveBeenCalled();
  } finally {
    unregister.resolve();
    closing.resolve();
    await replacement;
  }
  await expect.poll(() => clients.length, { timeout: 10000 }).toBe(2);
  const second = clients.at(1)!;
  const shutdown = Promise.withResolvers<void>();
  const stop = second.close.bind(second);
  const stopped = vi.spyOn(second, "close").mockImplementation(async () => {
    await shutdown.promise;
    await stop();
  });
  const done = vi.fn();
  const closed = hosts.close().then(done);
  try {
    await expect.poll(() => stopped.mock.calls.length).toBe(1);
    expect(done).not.toHaveBeenCalled();
  } finally {
    shutdown.resolve();
    await closed;
  }
});
