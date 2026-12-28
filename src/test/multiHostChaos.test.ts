import { createRoot } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import type { MultiHostFixture } from "./multiHostFixture";
import { createOptimisticStore } from "../lib/composer/optimistic";
import { createDaemonStore } from "../lib/daemon/daemon";
import { PEER_GRACE_MS } from "../lib/daemon/hostPool";
import { rawIdFromKey } from "../lib/daemon/hostRef";
import { rebaseThreadLinksForHost, resolveThreadRef } from "../lib/daemon/threadLinks";
import { createHarnessCatalogSync } from "../lib/settings/settingsController";
import { createAppDaemon } from "../lib/shell/appDaemon";
import { createSidebarStore } from "../lib/sidebar/sidebarStore";
import { createTerminalsStore } from "../lib/terminals/terminalsStore";
import { createNewThreadStore } from "../lib/threads/newThreadStore";
import { createUsageStore } from "../lib/usage/usageStore";

const fixtures = import.meta.glob<{ start(): Promise<MultiHostFixture> }>(
  "../../scripts/sandbox/multi-host-fixture.ts",
  { eager: true },
);

const startMultiHostFixture = Object.values(fixtures)[0]!.start;

it("keeps a peer draft off the primary during an outage and sends it once after reconnect", async () => {
  const { primary, peer, wire } = await startMultiHostFixture();
  const { app, draft } = createRoot((dispose) => {
    onTestFinished(dispose);
    const app = createAppDaemon({ reconcileSelectedId: (id) => id });
    onTestFinished(app.dispose);
    const sidebar = createSidebarStore(
      () => app.getClientForHost(null)?.admin ?? null,
      app.hostPool.connectedChannels,
    );
    const harnesses = createHarnessCatalogSync(app);
    const draft = createNewThreadStore({
      daemon: app,
      sidebar,
      optimistic: createOptimisticStore(),
      harnessCatalog: harnesses.catalog,
      harnessesSettled: harnesses.loaded,
      locationsSettled: app.initialLoaded,
    });
    return { app, draft };
  });
  await app.connect();
  const origin = app.activeConnection()!;
  await app.projectsHost.addProject(primary.cwd);
  const pool = app.hostPool;
  const { registrationId } = await pool.addHost({ connection: wire.address });
  onTestFinished(() => pool.removeHost(registrationId));
  const channel = () => pool.getChannel(peer.id);
  await expect.poll(() => channel()?.catalogLoaded(), { timeout: 5000 }).toBe(true);
  const location = await channel()!.client.projects.addProject(peer.cwd);
  const compose = async (text: string) => {
    draft.openDraft();
    draft.selectLocation(location);
    draft.composerDraft()!.onTextChange(text);
    await expect.poll(() => draft.composerDraft()?.canSubmit, { timeout: 5000 }).toBe(true);
    expect(draft.catalog().hostId).toBe(peer.id);
    expect(draft.composerDraft()!.cwd).toBe(peer.cwd);
  };
  const send = async (text: string) => {
    await draft.composerDraft()!.onSubmit();
    const id = app.selectedId()!;
    const rawId = rawIdFromKey(id);
    expect(id).toBe(`${peer.id}:${rawId}`);
    const remote = channel()!.daemon;
    await remote.waitForFinish(rawId);
    expect((await remote.fetchAgentPrompts({ agentId: rawId })).prompts).toMatchObject([{ text }]);
    return rawId;
  };
  await compose("First launch");
  const first = await send("First launch");
  await compose("Keep this draft");
  wire.drop();
  await expect.poll(draft.draftHostOnline).toBe(false);
  expect(draft.composerDraft()!.canSubmit).toBe(false);
  await draft.composerDraft()!.onSubmit();
  expect(draft.newThreadHostId()).toBe(peer.id);
  expect(draft.composerDraft()!.text).toBe("Keep this draft");
  expect((await origin.daemon.fetchAgents()).entries).toEqual([]);

  wire.restore(peer.port);
  await pool.updateHost(registrationId, { connection: wire.address });
  await expect.poll(() => draft.composerDraft()?.canSubmit, { timeout: 5000 }).toBe(true);
  const second = await send("Keep this draft");
  const { entries } = await channel()!.daemon.fetchAgents();
  expect(entries.map(({ agent }) => agent.id).sort()).toEqual([first, second].sort());
  expect((await origin.daemon.fetchAgents()).entries).toEqual([]);
});

