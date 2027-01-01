import { rowText } from "./builders";
import { createMemo, createRoot, flush } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import { normalizeSidebarState } from "@ren/protocol/ren/sidebar";
import type { MultiHostFixture } from "./multiHostFixture";
import { createOptimisticStore } from "../lib/composer/optimistic";
import { createDaemonStore } from "../lib/daemon/daemon";
import { PEER_GRACE_MS } from "../lib/daemon/hostPool";
import { asHostId, hostIdFromKey, rawIdFromKey, toHostKey } from "../lib/daemon/hostRef";
import { rebaseThreadLinksForHost, resolveThreadRef } from "../lib/daemon/threadLinks";
import { createHostScope } from "../lib/harnesses/hostScope";
import { createPluginHosts } from "../lib/daemon/pluginHosts";
import { readPreviewFile } from "../lib/media/remoteMedia";
import { createPrWatchStore } from "../lib/prWatch/prWatchStore";
import { createHarnessCatalogSync } from "../lib/settings/settingsController";
import { createAppDaemon } from "../lib/shell/appDaemon";
import { buildSidebarSections } from "../lib/sidebar/sidebar";
import { createSidebarStore } from "../lib/sidebar/sidebarStore";
import { createTerminalsStore } from "../lib/terminals/terminalsStore";
import { createNewThreadStore } from "../lib/threads/newThreadStore";
import { createTimelineSession } from "../lib/timeline/timelineSession";
import { createUsageStore } from "../lib/usage/usageStore";

const fixtures = import.meta.glob<{ start(): Promise<MultiHostFixture> }>(
  "../../scripts/sandbox/multi-host-fixture.ts",
  { eager: true },
);

const startMultiHostFixture = Object.values(fixtures)[0]!.start;

const peerWait = { timeout: 5000 };

async function draftFixture() {
  const { primary, peer, wire } = await startMultiHostFixture();
  const { app, draft, sidebar, build } = createRoot((dispose) => {
    onTestFinished(dispose);
    const app = createAppDaemon({ reconcileSelectedId: (id) => id });
    onTestFinished(app.dispose);
    const sidebar = createSidebarStore(
      () => app.getClientForHost(null)?.admin ?? null,
      app.hostPool.connectedChannels,
    );
    const harnesses = createHarnessCatalogSync(app);
    const build = vi.fn(app.buildForkContext);
    const draft = createNewThreadStore({
      daemon: { ...app, buildForkContext: build },
      sidebar,
      optimistic: createOptimisticStore(),
      harnessCatalog: harnesses.catalog,
      harnessesSettled: harnesses.loaded,
      locationsSettled: app.initialLoaded,
    });
    return { app, draft, sidebar, build };
  });
  await app.connect();
  const origin = app.activeConnection()!;
  await app.projectsHost.addProject(primary.cwd);
  const pool = app.hostPool;
  const { registrationId } = await pool.addHost({ connection: wire.address });
  onTestFinished(() => pool.removeHost(registrationId));
  const channel = () => pool.getChannel(peer.id);
  await expect.poll(() => channel()?.catalogLoaded(), peerWait).toBe(true);
  const location = await channel()!.client.projects.addProject(peer.cwd);
  const project = toHostKey(peer.id, location.projectId!);
  sidebar.setDefaultProject(project);
  const reconnect = async () => {
    wire.restore(peer.port);
    await pool.updateHost(registrationId, { connection: wire.address });
    await expect.poll(() => channel()?.catalogLoaded(), peerWait).toBe(true);
  };
  return { app, draft, sidebar, project, origin, peer, channel, wire, reconnect, build };
}

it("previews cross-directory peer symlinks while preserving daemon state protection", async ({
  skip,
}) => {
  const { peer, channel } = await draftFixture();
  if (!peer.cwd.startsWith("/")) skip();
  const { link, protectedLink } = await peer.previewLinks();
  const reader = channel()!.client.readFile;
  const result = await readPreviewFile(reader, link, 1024);
  expect(new TextDecoder().decode(result.bytes)).toBe("peer notes");
  await expect(readPreviewFile(reader, protectedLink, 1024)).rejects.toThrow(/daemon state/i);
});

