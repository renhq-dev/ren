import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRenApi } from "@ren/client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
import { SidebarRequestSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { SIDEBAR_PLUGIN_ID, type SidebarState } from "@ren/protocol/ren/sidebar";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import * as workspaceLinks from "../../workspace-parent-links.js";
import { createTestRenDaemon } from "../../test-utils/ren-daemon.js";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  const errors: unknown[] = [];
  for (const close of cleanup.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      errors.push(error);
    }
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (errors.length) throw new AggregateError(errors, "Failed to close test hosts");
});

async function start(renFeatures = true, previousDir?: string) {
  const dir = previousDir ?? (await mkdtemp(join(tmpdir(), "ren-sidebar-link-")));
  if (!previousDir) cleanup.push(() => rm(dir, { recursive: true, force: true }));
  vi.stubEnv("REN_STATE_DIR", dir);
  const instance = await createTestRenDaemon({
    renFeatures,
    pluginsEnabled: false,
    renHomeRoot: dir,
    workDir: dir,
    cleanup: false,
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= instance.close());
  cleanup.push(close);
  const address = `127.0.0.1:${instance.port}`;
  const client = new DaemonClient({ url: `ws://${address}/ws`, reconnect: { enabled: false } });
  cleanup.push(() => client.close());
  await client.connect();
  const api = createRenApi(client);
  cleanup.push(() => api.dispose());
  const delegation = () => client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "get-delegation-status", {});
  const setControl = (peerId: string, enabled: boolean) =>
    client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "set-peer-control", { peerId, enabled });
  return {
    dir,
    close,
    instance,
    client,
    api,
    address,
    id: instance.daemon.getServerId(),
    delegation,
    setControl,
  };
}

type Host = Awaited<ReturnType<typeof start>>;

async function agentTools(peer: Host, agentId: string) {
  const manager = peer.instance.daemon.agentManager;
  const mcp = new Client({ name: "sidebar", version: "1" });
  cleanup.push(() => mcp.close());
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`http://${peer.address}/_internal/mcp/agents`), {
      requestInit: { headers: { Authorization: `Bearer ${manager.getAgentMcpToken(agentId)}` } },
    }),
  );
  async function call(name: string, args = {}, error = false) {
    const response = await mcp.callTool({ name, arguments: args });
    expect(Boolean(response.isError), JSON.stringify(response.content)).toBe(error);
    return response.structuredContent ?? response.content;
  }
  return call;
}

it("detaches a foreign child without looking up its parent's ID on this daemon", async () => {
  const host = await start();
  const { agentManager, agentStorage } = host.instance.daemon;
  const config = { provider: "claude", cwd: host.instance.workDir } as const;
  const local = await agentManager.createAgent(config, undefined, {
    workspaceId: "local",
    labels: { [PARENT_AGENT_ID_LABEL]: "ancestor", [PARENT_SERVER_ID_LABEL]: "foreign" },
  });
  await agentManager.closeAgent(local.id);
  const lookup = vi.spyOn(agentStorage, "get");
  const liveLookup = vi.spyOn(agentManager, "getAgent");
  const clear = vi.spyOn(workspaceLinks, "clearWorkspaceParentLinks");
  for (const { serverId, stored, parentWorkspaceId } of [
    { serverId: "foreign", stored: false, parentWorkspaceId: null },
    { serverId: " foreign ", stored: true, parentWorkspaceId: null },
    { serverId: host.id, stored: false, parentWorkspaceId: "local" },
    { serverId: undefined, stored: false, parentWorkspaceId: "local" },
  ]) {
    const child = await agentManager.createAgent(config, undefined, {
      workspaceId: "child",
      labels: {
        [PARENT_AGENT_ID_LABEL]: local.id,
        ...(serverId && { [PARENT_SERVER_ID_LABEL]: serverId }),
        role: "reviewer",
      },
    });
    if (stored) await agentManager.closeAgent(child.id);
    lookup.mockClear();
    liveLookup.mockClear();
    await host.client.detachAgent(child.id);
    expect(lookup.mock.calls.some(([id]) => id === local.id)).toBe(parentWorkspaceId !== null);
    expect(liveLookup.mock.calls.some(([id]) => id === local.id)).toBe(parentWorkspaceId !== null);
    expect(lookup).not.toHaveBeenCalledWith("ancestor");
    expect(liveLookup).not.toHaveBeenCalledWith("ancestor");
    expect(clear).toHaveBeenLastCalledWith(expect.anything(), {
      workspaceId: "child",
      agentId: child.id,
      parentWorkspaceId,
    });
    expect((await agentStorage.get(child.id))?.labels).toEqual({ role: "reviewer" });
  }
});