function stores() {
  return createRoot((dispose) => {
    onTestFinished(dispose);
    const app = createDaemonStore({ reconcileSelectedId: (id) => id });
    const pool = app.hostPool;
    onTestFinished(() => app.dispose());
    const peers = () =>
      pool.connectedChannels().map((channel) => ({
        serverId: channel.hostId,
        hostId: channel.hostId,
        hostLabel: pool.hostLabelFor(channel.hostId),
        client: channel.client,
        locationSources: () => ({ locations: channel.locations(), projects: channel.projects() }),
      }));
    const terminals = createTerminalsStore({
      client: () => app.getClientForHost(null),
      connState: app.connState,
      threadId: () => undefined,
      scope: () => null,
      locationSources: () => ({ locations: app.primaryLocations(), projects: app.projects() }),
      remoteHosts: peers,
      primaryHostId: app.primaryHostId,
      primaryHostLabel: () => "Primary",
      multiHost: pool.multiHostActive,
    });
    const usage = createUsageStore({
      getClient: () => app.getClientForHost(null),
      clientEpoch: app.clientEpoch,
      connState: app.connState,
      getPeers: peers,
      peerEpoch: pool.peerEpoch,
      isPeerExpected: pool.isPeerExpected,
    });
    onTestFinished(usage.dispose);
    return { app, pool, terminals, usage };
  });
}

