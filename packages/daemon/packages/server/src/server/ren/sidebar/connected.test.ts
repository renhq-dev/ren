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
  return { dir, instance, client, api, address, id: instance.daemon.getServerId() };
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
  const mcp = new Client({ name: "sidebar", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`http://${peer.address}/_internal/mcp/agents`), {
      requestInit: { headers: { Authorization: `Bearer ${manager.getAgentMcpToken(parent.id)}` } },
    }),
  );
  cleanup.push(() => mcp.close());
  async function call(name: string, args = {}) {
    const response = await mcp.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
    return response.structuredContent;
  }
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