it("routes a peer agent's sidebar tools over a one-way link and keeps only detach available offline", async () => {
  const peer = await start();
  const primary = await start();
  const local = join(peer.dir, "sidebar.json");
  const events: SidebarState[] = [];
  const sub = primary.client.observePluginRpc(SIDEBAR_PLUGIN_ID, "state", {});
  sub.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (message.type === "plugin.rpc.event") events.push(message.payload.event as SidebarState);
    },
  });
  await sub.ready;
  const unauthorized = peer.client.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", {
    controllerId: "browser",
  });
  await expect(unauthorized.ready).rejects.toThrow(/direct daemon link/);
  const parent = await peer.client.createAgent({ provider: "claude", cwd: peer.instance.workDir });
  const child = await peer.client.createAgent({
    provider: "claude",
    cwd: peer.instance.workDir,
    labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
  });
  const manager = peer.instance.daemon.agentManager;
  const call = await agentTools(peer, parent.id);
  await call("organize_thread", { pinned: true });
  const before = await readFile(local, "utf8");
  const overnightChild = await peer.client.createAgent({
    provider: "claude",
    cwd: peer.instance.workDir,
    labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
  });
  const host = await primary.api.hosts.add({ connection: peer.address });
  await expect
    .poll(peer.delegation, { timeout: 10000 })
    .toMatchObject({ inboundControllerId: primary.id, inboundConnected: true });
  expect((await peer.api.hosts.list()).hosts).toEqual([]);
  const created = await call("manage_folder", { action: "create", name: "ren" });
  expect(created).toMatchObject({ created: true });
  const id = (created as { folder: { id: string } }).folder.id;
  const scoped = `${peer.id}:${child.id}`;
  await call("organize_thread", { threadId: child.id, folder: "ren", pinned: true, unread: true });
  for (const threadId of [`${primary.id}:home`, "other:remote"]) {
    await call("organize_thread", { threadId, folder: "ren", pinned: true, unread: true });
  }
  await expect
    .poll(() => events.at(-1))
    .toMatchObject({
      agentFolders: { [scoped]: id, home: id, "other:remote": id },
      pinnedIds: [scoped, "home", "other:remote"],
    });
  expect(await call("get_sidebar")).toMatchObject({
    folders: [{ id, name: "ren" }],
    agentFolders: { [child.id]: id, [`${primary.id}:home`]: id, "other:remote": id },
    pinnedIds: [child.id, `${primary.id}:home`, "other:remote"],
    unreadIds: [child.id, `${primary.id}:home`, "other:remote"],
  });
  const beforeDetach = await call("get_sidebar");
  await call("organize_thread", { threadId: "missing", detach: true, folder: "ren" }, true);
  expect(await call("get_sidebar")).toEqual(beforeDetach);
  await call("organize_thread", { threadId: child.id, detach: true, folder: "missing" }, true);
  expect(manager.getAgent(child.id)?.labels[PARENT_AGENT_ID_LABEL]).toBe(parent.id);
  expect(
    await call("organize_thread", { threadId: child.id, detach: true, folder: "ren" }),
  ).toMatchObject({
    threadId: child.id,
    folder: { id },
    detached: true,
    pinned: false,
  });
  expect(manager.getAgent(child.id)?.labels[PARENT_AGENT_ID_LABEL]).toBeUndefined();
  expect(await call("manage_folder", { action: "rename", folder: id, name: "work" })).toMatchObject(
    { renamed: true },
  );
  expect(await call("manage_folder", { action: "delete", folder: "work" })).toMatchObject({
    removedThreads: 3,
  });
  await expect.poll(() => events.at(-1)?.folders).toEqual([]);
  const rev = events.at(-1)!.rev;
  await primary.api.hosts.update(host.registrationId, { enabled: false });
  await expect.poll(peer.delegation).toMatchObject({
    inboundControllerId: primary.id,
    inboundConnected: false,
  });
  for (const [tool, args] of [
    ["get_sidebar", {}],
    ["manage_folder", { action: "create", name: "Overnight" }],
    ["organize_thread", { pinned: true }],
    ["organize_thread", { threadId: overnightChild.id, detach: true, folder: null }],
  ] as const) {
    expect(await call(tool, args, true)).toMatchObject([
      { text: expect.stringMatching(/primary sidebar host is offline.*reconnect/i) },
    ]);
  }
  expect(manager.getAgent(overnightChild.id)?.labels[PARENT_AGENT_ID_LABEL]).toBe(parent.id);
  expect(await call("organize_thread", { threadId: overnightChild.id, detach: true })).toEqual({
    threadId: overnightChild.id,
    detached: true,
  });
  expect(manager.getAgent(overnightChild.id)?.labels[PARENT_AGENT_ID_LABEL]).toBeUndefined();
  expect(await readFile(local, "utf8")).toBe(before);
  await primary.api.hosts.update(host.registrationId, { enabled: true });
  await expect.poll(peer.delegation, { timeout: 10000 }).toMatchObject({ inboundConnected: true });
  expect(await call("get_sidebar")).toMatchObject({ rev, folders: [] });
  await sub.release();
}, 60000);

