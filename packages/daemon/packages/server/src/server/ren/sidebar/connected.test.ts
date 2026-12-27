import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DaemonClient as LinkClient } from "@ren/client/internal/daemon-client";
import { createRenApi } from "@ren/client";
import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import { SIDEBAR_PLUGIN_ID, type SidebarState } from "@ren/protocol/ren/sidebar";
import { afterEach, expect, it, vi } from "vitest";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestRenDaemon } from "../../test-utils/ren-daemon.js";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function start(renFeatures = true) {
  const dir = await mkdtemp(join(tmpdir(), "ren-sidebar-link-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  vi.stubEnv("REN_STATE_DIR", dir);
  const instance = await createTestRenDaemon({ renFeatures, pluginsEnabled: false });
  cleanup.push(instance.close);
  const address = `127.0.0.1:${instance.port}`;
  const client = new DaemonClient({ url: `ws://${address}/ws` });
  await client.connect();
  cleanup.push(() => client.close());
  const api = createRenApi(client);
  cleanup.push(() => api.dispose());
  const delegation = () => client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "get-delegation-status", {});
  const setControl = (peerId: string, enabled: boolean) =>
    client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "set-peer-control", { peerId, enabled });
  return {
    dir,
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
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`http://${peer.address}/_internal/mcp/agents`), {
      requestInit: { headers: { Authorization: `Bearer ${manager.getAgentMcpToken(agentId)}` } },
    }),
  );
  cleanup.push(() => mcp.close());
  async function call(name: string, args = {}) {
    const response = await mcp.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
    return response.structuredContent;
  }
  return call;
}

it("routes a peer agent's sidebar tools over a one-way link and replays offline moves", async () => {
  const peer = await start();
  const primary = await start();
  const outbox = join(peer.dir, "sidebar-outbox.json");
  const readOutbox = async () => JSON.parse(await readFile(outbox, "utf8"));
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
  await expect(readOutbox()).rejects.toMatchObject({ code: "ENOENT" });
  const overnightChild = await peer.client.createAgent({
    provider: "claude",
    cwd: peer.instance.workDir,
    labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
  });
  const host = await primary.api.hosts.add({ connection: peer.address });
  await expect.poll(readOutbox, { timeout: 10000 }).toMatchObject({ controllerId: primary.id });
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
  const beforeSleep = events.at(-1)!;
  const existing = { id: "from-ui", name: "Overnight" };
  await primary.client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "save", {
    ...beforeSleep,
    folders: [existing],
  });
  await expect.poll(readOutbox).toMatchObject({ folders: [existing] });
  await primary.api.hosts.update(host.registrationId, { enabled: false });
  expect(
    await call("organize_thread", {
      threadId: overnightChild.id,
      folder: "Overnight",
      detach: true,
    }),
  ).toMatchObject({
    folder: existing,
    detached: true,
  });
  expect(manager.getAgent(overnightChild.id)?.labels[PARENT_AGENT_ID_LABEL]).toBeUndefined();
  const queued = (await call("manage_folder", { action: "create", name: "ren queue" })) as {
    folder: { id: string };
  };
  await call("organize_thread", { folder: "ren queue", unread: true });
  expect((await readOutbox()).entries).toHaveLength(3);
  expect(await peer.delegation()).toMatchObject({
    inboundControllerId: primary.id,
    inboundConnected: false,
    outboxPendingCount: 3,
  });
  await primary.api.hosts.update(host.registrationId, { enabled: true });
  await expect.poll(readOutbox, { timeout: 10000 }).toMatchObject({ entries: [] });
  const moved = `${peer.id}:${parent.id}`;
  await expect.poll(() => events.at(-1)?.unreadIds).toContain(moved);
  const state = events.at(-1)!;
  expect(state.agentFolders[`${peer.id}:${overnightChild.id}`]).toBe(existing.id);
  expect(state.folders).toContainEqual({ id: queued.folder.id, name: "ren queue" });
  expect(state.agentFolders[moved]).toBe(queued.folder.id);
  expect(await call("get_sidebar")).toMatchObject({
    rev: state.rev,
    agentFolders: { [parent.id]: queued.folder.id },
  });
  await primary.api.hosts.update(host.registrationId, { enabled: false });
  await call("organize_thread", { threadId: child.id, folder: queued.folder.id });
  await call("manage_folder", { action: "rename", folder: existing.id, name: "Tonight" });
  await primary.api.hosts.update(host.registrationId, { enabled: true });
  await expect.poll(readOutbox, { timeout: 10000 }).toMatchObject({ entries: [] });
  await expect.poll(() => events.at(-1)?.agentFolders[scoped]).toBe(queued.folder.id);
  expect(events.at(-1)?.folders).toContainEqual({ id: existing.id, name: "Tonight" });
  const lost = vi.spyOn(LinkClient.prototype, "invokePluginRpc").mockResolvedValueOnce(null);
  await call("organize_thread", { folder: "Tonight", pinned: true });
  expect(lost).toHaveBeenCalledWith(SIDEBAR_PLUGIN_ID, "reply", expect.anything());
  lost.mockRestore();
  expect((await readOutbox()).entries).toHaveLength(1);
  await expect.poll(() => events.at(-1)?.pinnedIds).toContain(moved);
  const latest = events.at(-1)!;
  const urgent = { id: "urgent", name: "Urgent" };
  await primary.client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "save", {
    ...latest,
    pinnedIds: [],
    folders: [urgent],
  });
  expect(await call("get_sidebar")).toMatchObject({ pinnedIds: [], rev: latest.rev + 1 });
  expect(await readOutbox()).toMatchObject({ entries: [], folders: [urgent] });
  await primary.api.hosts.update(host.registrationId, { enabled: false });
  const offline = await call("get_sidebar");
  expect(offline).toHaveProperty("folders", [urgent]);
  expect(offline).toHaveProperty("agentFolders", {});
  expect(await call("organize_thread", { folder: "Urgent" })).toMatchObject({ folder: urgent });
  expect(
    await call("manage_folder", { action: "rename", folder: urgent.id, name: "Tonight" }),
  ).toMatchObject({ renamed: true });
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