it("merges live host catalogs and restores routed subscriptions through multi-host chaos", async () => {
  const { primary, peer, wire, restartPeer, disconnectOrigin } = await startMultiHostFixture();
  const { app, pool, usage, terminals } = stores();
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  await app.connect();
  expect(app.connState(), app.error() ?? "").toBe("connected");
  const origin = app.activeConnection()!;
  const local = await origin.daemon.createAgent({
    provider: "claude",
    cwd: primary.cwd,
    title: "Primary",
  });
  let listeners = 0;
  const subscribe = origin.daemon.subscribeHostFrames.bind(origin.daemon);
  vi.spyOn(origin.daemon, "subscribeHostFrames").mockImplementation((listener) => {
    const off = subscribe(listener);
    listeners++;
    return () => {
      listeners--;
      off();
    };
  });
  const registration = await pool.addHost({ connection: wire.address });
  onTestFinished(async () => {
    await origin.api.hosts.remove(registration.registrationId);
    await expect.poll(() => listeners).toBe(0);
  });
  const channel = () => pool.getChannel(peer.id);
  const ready = async () => {
    await expect.poll(() => channel()?.catalogLoaded(), { timeout: 5000 }).toBe(true);
    expect(listeners).toBe(1);
    return channel()!;
  };
  const first = await ready();
  expect(pool.primaryHost()?.serverId).toBe(primary.id);
  expect(pool.onlinePeers().map((host) => host.serverId)).toEqual([peer.id]);
  const remote = await first.daemon.createAgent({
    provider: "claude",
    cwd: peer.cwd,
    title: "Remote",
  });
  const key = `${peer.id}:${remote.id}`;
  const ids = () =>
    app
      .threads()
      .map((thread) => thread.id)
      .sort();
  const merged = [local.id, key].sort();
  await expect.poll(ids).toEqual(merged);
  await expect
    .poll(() => app.locations().map((row) => row.id))
    .toEqual([local.workspaceId, `${peer.id}:${remote.workspaceId}`]);
  const terminal = await peer.terminal();
  const data = () => ({
    terminals: terminals.list().map((row) => row.id),
    reports: usage
      .reports()
      .map((row) => row.id)
      .sort(),
  });
  const expected = {
    terminals: [`${peer.id}:${terminal}`],
    reports: ["bad", "expired", "one", "throws"].map((id) => `fixture-directory:${id}@${peer.id}`),
  };
  await expect.poll(data, { timeout: 5000 }).toEqual(expected);
  const text = `[@primary](thread://${local.id}) [@remote](thread://${key})`;
  const wireText = rebaseThreadLinksForHost(text, app.primaryHostId(), peer.id);
  await origin.client.sendAgentMessage(key, wireText);
  await first.daemon.waitForFinish(remote.id);
  const { prompts } = await origin.client.fetchAgentPrompts({ agentId: key });
  expect(prompts[0]?.text).toBe(
    `[@primary](thread://${primary.id}:${local.id}) [@remote](thread://${remote.id})`,
  );
  expect(rebaseThreadLinksForHost(prompts[0]!.text, peer.id, primary.id)).toBe(text);
  expect(
    resolveThreadRef(remote.id, app.threads(), {
      primaryHostId: primary.id,
      sourceHostId: peer.id,
    }),
  ).toBe(key);
  const attachment = await app.buildForkContext(key, { portable: true });
  expect(attachment.text).toContain(wireText);
  expect(attachment.text).not.toContain(peer.cwd);
  await origin.client.sendAgentMessage(local.id, "Continue", { attachments: [attachment] });
  await origin.daemon.waitForFinish(local.id);
  expect(JSON.stringify(await origin.daemon.fetchAgentTimeline(local.id))).toContain(wireText);

  const follow = vi.spyOn(first.daemon, "ensureConnected");
  disconnectOrigin();
  await expect.poll(() => first.generation(), { timeout: 5000 }).toBe(2);
  expect(follow).toHaveBeenCalledWith({ verify: true });
  expect((await ready()).daemon).toBe(first.daemon);
  await expect.poll(data).toEqual(expected);
  expect(ids()).toEqual(merged);

  for (const retry of ["automatic", "manual"]) {
    const prior = channel()!;
    wire.drop();
    await expect.poll(() => pool.hostInfoFor(peer.id)?.status).toBe("offline");
    await expect.poll(() => prior.daemon.getConnectionState().status).toBe("disposed");
    expect(listeners).toBe(0);
    expect(ids()).toEqual(merged);
    wire.restore(peer.port);
    if (retry === "manual")
      await pool.updateHost(registration.registrationId, { connection: wire.address });
    const resumed = await ready();
    expect(resumed.daemon).not.toBe(prior.daemon);
    await expect.poll(data).toEqual(expected);
    expect(ids()).toEqual(merged);
  }
  const epoch = app.epochForHost(peer.id);
  const retired = await channel()!.daemon.createAgent({
    provider: "claude",
    cwd: peer.cwd,
    title: "Archived while offline",
  });
  const beforeDrop = [...merged, `${peer.id}:${retired.id}`].sort();
  await expect.poll(ids).toEqual(beforeDrop);
  const socket = wire.pause();
  const pending = channel()!
    .daemon.fetchAgent(remote.id)
    .catch((error: unknown) => error);
  await expect.poll(() => socket.readableLength).toBeGreaterThan(0);
  wire.drop();
  expect(await pending).toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
  await expect.poll(() => pool.hostInfoFor(peer.id)?.status).toBe("offline");
  expect(app.getClientForThread(key)).toBeNull();
  expect(ids()).toEqual(beforeDrop);
  await expect(app.buildForkContext(key, { portable: true })).rejects.toThrow(/offline/i);
  await peer.archive(retired.id);
  await peer.stop();
  await expect.poll(ids, { timeout: PEER_GRACE_MS + 2000 }).toEqual([local.id]);
  await expect.poll(data).toEqual({ terminals: [], reports: [] });
  const restarted = await restartPeer();
  expect(restarted.id).toBe(peer.id);
  const nextTerminal = await restarted.terminal();
  wire.restore(restarted.port);
  await pool.updateHost(registration.registrationId, { connection: wire.address });
  const next = await ready();
  expect(next.daemon).not.toBe(first.daemon);
  expect(app.epochForHost(peer.id)).toBeGreaterThan(epoch);
  await expect.poll(ids).toEqual(merged);
  await expect
    .poll(data, { timeout: 5000 })
    .toEqual({ ...expected, terminals: [`${peer.id}:${nextTerminal}`] });
  await usage.refreshReport(`fixture-directory:one@${peer.id}`);
  expect(
    usage.reports().find((row) => row.rawReportId === "fixture-directory:one")?.report,
  ).toMatchObject({ status: "available", windows: [{ usedPct: 2 }] });
  await next.daemon.updateAgent(remote.id, { name: "Restored" });
  await expect
    .poll(() => app.threads().find((thread) => thread.id === key)?.title)
    .toBe("Restored");
});