it("keeps the peer online when the delegation subscription is unavailable", async () => {
  const peer = await start(false);
  const primary = await start();
  await primary.api.hosts.add({ connection: peer.address });
  await expect
    .poll(async () => (await primary.api.hosts.list()).hosts[0]?.status, { timeout: 10000 })
    .toBe("online");
  const remote = await primary.api.hosts.client(peer.id);
  expect((await remote.workspaces.list()).entries).toEqual([]);
});

async function agent(host: Host) {
  const { id } = await host.client.createAgent({ provider: "claude", cwd: host.instance.workDir });
  return { host, id, call: await agentTools(host, id) };
}

async function daemonLink(host: Host, clientId?: string) {
  const link = new DaemonClient({
    url: `ws://${host.address}/ws`,
    ...(clientId ? { clientId } : {}),
    hostLink: true,
    clientInfo: { name: "peer", appKind: "daemon", platform: "macos" },
  });
  await link.connect();
  cleanup.push(() => link.close());
  return link;
}

it("revokes sidebar delegation when a host link is scoped and keeps it revoked on resume", async () => {
  const peer = await start();
  const clientId = "host-link-test";
  const controller = await daemonLink(peer, clientId);
  const delegate = (client: DaemonClient) =>
    client.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", { controllerId: "primary" });
  const sub = delegate(controller);
  await sub.ready;
  await expect.poll(peer.delegation).toMatchObject({ inboundConnected: true });
  const session = async () =>
    (await peer.api.access.sessions.list({ includeInternal: true })).find(
      (item) => item.servesHostLink,
    );
  const sessionId = (await session())!.sessionId;
  const closed = vi.fn();
  controller.on("hosts.route.closed", closed);
  const link = await controller.openHostLink("before-scope");
  await peer.client.setAccessSessionScope(sessionId, { workspaceIds: [] });
  await expect
    .poll(() => closed.mock.calls[0]?.[0].payload)
    .toMatchObject({
      subscriptionId: link,
      code: "permission_denied",
    });
  await expect(controller.setAccessSessionScope(sessionId, null)).rejects.toMatchObject({
    code: "access_denied",
  });
  await expect(controller.openHostLink("after-scope")).rejects.toMatchObject({
    code: "access_denied",
  });
  await expect.poll(peer.delegation).toMatchObject({ inboundConnected: false });
  await controller.close();
  const resumed = await daemonLink(peer, clientId);
  expect((await session())?.sessionId).toBe(sessionId);
  await expect(delegate(resumed).ready).rejects.toThrow(/direct daemon link/);
});