it("keeps a pinned peer draft off the primary during an outage and sends it once after reconnect", async () => {
  const { app, draft, sidebar, project, origin, peer, channel, wire, reconnect } =
    await draftFixture();
  const compose = async (text: string) => {
    draft.openDraft();
    await expect.poll(draft.newThreadHostId, peerWait).toBe(peer.id);
    expect(draft.location()?.projectId).toBe(rawIdFromKey(project));
    draft.composerDraft()!.onTextChange(text);
    await expect.poll(() => draft.composerDraft()?.canSubmit, peerWait).toBe(true);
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
  await expect.poll(draft.draftHostOnline, peerWait).toBe(false);
  expect(draft.composerDraft()!.canSubmit).toBe(false);
  await draft.composerDraft()!.onSubmit();
  expect(sidebar.state().defaultProjectId).toBe(project);
  expect(draft.newThreadHostId()).toBe(peer.id);
  expect(draft.composerDraft()!.text).toBe("Keep this draft");
  expect((await origin.daemon.fetchAgents()).entries).toEqual([]);

  await reconnect();
  await expect.poll(() => draft.composerDraft()?.canSubmit, peerWait).toBe(true);
  expect(draft.location()?.projectId).toBe(rawIdFromKey(project));
  const second = await send("Keep this draft");
  const { entries } = await channel()!.daemon.fetchAgents();
  expect(entries.map(({ agent }) => agent.id).sort()).toEqual([first, second].sort());
  expect((await origin.daemon.fetchAgents()).entries).toEqual([]);
});

it("discards a late same-host fork refresh after switching back to a portable destination", async () => {
  const { app, draft, peer, channel, wire, reconnect, build } = await draftFixture();
  const remote = channel()!.daemon;
  const source = await remote.createAgent({
    provider: "claude",
    cwd: peer.cwd,
    title: "Fork source",
  });
  const key = toHostKey(peer.id, source.id);
  await remote.sendAgentMessage(source.id, "Carry this context");
  await remote.waitForFinish(source.id);
  const attachment = await app.buildForkContext(key);
  draft.startForkDraft(
    app.threads().find((thread) => thread.id === key)!,
    attachment,
  );
  wire.drop();
  await expect.poll(draft.draftHostOnline, peerWait).toBe(false);
  draft.selectHost(null);
  await expect.poll(() => draft.forkContext()?.error, peerWait).toMatch(/offline/i);
  expect(draft.forkContext()?.text).toBeNull();
  expect(draft.composerDraft()?.canSubmit).toBe(false);

  await reconnect();
  draft.retryForkContext();
  await expect.poll(() => draft.forkContext()?.text, peerWait).toContain("Carry this context");
  const portable = draft.forkContext()!;
  expect(portable.portable).toBe(true);
  expect(portable.text).not.toContain(peer.cwd);

  const gate = Promise.withResolvers<void>();
  build.mockImplementationOnce(async (...args) => {
    const result = await app.buildForkContext(...args);
    await gate.promise;
    return result;
  });
  draft.selectHost(asHostId(peer.id));
  flush();
  const late = build.mock.results.at(-1)!.value;
  expect(draft.forkContext()).toMatchObject({ refreshing: true, portable: false, text: null });
  draft.selectHost(null);
  await expect.poll(draft.forkContext, peerWait).toEqual(portable);
  gate.resolve();
  expect((await late).text).not.toBe(portable.text);
  expect(draft.newThreadHostId()).toBeNull();
  expect(draft.forkContext()).toEqual(portable);
});

function stores() {
  return createRoot((dispose) => {
    onTestFinished(dispose);
    const app = createDaemonStore({
      reconcileSelectedId: (id): string | null =>
        app.threads().some((thread) => thread.id === id) ? id : null,
    });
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
    const watches = createPrWatchStore(createPluginHosts(app, app.primaryHostId));
    return { app, pool, terminals, usage, watches };
  });
}

function openTimeline(app: ReturnType<typeof createDaemonStore>) {
  return createRoot((dispose) => {
    onTestFinished(dispose);
    const client = createMemo(() => app.getClientForThread(app.selectedId()));
    const scope = createHostScope({
      daemon: app,
      hostId: () => hostIdFromKey(app.selectedId()),
      client,
      primaryCatalog: () => [],
    });
    const timeline = createTimelineSession({
      client: scope.client,
      clientEpoch: scope.epoch,
      threadId: app.selectedId,
      creating: () => false,
      connState: app.connState,
      threadStatus: () => app.threads().find((thread) => thread.id === app.selectedId())?.status,
      refresh: () => null,
      optimistic: () => undefined,
      onTurnStatusChange: vi.fn(),
      onReadyChange: vi.fn(),
      onLiveMessages: vi.fn(),
      view: {
        measure: async () => {},
        requestFrame: (run) => setTimeout(run, 0),
        cancelFrame: clearTimeout,
        reveal: (current, shown) => {
          if (current()) shown();
        },
        grace: vi.fn(),
        stick: vi.fn(),
        write: vi.fn(),
        sync: vi.fn(),
        isStuck: () => true,
        holdOffset: (run) => run(),
        reset: vi.fn(),
      },
    });
    return { scope, timeline };
  });
}

it("merges live host catalogs and restores routed subscriptions through multi-host chaos", async () => {
  const { primary, peer, wire, restartPeer, disconnectOrigin } = await startMultiHostFixture();
  const { app, pool, usage, terminals, watches } = stores();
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
    await expect.poll(() => listeners, peerWait).toBe(0);
  });
  const channel = () => pool.getChannel(peer.id);
  const ready = async () => {
    await expect.poll(() => channel()?.catalogLoaded(), peerWait).toBe(true);
    expect(listeners).toBe(1);
    return channel()!;
  };
  const watchHosts = () => [
    watches.hostState(null)?.available,
    watches.hostState(peer.id)?.available,
  ];
  const first = await ready();
  await expect.poll(watchHosts, peerWait).toEqual([true, true]);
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
  await expect.poll(ids, peerWait).toEqual(merged);
  await expect
    .poll(() => app.locations().map((row) => row.id), peerWait)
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
  await expect.poll(data, peerWait).toEqual(expected);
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
  const primaryWatch = watches.hostState(null);
  disconnectOrigin();
  await expect.poll(() => first.generation(), peerWait).toBe(2);
  await expect.poll(watchHosts, peerWait).toEqual([true, true]);
  await expect.poll(() => watches.hostState(null), peerWait).not.toBe(primaryWatch);
  expect(follow).toHaveBeenCalledWith({ verify: true });
  expect((await ready()).daemon).toBe(first.daemon);
  await expect.poll(data, peerWait).toEqual(expected);
  expect(ids()).toEqual(merged);

  for (const retry of ["automatic", "manual"]) {
    const prior = channel()!;
    wire.drop();
    await expect.poll(() => pool.hostInfoFor(peer.id)?.status, peerWait).toBe("offline");
    await expect.poll(() => prior.daemon.getConnectionState().status, peerWait).toBe("disposed");
    expect(listeners).toBe(0);
    expect(watches.hostState(peer.id)).toMatchObject({
      available: false,
      snapshot: { watches: [] },
    });
    expect(watches.hostState(null)?.available).toBe(true);
    expect(ids()).toEqual(merged);
    wire.restore(peer.port);
    if (retry === "manual")
      await pool.updateHost(registration.registrationId, { connection: wire.address });
    const resumed = await ready();
    expect(resumed.daemon).not.toBe(prior.daemon);
    await expect.poll(watchHosts, peerWait).toEqual([true, true]);
    await expect.poll(data, peerWait).toEqual(expected);
    expect(ids()).toEqual(merged);
  }
  const child = await origin.daemon.createAgent({
    provider: "claude",
    cwd: primary.cwd,
    title: "Local follow-up",
    labels: { "ren.parent-server-id": peer.id, "ren.parent-agent-id": remote.id },
  });
  const withChild = [...merged, child.id].sort();
  await expect.poll(ids, peerWait).toEqual(withChild);
  const tree = (selectedThreadId = app.selectedId()) =>
    buildSidebarSections(app.threads(), app.locations(), normalizeSidebarState(null), {
      primaryHostId: app.primaryHostId(),
      isParentHostUnavailable: pool.isPeerOfflineOrPending,
      selectedThreadId,
    });
  const nested = () =>
    tree()
      .inbox.find((row) => row.thread.id === key)
      ?.children.map((row) => row.thread.id);
  app.setSelectedId(key);
  expect(nested()).toEqual([child.id]);
  const subscriptions = vi.spyOn(channel()!.daemon, "observeTimeline");
  const { scope, timeline } = openTimeline(app);
  await expect.poll(timeline.ready, peerWait).toBe(true);
  expect(subscriptions).toHaveBeenCalledTimes(1);
  const release = vi.spyOn(subscriptions.mock.results[0]!.value, "release");
  await expect.poll(scope.remoteCatalogLoaded, peerWait).toBe(true);
  const catalog = scope.catalog();
  expect(catalog.length).toBeGreaterThan(0);
  const messages = () => timeline.items().map(rowText);
  const before = messages();
  expect(before).toContain(wireText);
  const expectRetained = () => {
    expect(app.selectedId()).toBe(key);
    expect(scope.hostId()).toBe(peer.id);
    expect(scope.connected()).toBe(false);
    expect(scope.client()).toBeNull();
    expect(scope.catalog()).toEqual(catalog);
    expect(watches.hostState(peer.id)).toMatchObject({
      available: false,
      snapshot: { watches: [] },
    });
    expect(timeline.renderedThreadId()).toBe(key);
    expect(timeline.loading()).toBe(false);
    expect(messages()).toEqual(before);
  };
  const epoch = app.epochForHost(peer.id);
  const retired = await channel()!.daemon.createAgent({
    provider: "claude",
    cwd: peer.cwd,
    title: "Archived while offline",
  });
  const beforeDrop = [...withChild, `${peer.id}:${retired.id}`].sort();
  await expect.poll(ids, peerWait).toEqual(beforeDrop);
  const socket = wire.pause();
  const pending = channel()!
    .daemon.fetchAgent(remote.id)
    .catch((error: unknown) => error);
  await expect.poll(() => socket.readableLength, peerWait).toBeGreaterThan(0);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    wire.drop();
    expect(await pending).toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
    await expect.poll(() => pool.hostInfoFor(peer.id)?.status, peerWait).toBe("offline");
    expectRetained();
    expect(release).toHaveBeenCalled();
    expect(nested()).toEqual([child.id]);
    expect(ids()).toEqual(beforeDrop);
    await expect(app.buildForkContext(key, { portable: true })).rejects.toThrow(/offline/i);
    await peer.archive(retired.id);
    await peer.stop();
    await vi.advanceTimersByTimeAsync(PEER_GRACE_MS);
  } finally {
    vi.useRealTimers();
  }
  expect(ids()).toEqual([local.id, child.id].sort());
  expectRetained();
  expect(scope.offlineNotice()).toBeTruthy();
  expect(tree().held).toMatchObject([{ thread: { id: child.id }, parentId: key }]);
  expect(tree(child.id).inbox.map((row) => row.thread.id)).toContain(child.id);
  expect(tree(child.id).held).toEqual([]);
  await expect.poll(data, peerWait).toEqual({ terminals: [], reports: [] });
  const restarted = await restartPeer();
  expect(restarted.id).toBe(peer.id);
  const nextTerminal = await restarted.terminal();
  wire.restore(restarted.port);
  await pool.updateHost(registration.registrationId, { connection: wire.address });
  const next = await ready();
  expect(next.daemon).not.toBe(first.daemon);
  expect(app.epochForHost(peer.id)).toBeGreaterThan(epoch);
  await expect.poll(ids, peerWait).toEqual(withChild);
  await expect
    .poll(data, peerWait)
    .toEqual({ ...expected, terminals: [`${peer.id}:${nextTerminal}`] });
  expect(nested()).toEqual([child.id]);
  expect(tree().held).toEqual([]);
  await expect.poll(watchHosts, peerWait).toEqual([true, true]);
  await expect.poll(scope.remoteCatalogLoaded, peerWait).toBe(true);
  expect(scope.client()).toBe(app.getClientForThread(key));
  expect(scope.epoch()).toBeGreaterThan(epoch);
  expect(scope.connected()).toBe(true);
  expect(scope.offlineNotice()).toBeNull();
  await expect.poll(timeline.ready, peerWait).toBe(true);
  expect(messages()).toEqual(before);
  await origin.client.sendAgentMessage(key, "After reconnect");
  await next.daemon.waitForFinish(remote.id);
  await expect.poll(messages, peerWait).toContain("After reconnect");
  expect(messages().filter((message) => message === "After reconnect")).toHaveLength(1);
  expect(timeline.renderedThreadId()).toBe(key);
  expect(timeline.loadError()).toBeNull();
  await usage.refreshReport(`fixture-directory:one@${peer.id}`);
  expect(
    usage.reports().find((row) => row.rawReportId === "fixture-directory:one")?.report,
  ).toMatchObject({ status: "available", windows: [{ usedPct: 2 }] });
  await next.daemon.updateAgent(remote.id, { name: "Restored" });
  await expect
    .poll(() => app.threads().find((thread) => thread.id === key)?.title, peerWait)
    .toBe("Restored");
});