it("routes both ways while only the first host controls the sidebar", async () => {
  const a = await start();
  const b = await start();
  async function agent(host: Host) {
    const { id } = await host.client.createAgent({
      provider: "claude",
      cwd: host.instance.workDir,
    });
    return { host, id, call: await agentTools(host, id) };
  }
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
    outboxPendingCount: 0,
    controlledPeers: [],
    peerPolicies: {},
  });
  await expect(b.setControl(a.id, true)).rejects.toThrow(/controller/);
  const link = new DaemonClient({
    url: `ws://${a.address}/ws`,
    hostLink: true,
    clientInfo: { name: "peer", appKind: "daemon", platform: "macos" },
  });
  await link.connect();
  cleanup.push(() => link.close());
  const reverse = link.observePluginRpc(SIDEBAR_PLUGIN_ID, "delegate", {
    controllerId: b.id,
    linkId: crypto.randomUUID(),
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
    outboxPendingCount: 0,
    controlledPeers: [b.id],
    peerPolicies: {},
  });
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
  await a.setControl(b.id, true);
  await expect
    .poll(a.delegation)
    .toMatchObject({ controlledPeers: [b.id], peerPolicies: { [b.id]: true } });
  await peer.call("organize_thread", { unread: true });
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
    await expect
      .poll(peer.delegation)
      .toMatchObject({ inboundConnected: false, outboxPendingCount: 0 });
  const route = await b.api.hosts.add({ connection: c.address });
  await expect.poll(async () => (await b.api.hosts.list()).hosts[0]?.status).toBe("online");
  const remote = await b.api.hosts.client(c.id);
  expect((await remote.workspaces.list()).entries).toEqual([]);
  const authority = await c.delegation();
  await b.api.hosts.update(route.registrationId, { enabled: false });
  expect(authority).toMatchObject({ inboundControllerId: a.id, inboundConnected: false });
}, 30000);