it("only accepts a reply from the socket that subscribed to delegation", async () => {
  const peer = await start();
  const { call } = await agent(peer);
  const controller = await daemonLink(peer);
  const other = await daemonLink(peer);
  const sub = controller.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", {
    controllerId: "primary",
  });
  const sent = Promise.withResolvers<string>();
  sub.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (message.type !== "plugin.rpc.event" || message.payload.event === "attached") return;
      sent.resolve(SidebarRequestSchema.parse(message.payload.event).requestId);
    },
  });
  await sub.ready;
  await expect.poll(peer.delegation).toMatchObject({ inboundConnected: true });
  const pending = call("get_sidebar");
  const requestId = await sent.promise;
  const result = { rev: 1, folders: [], agentFolders: {}, pinnedIds: [], unreadIds: [] };
  await other.invokePluginRpc(SIDEBAR_PLUGIN_ID, "reply", {
    requestId,
    result: { ...result, rev: 2 },
  });
  await controller.invokePluginRpc(SIDEBAR_PLUGIN_ID, "reply", { requestId, result });
  expect(await pending).toEqual(result);
  await sub.release();
});

it("routes both ways while only the first host controls the sidebar", async () => {
  const a = await start();
  const b = await start();
  const [primary, peer] = await Promise.all([agent(a), agent(b)]);
  const forward = await a.api.hosts.add({ connection: b.address });
  await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
  const back = await b.api.hosts.add({ connection: a.address });
  await expect.poll(async () => (await b.api.hosts.list()).hosts[0]?.status).toBe("online");
  for (const [local, remote] of [
    [primary, peer],
    [peer, primary],
  ] as const) {
    const ref = { serverId: remote.host.id, agentId: remote.id };
    expect(await local.call("get_agent_status", ref)).toMatchObject({
      serverId: remote.host.id,
      snapshot: { id: remote.id },
    });
    expect(await local.call("get_agent_activity", ref)).toMatchObject(ref);
    await local.call("organize_thread", { pinned: true });
  }
  const sidebar = JSON.parse(await readFile(join(a.dir, "sidebar.json"), "utf8"));
  expect(sidebar.pinnedIds).toEqual([primary.id, `${b.id}:${peer.id}`]);
  await expect(readFile(join(b.dir, "sidebar.json"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await b.delegation()).toEqual({
    inboundControllerId: a.id,
    inboundConnected: true,
    controlledPeers: [],
    peerPolicies: {},
  });
  await expect(b.setControl(a.id, true)).rejects.toThrow(/controller/);
  const link = await daemonLink(a);
  const reverse = link.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", {
    controllerId: b.id,
  });
  const closed = vi.fn();
  reverse.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (message.type === "plugin.rpc.closed") closed(message.payload.error);
    },
  });
  await expect.poll(() => closed.mock.calls[0]?.[0]).toMatch(/cycle/);
  await reverse.release();
  expect(await a.delegation()).toEqual({
    inboundControllerId: null,
    inboundConnected: false,
    controlledPeers: [b.id],
    peerPolicies: {},
  });
  const useLocal = () =>
    b.client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "release-controller", { controllerId: a.id });
  await expect(useLocal()).rejects.toThrow(/controller/);
  await b.setControl(a.id, false);
  await a.setControl(b.id, false);
  await expect
    .poll(b.delegation)
    .toMatchObject({ inboundConnected: false, peerPolicies: { [a.id]: false } });
  expect(await a.delegation()).toMatchObject({
    controlledPeers: [],
    peerPolicies: { [b.id]: false },
  });
  expect((await a.api.hosts.list()).hosts[0]?.status).toBe("online");
  await useLocal();
  expect(await b.delegation()).toMatchObject({
    inboundControllerId: null,
    controlledPeers: [],
    peerPolicies: { [a.id]: false },
  });
  expect(await peer.call("get_sidebar")).toMatchObject({ pinnedIds: [] });
  await a.setControl(b.id, true);
  await expect
    .poll(a.delegation)
    .toMatchObject({ controlledPeers: [b.id], peerPolicies: { [b.id]: true } });
  await peer.call("manage_folder", { action: "create", name: "Shared" });
  await peer.call("organize_thread", { folder: "Shared", unread: true });
  expect(await peer.call("get_sidebar")).toMatchObject({
    folders: [{ name: "Shared" }],
    unreadIds: [peer.id],
  });
  expect(await primary.call("get_sidebar")).toMatchObject({ unreadIds: [`${b.id}:${peer.id}`] });
  await a.api.hosts.update(forward.registrationId, { enabled: false });
  await expect.poll(b.delegation).toMatchObject({ inboundConnected: false });
  await b.api.hosts.update(back.registrationId, { enabled: false });
  await b.api.hosts.update(back.registrationId, { enabled: true });
  await expect.poll(async () => (await b.api.hosts.list()).hosts[0]?.status).toBe("online");
  expect(await b.delegation()).toMatchObject({ controlledPeers: [] });
  await a.api.hosts.update(forward.registrationId, { enabled: true });
  await expect
    .poll(b.delegation)
    .toMatchObject({ inboundControllerId: a.id, inboundConnected: true });
  await a.api.hosts.update(forward.registrationId, { enabled: false });
  await b.api.hosts.update(back.registrationId, { enabled: false });
}, 30000);

