import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DaemonClient as LinkClient } from "@ren/client/internal/daemon-client";
import { createRenApi } from "@ren/client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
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
    return response.structuredContent;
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
  await expect.poll(() => events.at(-1)?.pinnedIds).toContain(moved);
  const latest = events.at(-1)!;
  const urgent = { id: "urgent", name: "Urgent" };
  await primary.client.invokePluginRpc(SIDEBAR_PLUGIN_ID, "save", {
    ...latest,
    pinnedIds: [],
    folders: [urgent],
  });
  await expect
    .poll(readOutbox, { timeout: 10000 })
    .toMatchObject({ entries: [], folders: [urgent] });
  expect(lost).toHaveBeenCalledWith(
    SIDEBAR_PLUGIN_ID,
    "reply",
    expect.objectContaining({ result: expect.objectContaining({ ackSeq: expect.any(Number) }) }),
  );
  lost.mockRestore();
  expect(await call("get_sidebar")).toMatchObject({ pinnedIds: [], rev: latest.rev + 1 });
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

async function agent(host: Host) {
  const { id } = await host.client.createAgent({ provider: "claude", cwd: host.instance.workDir });
  return { host, id, call: await agentTools(host, id) };
}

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

  it("labels partial reads and retries a lost replay reply without repeating a stale compound move", async () => {
    const a = await start();
    const b = await start();
    const primary = await agent(a);
    const peer = await agent(b);
    await primary.call("manage_folder", { action: "create", name: "Private" });
    const registrationId = await link(a, b);
    await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
    await peer.call("organize_thread", { threadId: "live", pinned: true });
    await a.api.hosts.update(registrationId, { enabled: false });
    await expect.poll(b.delegation).toMatchObject({ inboundConnected: false });
    expect(await peer.call("get_sidebar")).toMatchObject({
      partial: true,
      inboundControllerId: a.id,
      outboxPendingCount: 0,
      pinnedIds: [],
    });
    await peer.call("organize_thread", { folder: "Private", pinned: true, unread: true });
    await peer.call("organize_thread", { threadId: "later", unread: true });
    const local = () => readFile(join(b.dir, "sidebar.json"), "utf8");
    const before = await local();
    expect(await peer.call("get_sidebar")).toMatchObject({
      partial: true,
      inboundControllerId: a.id,
      outboxPendingCount: 2,
    });
    expect(await local()).toBe(before);
    expect(before).not.toContain(a.id);
    await primary.call("manage_folder", { action: "delete", folder: "Private" });
    const invoke = LinkClient.prototype.invokePluginRpc;
    const replies: unknown[] = [];
    const spy = vi.spyOn(LinkClient.prototype, "invokePluginRpc").mockImplementation(function (
      this: LinkClient,
      plugin,
      method,
      input,
    ) {
      if (plugin === SIDEBAR_PLUGIN_ID && method === "reply") {
        replies.push(input);
        if (replies.length === 1) return Promise.resolve(null);
      }
      return invoke.call(this, plugin, method, input);
    });
    await a.api.hosts.update(registrationId, { enabled: true });
    const outbox = async () =>
      JSON.parse(await readFile(join(b.dir, "sidebar-outbox.json"), "utf8"));
    await expect.poll(outbox, { timeout: 15000 }).toMatchObject({ entries: [] });
    spy.mockRestore();
    const ack = { result: { ackSeq: 3, rev: 4 } };
    expect(replies).toMatchObject([ack, ack]);
    const state = JSON.parse(await readFile(join(a.dir, "sidebar.json"), "utf8"));
    expect(state.sidebarReceipts[b.id].skipped).toEqual({
      count: 1,
      lastSeq: 2,
      reason: "folder-unresolved",
    });
    expect(state).toMatchObject({
      rev: 4,
      pinnedIds: [`${b.id}:live`],
      unreadIds: [`${b.id}:later`],
    });
    expect(state.agentFolders).toEqual({});
    expect(await peer.call("get_sidebar")).not.toHaveProperty("partial");
  }, 30000);

  it("replays offline moves and edits against the original folders when names are reused", async () => {
    const a = await start();
    const b = await start();
    const primary = await agent(a);
    const peer = await agent(b);
    const create = async (caller: typeof peer, name: string) => {
      const result = await caller.call("manage_folder", { action: "create", name });
      return (result as { folder: { id: string } }).folder.id;
    };
    const move = await create(primary, "Move");
    const remove = await create(primary, "Remove");
    const rename = await create(primary, "Rename");
    const registrationId = await link(a, b);
    await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
    await a.api.hosts.update(registrationId, { enabled: false });
    await expect.poll(b.delegation).toMatchObject({ inboundConnected: false });

    await peer.call("organize_thread", { folder: "Move", pinned: true });
    expect(await create(peer, "Remove")).toBe(remove);
    await peer.call("manage_folder", { action: "delete", folder: "Remove" });
    await peer.call("manage_folder", { action: "rename", folder: "Rename", name: "Renamed" });
    const local = await create(peer, "Shared");
    await peer.call("organize_thread", { threadId: `${a.id}:${primary.id}`, folder: local });
    await expect(b.setControl(a.id, true)).rejects.toThrow(/pending/);
    for (const folder of [move, remove, rename]) {
      await primary.call("manage_folder", { action: "rename", folder, name: `Old ${folder}` });
    }
    const replacements = [];
    for (const name of ["Move", "Remove", "Rename"]) {
      replacements.push({ id: await create(primary, name), name });
    }
    const shared = await create(primary, "Shared");
    await a.api.hosts.update(registrationId, { enabled: true });
    await expect
      .poll(b.delegation)
      .toMatchObject({ inboundConnected: true, outboxPendingCount: 0 });
    expect(await primary.call("get_sidebar")).toMatchObject({
      folders: [
        { id: move, name: `Old ${move}` },
        { id: rename, name: "Renamed" },
        ...replacements,
        { id: shared, name: "Shared" },
      ],
      agentFolders: { [`${b.id}:${peer.id}`]: move, [primary.id]: shared },
      pinnedIds: [`${b.id}:${peer.id}`],
    });
    expect(await peer.call("organize_thread", { folder: local })).toMatchObject({
      folder: { id: shared },
    });
  });

  it("survives peer death after replay commits but before acknowledgement, then switches control twice", async () => {
    const a = await start();
    const b = await start();
    const primary = await agent(a);
    const peer = await agent(b);
    const registrationId = await link(a, b);
    await expect.poll(a.delegation).toMatchObject({ controlledPeers: [b.id] });
    await a.api.hosts.update(registrationId, { enabled: false });
    await expect.poll(b.delegation).toMatchObject({ inboundConnected: false });
    await peer.call("manage_folder", { action: "create", name: "Queued" });
    await peer.call("organize_thread", { folder: "Queued", pinned: true });
    for (let seq = 3; seq <= 256; seq++) {
      await peer.call("organize_thread", { pinned: seq % 2 === 0 });
    }
    await primary.call("manage_folder", { action: "create", name: "Queued" });
    const interrupted = Promise.withResolvers<void>();
    const invoke = LinkClient.prototype.invokePluginRpc;
    const lost = vi.spyOn(LinkClient.prototype, "invokePluginRpc").mockImplementation(function (
      this: LinkClient,
      plugin,
      method,
      input,
    ) {
      if (plugin === SIDEBAR_PLUGIN_ID && method === "reply") {
        lost.mockRestore();
        const stop = a.api.hosts.update(registrationId, { enabled: false }).then(() => b.close());
        interrupted.resolve(stop);
        return stop;
      }
      return invoke.call(this, plugin, method, input);
    });
    await a.api.hosts.update(registrationId, { enabled: true });
    await interrupted.promise;
    const scoped = `${b.id}:${peer.id}`;
    expect(await primary.call("get_sidebar")).toMatchObject({
      folders: [{ name: "Queued" }],
      pinnedIds: [scoped],
    });
    await primary.call("organize_thread", { threadId: scoped, pinned: false });
    await primary.call("manage_folder", { action: "rename", folder: "Queued", name: "Received" });
    const before = (await primary.call("get_sidebar")) as {
      rev: number;
      folders: [{ id: string }];
    };
    const restarted = await start(true, b.dir);
    expect(restarted.id).toBe(b.id);
    expect(await restarted.delegation()).toMatchObject({ outboxPendingCount: 256 });
    const next = await agent(restarted);
    await next.call("organize_thread", { folder: "Queued" });
    cleanup.push(() => a.api.hosts.update(registrationId, { enabled: false }));
    await a.api.hosts.update(registrationId, { enabled: true, connection: restarted.address });
    await expect
      .poll(restarted.delegation)
      .toMatchObject({ inboundConnected: true, outboxPendingCount: 0 });
    expect(await primary.call("get_sidebar")).toMatchObject({
      rev: before.rev + 1,
      pinnedIds: [],
      folders: before.folders,
      agentFolders: {
        [scoped]: before.folders[0].id,
        [`${b.id}:${next.id}`]: before.folders[0].id,
      },
    });
    await link(restarted, a);
    for (const [from, to, caller, authority] of [
      [a, restarted, primary, next],
      [restarted, a, next, primary],
    ] as const) {
      await from.setControl(to.id, false);
      await expect.poll(to.delegation).toMatchObject({ inboundConnected: false });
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