it("keeps peer-to-peer links routing-only while their shared controller is offline", async () => {
  const a = await start();
  const b = await start();
  const c = await start();
  const first = await a.api.hosts.add({ connection: b.address });
  const second = await a.api.hosts.add({ connection: c.address });
  await expect
    .poll(a.delegation, { timeout: 10000 })
    .toMatchObject({ controlledPeers: expect.arrayContaining([b.id, c.id]) });
  for (const host of [first, second])
    await a.api.hosts.update(host.registrationId, { enabled: false });
  for (const peer of [b, c])
    await expect.poll(peer.delegation).toMatchObject({ inboundConnected: false });
  const route = await b.api.hosts.add({ connection: c.address });
  await expect.poll(async () => (await b.api.hosts.list()).hosts[0]?.status).toBe("online");
  const remote = await b.api.hosts.client(c.id);
  expect((await remote.workspaces.list()).entries).toEqual([]);
  expect(await c.delegation()).toMatchObject({
    inboundControllerId: a.id,
    inboundConnected: false,
  });
  await b.api.hosts.add({ connection: a.address });
  await expect
    .poll(async () => (await b.api.hosts.list()).hosts.filter((host) => host.status === "online"))
    .toHaveLength(2);
  await b.setControl(a.id, true);
  await expect.poll(b.delegation).toMatchObject({
    inboundControllerId: null,
    controlledPeers: expect.arrayContaining([a.id, c.id]),
  });
  expect(await c.delegation()).toMatchObject({ inboundControllerId: b.id, inboundConnected: true });
  await b.api.hosts.update(route.registrationId, { enabled: false });
}, 30000);

describe("multi-host chaos", () => {
  async function link(from: Host, to: Host) {
    const { registrationId } = await from.api.hosts.add({ connection: to.address });
    cleanup.push(() => from.api.hosts.remove(registrationId));
    await expect.poll(async () => (await from.api.hosts.list()).hosts[0]?.status).toBe("online");
    return registrationId;
  }

  it("releases a live delegation when the peer shuts down first", async () => {
    const primary = await start();
    const peer = await start();
    await link(primary, peer);
    await expect.poll(primary.delegation).toMatchObject({ controlledPeers: [peer.id] });
    await peer.close();
    await expect.poll(primary.delegation).toMatchObject({ controlledPeers: [] });
    expect((await primary.api.hosts.list()).hosts[0]?.status).toBe("offline");
  });

  it("keeps the controller across a peer restart and switches authority twice", async () => {
    const a = await start();
    const b = await start();
    const primary = await agent(a);
    const registrationId = await link(a, b);
    await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
    await a.api.hosts.update(registrationId, { enabled: false });
    await b.close();
    const restarted = await start(true, b.dir);
    expect(restarted.id).toBe(b.id);
    expect(await restarted.delegation()).toMatchObject({
      inboundControllerId: a.id,
      inboundConnected: false,
    });
    const next = await agent(restarted);
    await next.call("organize_thread", { unread: true }, true);
    await a.api.hosts.update(registrationId, { enabled: true, connection: restarted.address });
    await expect.poll(restarted.delegation).toMatchObject({ inboundConnected: true });
    await link(restarted, a);
    for (const [from, to, caller, authority] of [
      [a, restarted, primary, next],
      [restarted, a, next, primary],
    ] as const) {
      await from.setControl(to.id, false);
      await expect.poll(to.delegation).toMatchObject({ inboundConnected: false });
      await authority.call("organize_thread", { pinned: true }, true);
      await to.setControl(from.id, true);
      await expect
        .poll(from.delegation)
        .toMatchObject({ inboundControllerId: to.id, inboundConnected: true, controlledPeers: [] });
      await caller.call("organize_thread", { unread: true });
      expect(await authority.call("get_sidebar")).toMatchObject({
        unreadIds: [`${from.id}:${caller.id}`],
      });
    }
  });

  it("scopes cleanup to the remote daemon across an outage", async () => {
    const a = await start();
    const b = await start();
    const { call, id } = await agent(a);
    const registrationId = await link(a, b);
    await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
    const workspace = await b.api.workspaces.create({
      source: { kind: "directory", path: b.instance.workDir },
    });
    const remote = await workspace.agents.create({
      config: { provider: "claude/claude-test", modeId: "default" },
      title: "Remote cleanup",
      prompt: "Run rm -f permission.txt",
    });
    const snapshot = async () => (await b.client.fetchAgent(remote.id))?.agent;
    await expect
      .poll(snapshot)
      .toMatchObject({ status: "running", pendingPermissions: [expect.anything()] });
    const target = { serverId: b.id, agentId: remote.id };
    const location = { serverId: b.id, workspaceId: workspace.id };
    const outage = createServer((socket) => socket.destroy());
    outage.listen(0, "127.0.0.1");
    await once(outage, "listening");
    cleanup.push(() => new Promise<void>((done) => outage.close(() => done())));
    const address = outage.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback address");
    await a.api.hosts.update(registrationId, { connection: `127.0.0.1:${address.port}` });
    await expect.poll(async () => (await a.api.hosts.list()).hosts[0]?.status).toBe("offline");
    for (const [tool, args] of [
      ["cancel_agent", target],
      ["archive_agent", target],
      ["archive_workspace", location],
    ] as const) {
      expect(await call(tool, args, true)).toMatchObject({ serverId: b.id, code: "host_offline" });
    }
    expect(await snapshot()).toMatchObject({ status: "running" });
    await a.api.hosts.update(registrationId, { connection: b.address });
    await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
    expect(await call("cancel_agent", target)).toEqual({ serverId: b.id, success: true });
    await expect.poll(snapshot).toMatchObject({ status: "idle", pendingPermissions: [] });
    expect(await call("archive_agent", target)).toEqual({ serverId: b.id, success: true });
    expect((await snapshot())?.archivedAt).toBeTruthy();
    expect(await call("archive_workspace", location)).toMatchObject(location);
    expect((await a.client.fetchAgent(id))?.agent.archivedAt).toBeFalsy();
  });
});
