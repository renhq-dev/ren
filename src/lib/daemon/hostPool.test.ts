import { flush, createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js";
import type {
  HostDirectory,
  HostSummary,
  RenAgent,
  RenApi,
  RenProject,
  RenWorkspace,
} from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { describe, expect, it, vi } from "vitest";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { subscribePlugin } from "./pluginSubscription";
import { fakePluginClient } from "../../test/fakePluginClient";
import { actionFailure, dismissActionFailure } from "../actionFailure";
import { asHostId, asRegistrationId } from "./hostRef";
import { poolHostOptions } from "./hostOptions";
import { createHostRouting } from "./hostRouting";
import { getHostConfigStore } from "./hostConfigStore";
import { fakeHostPool, fakePeer, fakeRoutedClient } from "../../test/fakeDaemon";
import {
  createHostPool,
  PEER_GRACE_MS,
  type HostPoolOrigin,
  type RoutedHostChannel,
} from "./hostPool";
import {
  formatOfflineHostNotice,
  hasPendingRetryCountdown,
  resolveHostStatus,
  resolveRegistrationStatus,
} from "./hostsAdmin";
import type { RenDaemonClient } from "./client";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const makeHost = (overrides: Partial<HostSummary> = {}): HostSummary => ({
  registrationId: "reg_1",
  serverId: "srv_linux",
  label: "Linux Box",
  source: { id: "manual", key: "k1" },
  metadata: {},
  enabled: true,
  status: "online",
  targetDescription: "ssh dev@linux-box",
  lastOnlineAt: "2026-12-18T10:00:00.000Z",
  nextRetryAt: null,
  error: null,
  ...overrides,
});

function makeFakeSub<T>() {
  let handlers: {
    snapshot?: (s: T) => void;
    update?: (m: unknown) => void;
    error?: (e: unknown) => void;
  } = {};
  const release = vi.fn(async () => {});
  return {
    sub: {
      subscriptionId: "sub_1",
      ready: Promise.resolve({} as T),
      subscribe: (obs: typeof handlers) => {
        handlers = obs;
        return () => {
          handlers = {};
        };
      },
      release,
    },
    emitSnapshot: (s: T) => handlers.snapshot?.(s),
    emitUpdate: (m: unknown) => handlers.update?.(m),
    emitError: (e: unknown) => handlers.error?.(e),
    release,
  };
}

function makeFakeOrigin() {
  const hostsSub = makeFakeSub<HostDirectory>();
  const origin: HostPoolOrigin = {
    daemon: {
      subscribeConnectionStatus: () => () => {},
      getLastServerInfoMessage: () => ({
        serverId: "srv_mac",
        hostname: "Mac Studio",
      }),
    } as unknown as DaemonClient,
    api: {
      hosts: {
        observe: () => hostsSub.sub,
        list: vi.fn(async (): Promise<HostDirectory> => ({
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [],
        })),
        add: vi.fn(async () => makeHost()),
        update: vi.fn(async () => makeHost()),
        remove: vi.fn(async () => {}),
      },
    } as unknown as RenApi,
  };
  return { origin, hostsSub };
}

function makeFakePeer(hostname?: string) {
  const agentsSub = makeFakeSub<{ entries: Array<{ agent: RenAgent }> }>();
  const workspacesSub = makeFakeSub<{ entries: RenWorkspace[] }>();
  const projectSubs: ReturnType<typeof makeFakeSub<unknown>>[] = [];
  const statusListeners = new Set<(state: { status: string }) => void>();
  const events: ({ event: string } & ReturnType<typeof makeFakeSub<unknown>>)[] = [];
  const listProjects = vi.fn(async () => ({ projects: [] as RenProject[] }));
  const dispose = vi.fn(async () => {});
  const routed: RoutedHostChannel = {
    daemon: {
      observeAgents: () => agentsSub.sub,
      observeWorkspaces: () => workspacesSub.sub,
      getLastServerInfoMessage: () => (hostname ? { hostname } : null),
      subscribeConnectionStatus: (l: (s: { status: string }) => void) => {
        statusListeners.add(l);
        return () => statusListeners.delete(l);
      },
    } as unknown as DaemonClient,
    api: {
      agents: {
        list: async () => ({ entries: [] }),
        ref: vi.fn(() => ({ timeline: {}, queue: {}, backgroundWork: {} })),
      },
      workspaces: { list: async () => ({ entries: [] }) },
      projects: { list: listProjects },
      config: { get: async () => ({ config: {} }), patch: async () => ({ config: {} }) },
      providers: {
        snapshot: vi.fn(),
        refresh: vi.fn(),
        diagnostic: vi.fn(),
        listModels: vi.fn(),
        listModes: vi.fn(),
        listControls: vi.fn(),
        subscribe: vi.fn(() => () => {}),
        waitForReady: vi.fn(),
      },
      observeEvents: (requested: string[]) => {
        const sub = makeFakeSub<unknown>();
        for (const event of requested) {
          events.push({ event, ...sub });
          if (event === "project.update") projectSubs.push(sub);
        }
        return sub.sub;
      },
    } as unknown as RenApi,
    dispose,
  };
  return {
    routed,
    agentsSub,
    workspacesSub,
    projectSubs,
    listProjects,
    statusListeners,
    dispose,
    events,
    pushProject: (payload: unknown) =>
      projectSubs.at(-1)!.emitUpdate({ type: "project.update", payload }),
    setStatus: (status: string) => statusListeners.forEach((l) => l({ status })),
  };
}

const waitForUpdates = () => new Promise((r) => setTimeout(r, 10));

describe("createHostPool", () => {
  it("propagates primary label changes to host tags and picker options", () => {
    const { pool, dispose } = createRoot((dispose) => ({ pool: createHostPool(), dispose }));
    const { origin, hostsSub } = makeFakeOrigin();
    pool.attach(origin);
    const hostname = "Mac Studio";
    const self = { serverId: "srv_mac", hostname, label: hostname, customLabel: null };
    const hosts = [makeHost({ status: "disabled", enabled: false })];
    hostsSub.emitSnapshot({ self, hosts });
    flush();
    const options = createMemo(() => poolHostOptions(pool, null, true));
    const label = createMemo(() => pool.hostLabelFor(null));
    expect(pool.primaryHost()?.customLabel).toBeNull();
    for (const customLabel of ["Desk", hostname, null]) {
      const next = { ...self, label: customLabel ?? hostname, customLabel };
      hostsSub.emitUpdate({
        type: "hosts.changed",
        payload: { directory: { self: next, hosts } },
      });
      flush();
      expect(pool.primaryHost()).toEqual(next);
      expect(untrack(label)).toBe(next.label);
      expect(untrack(options)?.[0]?.label).toBe(next.label);
    }
    dispose();
  });

  it("admits a synchronous first snapshot with its routed daemon and detaches with its owner", async () => {
    const { origin, hostsSub } = makeFakeOrigin();
    const peer = makeFakePeer();
    const thread = makeThread("first");
    const subscribe = peer.agentsSub.sub.subscribe;
    peer.agentsSub.sub.subscribe = (observer) => {
      const release = subscribe(observer);
      peer.agentsSub.emitSnapshot({ entries: [{ agent: thread }] });
      flush();
      return release;
    };
    const admitPeerThread = vi.fn((_id: string, agent: RenAgent) => agent);
    const { pool, dispose } = createRoot((dispose) => ({
      pool: createHostPool({ openChannel: async () => peer.routed, admitPeerThread }),
      dispose,
    }));
    pool.attach(origin);
    hostsSub.emitSnapshot({ self: { serverId: "srv_mac", label: "Mac" }, hosts: [makeHost()] });
    await waitForUpdates();
    expect(admitPeerThread).toHaveBeenCalledWith("srv_linux", thread, peer.routed.daemon);
    const channel = must(pool.getChannel("srv_linux") ?? undefined);
    peer.workspacesSub.emitSnapshot({ entries: [] });
    flush();
    expect(channel.threads()[0]?.id).toBe("first");
    const config = getHostConfigStore(channel.client);
    const capture = config.capture();
    dispose();
    flush();
    expect((await capture).status).toBe("stale");
    expect(channel.connected()).toBe(false);
    expect(pool.getChannel("srv_linux")).toBeNull();
    expect(hostsSub.release).toHaveBeenCalledOnce();
    pool.detach();
    expect(peer.dispose).toHaveBeenCalledOnce();
  });

  it("reopens a peer's route as soon as the primary reconnects", async () => {
    const statusListeners = new Set<(state: { status: string }) => void>();
    const rawListeners = new Set<(message: unknown) => void>();
    const helloCapabilities: Array<Record<string, unknown> | undefined> = [];
    let status = "connected";
    let routes = 0;
    const setStatus = (next: string) => {
      status = next;
      for (const listener of statusListeners) listener({ status });
    };
    const { origin, hostsSub } = makeFakeOrigin();
    const openHostRoute = vi.fn(async () => `route_${++routes}`);
    Object.defineProperty(origin.daemon, "isConnected", { get: () => status === "connected" });
    Object.assign(origin.daemon, {
      openHostRoute,
      cancelHostRoute: () => {},
      closeHostRoute: () => {},
      getFrameCodecs: () => [],
      getClosedMessage: () => undefined,
      subscribeHostFrames: () => () => {},
      subscribeRawMessages: (listener: (message: unknown) => void) => (
        rawListeners.add(listener),
        () => rawListeners.delete(listener)
      ),
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        listener({ status });
        return () => statusListeners.delete(listener);
      },
      sendHostFrame: async (routeId: string, data: string) => {
        const parsed = JSON.parse(data);
        if (parsed.type !== "hello") return;
        helloCapabilities.push(parsed.capabilities);
        const info = {
          status: "server_info",
          serverId: "srv_linux",
          hostname: null,
          version: null,
          features: { ownedSubscriptions: true },
        };
        const frame = JSON.stringify({
          type: "session",
          message: { type: "status", payload: info },
        });
        for (const listener of rawListeners)
          listener({
            type: "hosts.route.frame",
            payload: { subscriptionId: routeId, data: frame },
          });
      },
    });
    const { pool, cleanup } = createRoot((cleanup) => ({ pool: createHostPool(), cleanup }));
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    await waitForUpdates();
    const channel = pool.getChannel("srv_linux")!;
    expect(channel.daemon.isConnected).toBe(true);
    expect(helloCapabilities[0]?.workspace_archive_warnings).toBe(true);
    setStatus("disconnected");
    await waitForUpdates();
    expect([channel.daemon.isConnected, openHostRoute.mock.calls.length]).toEqual([false, 1]);
    setStatus("connected");
    await waitForUpdates();
    expect([channel.daemon.isConnected, openHostRoute.mock.calls.length]).toEqual([true, 2]);
    expect(pool.getChannel("srv_linux")).toBe(channel);
    pool.detach();
    cleanup();
  });

  it("isolates route loss and generation changes from other peers and keeps the last list for grace", async () => {
    const linux = makeFakePeer();
    const gpu = makeFakePeer();
    const { origin, hostsSub } = makeFakeOrigin();
    const self = { serverId: "srv_mac", label: "Mac" };
    const [connected, setConnected] = createSignal(true);
    const primary = { primaryClient: {} as RenDaemonClient, client: fakeRoutedClient({}) };
    const { pool, routing, dispose } = createRoot((dispose) => {
      const pool = createHostPool({
        openChannel: async (_, id) => (id === "srv_linux" ? linux : gpu).routed,
      });
      const routing = createHostRouting({
        hostPool: pool,
        connection: () => primary,
        connected,
        primaryContext: vi.fn(),
      });
      return { pool, routing, dispose };
    });
    pool.attach(origin);
    const id = "srv_linux";
    hostsSub.emitSnapshot({ self, hosts: [makeHost()] });
    await waitForUpdates();
    linux.agentsSub.emitSnapshot({ entries: [] });
    flush();
    linux.workspacesSub.emitSnapshot({ entries: [] });
    flush();
    const peer = pool.getChannel(id)!;
    const snapshot = () => pool.peerSnapshot(id, untrack(connected));
    const routed = routing.getClientForThread("srv_linux:a")!;
    expect(routing.getRoutedClientForHost(id)).toBe(routed);
    expect(routed.routed).toBe(true);
    const sendMessage = vi.fn();
    primary.primaryClient = { ...primary.primaryClient, sendMessage };
    const replaced = must(routing.getClientForThread("srv_linux:a") ?? undefined);
    expect(replaced).not.toBe(routed);
    await replaced.sendMessage("local", "hello");
    expect(sendMessage).toHaveBeenCalledWith("local", "hello");
    expect(peer.client.routed).toBe(false);
    expect(snapshot()).toMatchObject({
      listsSettled: true,
      threadsAuthoritative: true,
      locationsAuthoritative: true,
    });
    const epoch = pool.peerEpochFor(id);
    const generation = peer.generation();
    const global = pool.peerEpoch();
    hostsSub.emitSnapshot({
      self,
      hosts: [makeHost(), makeHost({ serverId: "srv_gpu", registrationId: "reg_2" })],
    });
    await waitForUpdates();
    hostsSub.emitSnapshot({ self, hosts: [makeHost()] });
    flush();
    expect(pool.peerEpoch()).toBeGreaterThan(global);
    expect(pool.peerEpochFor(id)).toBe(epoch);
    expect(routing.getHostContext(id).connected).toBe(true);
    linux.setStatus("disconnected");
    flush();
    expect(pool.onlinePeers()).toHaveLength(1);
    expect([peer.connected(), peer.threadsAuthoritative(), peer.locationsAuthoritative()]).toEqual([
      false,
      false,
      false,
    ]);
    expect(pool.connectedChannels()).toEqual([]);
    expect(snapshot().route).toBeNull();
    expect(snapshot().display?.threads()).toBe(peer.threads());
    expect(() => routed.threads.ref("srv_linux:a")).toThrow("Host is offline.");
    expect(pool.listedChannels()).toEqual([peer]);
    expect(pool.peerEpochFor(id)).toBeGreaterThan(epoch);
    expect(routing.getHostContext(id).connected).toBe(false);
    expect(routing.getClientForThread("srv_linux:a")).toBeNull();
    expect(routing.getRoutedClientForHost(id)).toBeNull();
    expect(routing.getClientForHost(id)).toBeNull();
    linux.setStatus("connected");
    flush();
    expect(peer.generation()).toBeGreaterThan(generation);
    expect(routing.getHostContext(id).connected).toBe(true);
    expect(routing.getClientForHost(id)).toBe(peer.client);
    expect(pool.isPeerOfflineOrPending(id)).toBe(true);
    linux.agentsSub.emitSnapshot({ entries: [] });
    flush();
    linux.workspacesSub.emitSnapshot({ entries: [] });
    flush();
    expect(pool.isPeerOfflineOrPending(id)).toBe(false);
    setConnected(false);
    flush();
    expect(snapshot().route).toBeNull();
    expect(routing.getClientForHost(null)).not.toBeNull();
    expect(() => routed.threads.ref("srv_linux:a")).toThrow("Host is offline.");
    expect(routing.getHostContext(id).connected).toBe(false);
    expect(routing.getClientForHost(id)).toBeNull();
    pool.detach();
    dispose();
  });

  it("forgets removed host epochs and keeps existing readers live across re-registration", async () => {
    const { origin, hostsSub } = makeFakeOrigin();
    const self = { serverId: "srv_mac", label: "Mac" };
    const { pool, dispose } = createRoot((dispose) => ({
      pool: createHostPool({ openChannel: async () => makeFakePeer().routed }),
      dispose,
    }));
    pool.attach(origin);
    const peer = createMemo(() => pool.getChannel("srv_linux"));
    const epoch = createMemo(() => pool.peerEpochFor("srv_linux"));
    for (let i = 0; i < 2; i++) {
      hostsSub.emitSnapshot({ self, hosts: [makeHost()] });
      await waitForUpdates();
      expect(untrack(peer)).not.toBeNull();
      expect(untrack(epoch)).toBe(1);
      hostsSub.emitSnapshot({ self, hosts: [] });
      flush();
      expect(untrack(peer)).toBeNull();
      expect(untrack(epoch)).toBe(0);
    }
    pool.detach();
    dispose();
  });

  it("backs off directory failures without losing peers and pauses failed resource retries offline", async () => {
    vi.useFakeTimers();
    const { origin, hostsSub } = makeFakeOrigin();
    const observe = vi.spyOn(origin.api.hosts, "observe").mockImplementationOnce(() => {
      throw new Error("busy");
    });
    const peer = makeFakePeer();
    const workspaces = vi.spyOn(peer.routed.daemon, "observeWorkspaces");
    const { pool, dispose } = createRoot((dispose) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      dispose,
    }));
    flush();
    try {
      pool.attach(origin);
      flush();
      expect(pool.loaded()).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      hostsSub.emitError(new Error("again"));
      await vi.advanceTimersByTimeAsync(1999);
      expect(observe).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(observe).toHaveBeenCalledTimes(3);
      const self = { serverId: "srv_mac", label: "Mac" };
      hostsSub.emitSnapshot({ self, hosts: [makeHost()] });
      await vi.advanceTimersByTimeAsync(0);
      const channel = pool.getChannel("srv_linux")!;
      peer.workspacesSub.emitError(new Error("lost"));
      flush();
      expect([channel.locationsSettled(), channel.locationsAuthoritative()]).toEqual([true, false]);
      peer.setStatus("disconnected");
      await vi.advanceTimersByTimeAsync(30000);
      expect(workspaces).toHaveBeenCalledOnce();
      peer.setStatus("connected");
      peer.workspacesSub.emitSnapshot({ entries: [] });
      flush();
      expect(channel.locationsAuthoritative()).toBe(true);
      hostsSub.emitError(new Error("timeout"));
      await vi.advanceTimersByTimeAsync(1000);
      expect(pool.getChannel("srv_linux")).toBe(channel);
      hostsSub.emitUpdate({ type: "hosts.changed", payload: { directory: { self, hosts: [] } } });
      flush();
      expect(pool.getChannel("srv_linux")).toBeNull();
      hostsSub.emitError(new Error("timeout"));
      pool.detach();
      await vi.advanceTimersByTimeAsync(60000);
      expect(observe).toHaveBeenCalledTimes(4);
    } finally {
      pool.detach();
      dispose();
      vi.useRealTimers();
    }
  });

  it("keeps routed subscriptions when the directory comes back unchanged", async () => {
    const peer = makeFakePeer();
    const { origin, hostsSub } = makeFakeOrigin();
    const directory = () => ({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    const release = vi.fn();
    const subscribe = vi.fn(() => ({ ready: Promise.resolve(), release }));
    const primary = { subscribeHarnessSubagents: subscribe } as unknown as RenDaemonClient;
    let opened = 0;
    const { pool, cleanup } = createRoot((cleanup) => {
      const pool = createHostPool({ openChannel: async () => peer.routed });
      const routing = createHostRouting({
        hostPool: pool,
        connection: () => null,
        connected: () => true,
        primaryContext: vi.fn(),
      });
      const routed = routing.createRoutedClient(primary);
      createEffect(pool.connectedChannels, (channels) => {
        if (!channels.length) return undefined;
        routed.threads.ref("srv_linux:a");
        const sub = routed.subscribeHarnessSubagents(vi.fn(), vi.fn());
        opened++;
        return sub.release;
      });
      return { pool, cleanup };
    });
    pool.attach(origin);
    hostsSub.emitSnapshot(directory());
    await waitForUpdates();
    expect([opened, subscribe.mock.calls.length]).toEqual([1, 1]);
    hostsSub.emitSnapshot(directory());
    flush();
    expect([opened, release.mock.calls.length]).toEqual([1, 0]);
    pool.detach();
    cleanup();
  });

  it("does not track peer connectivity inside routed client calls when a peer disconnects", async () => {
    const peer = makeFakePeer();
    const setupSub = makeFakeSub<unknown>();
    Object.assign(peer.routed.daemon, { observeWorkspaceSetup: vi.fn(() => setupSub.sub) });
    const { origin, hostsSub } = makeFakeOrigin();
    const primary = {} as RenDaemonClient;
    let runs = 0;
    const { pool, setWorktreeId, cleanup } = createRoot((cleanup) => {
      const [worktreeId, setWorktreeId] = createSignal<string | null>(null);
      const pool = createHostPool({ openChannel: async () => peer.routed });
      const routing = createHostRouting({
        hostPool: pool,
        connection: () => null,
        connected: () => true,
        primaryContext: vi.fn(),
      });
      const routed = routing.createRoutedClient(primary);
      createEffect(worktreeId, (id) => {
        if (!id) return undefined;
        runs++;
        routed.threads.ref("srv_linux:a");
        return routed.observeWorktreeSetup(id, () => {});
      });
      return { pool, setWorktreeId, cleanup };
    });
    flush();
    try {
      pool.attach(origin);
      hostsSub.emitSnapshot({
        self: { serverId: "srv_mac", label: "Mac Studio" },
        hosts: [makeHost()],
      });
      await waitForUpdates();
      setWorktreeId("srv_linux:w1");
      flush();
      expect(runs).toBe(1);
      expect(() => peer.setStatus("disconnected")).not.toThrow();
      expect(runs).toBe(1);
    } finally {
      pool.detach();
      cleanup();
    }
  });

  it("routes sidebar snapshots through the peer admin and drops the client when offline", async () => {
    const peer = makeFakePeer();
    const plugin = fakePluginClient();
    Object.assign(peer.routed.daemon, { observePluginRpc: plugin.client.observePluginRpc });
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    flush();
    const routing = createHostRouting({
      hostPool: pool,
      connection: () => null,
      connected: () => true,
      primaryContext: vi.fn(),
    });
    pool.attach(origin);
    const self = { serverId: "srv_mac", label: "Mac Studio" };
    hostsSub.emitSnapshot({ self, hosts: [makeHost()] });
    await waitForUpdates();
    const admin = routing.getHostContext("srv_linux").client!.admin;
    const onEvent = vi.fn();
    const unsubscribe = subscribePlugin(admin, SIDEBAR_PLUGIN_ID, { onEvent });
    plugin.push({ rev: 2, defaultProjectId: "linux" });
    flush();
    expect(onEvent).toHaveBeenCalledWith({ rev: 2, defaultProjectId: "linux" });
    unsubscribe();
    hostsSub.emitSnapshot({ self, hosts: [makeHost({ status: "offline" })] });
    flush();
    expect(routing.getHostContext("srv_linux").client).toBeNull();
    pool.detach();
    cleanup();
  });

  it("shows what a plugin on a connected host reports", async () => {
    dismissActionFailure();
    const peer = makeFakePeer();
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    await waitForUpdates();
    const sub = peer.events.find(({ event }) => event === "plugin.notification")!;
    sub.emitUpdate({
      type: "plugin.notification",
      payload: { title: "Setup failed", body: "ws-1: exit code 1" },
    });
    flush();
    expect(actionFailure()).toBe("Setup failed. ws-1: exit code 1");
    dismissActionFailure();
    pool.detach();
    await waitForUpdates();
    expect(sub.release).toHaveBeenCalledOnce();
    cleanup();
  });

  it("renews a failed subscription only when its own host reconnects, leaving every other one open", async () => {
    const gpu = makeFakePeer();
    const linux = makeFakePeer();
    const work: { fail: () => void; release: () => void }[] = [];
    vi.mocked(gpu.routed.api.agents.ref).mockReturnValue({
      backgroundWork: {
        subscribe: (_listener: unknown, { onError }: { onError: (err: unknown) => void }) => {
          const release = vi.fn();
          work.push({ fail: () => onError(new Error("timed out")), release });
          return release;
        },
      },
    } as never);
    const { origin, hostsSub } = makeFakeOrigin();
    const primaryRelease = vi.fn();
    const primarySubscribe = vi.fn(() => ({ ready: Promise.resolve(), release: primaryRelease }));
    const primary = { subscribeHarnessSubagents: primarySubscribe } as unknown as RenDaemonClient;
    const { pool, routed, cleanup } = createRoot((cleanup) => {
      const pool = createHostPool({
        openChannel: async (_origin, serverId) => (serverId === "srv_gpu" ? gpu : linux).routed,
      });
      const routing = createHostRouting({
        hostPool: pool,
        connection: () => null,
        connected: () => true,
        primaryContext: vi.fn(),
      });
      return { pool, routed: routing.createRoutedClient(primary), cleanup };
    });
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost(), makeHost({ registrationId: "reg_2", serverId: "srv_gpu", label: "GPU" })],
    });
    await waitForUpdates();
    const lifecycle = { onRestored: vi.fn(), onFailed: vi.fn() };
    const usageRestored = vi.fn();
    const usageChanged = vi.fn();
    const subagents = routed.subscribeHarnessSubagents(vi.fn(), vi.fn(), lifecycle);
    const stopUsage = pool
      .getChannel("srv_gpu")!
      .client.subscribeUsageReportChanges(usageChanged, usageRestored);
    const stopWork = routed.subscribeBackgroundWork("srv_gpu:a", vi.fn());
    const opened = (peer: typeof gpu, event: string) =>
      peer.events.filter((sub) => sub.event === event);
    const counts = () => [
      opened(gpu, "agent.provider_subagents.update").length,
      opened(gpu, "status.usage_report_changed").length,
      work.length,
      opened(linux, "agent.provider_subagents.update").length,
      primarySubscribe.mock.calls.length,
    ];
    const reconnect = (peer: typeof gpu) => {
      peer.setStatus("disconnected");
      peer.setStatus("connected");
    };
    await waitForUpdates();
    reconnect(gpu);
    flush();
    await waitForUpdates();
    expect(counts()).toEqual([1, 1, 1, 1, 1]);

    must(opened(gpu, "agent.provider_subagents.update")[0]).emitError(new Error("timed out"));
    must(opened(gpu, "status.usage_report_changed")[0]).emitError(new Error("timed out"));
    must(work[0]).fail();
    expect(lifecycle.onFailed.mock.calls).toEqual([["srv_gpu"]]);
    reconnect(linux);
    flush();
    await waitForUpdates();
    expect(counts()).toEqual([1, 1, 1, 1, 1]);
    reconnect(gpu);
    flush();
    await waitForUpdates();
    expect(counts()).toEqual([2, 2, 2, 1, 1]);
    expect(must(work[0]).release).toHaveBeenCalledOnce();
    const restoredGpuSub = must(opened(gpu, "agent.provider_subagents.update")[1]);
    expect(restoredGpuSub.sub).toBe(must(opened(gpu, "status.usage_report_changed")[1]).sub);
    restoredGpuSub.emitSnapshot({});
    flush();
    must(opened(gpu, "status.usage_report_changed")[1]).emitUpdate({
      type: "status",
      payload: {
        status: "other_status",
        report: { id: "r1", report: { status: "available", windows: [] } },
      },
    });
    must(opened(gpu, "status.usage_report_changed")[1]).emitUpdate({
      type: "status",
      payload: {
        status: "usage_report_changed",
        report: null,
      },
    });
    expect(usageChanged).not.toHaveBeenCalled();
    const validReport = {
      id: "r1",
      account: {},
      fetchedAt: "2026-12-25T00:00:00.000Z",
      sourceId: "claude",
      sourceLabel: "Claude",
      report: { status: "available", windows: [] },
    };
    must(opened(gpu, "status.usage_report_changed")[1]).emitUpdate({
      type: "status",
      payload: { status: "usage_report_changed", report: validReport },
    });
    expect(usageChanged).toHaveBeenCalledExactlyOnceWith(validReport);
    expect([lifecycle.onRestored.mock.calls, usageRestored.mock.calls.length]).toEqual([
      [["srv_gpu"]],
      1,
    ]);
    reconnect(gpu);
    flush();
    expect(counts()).toEqual([2, 2, 2, 1, 1]);
    expect(
      [primaryRelease, must(opened(linux, "agent.provider_subagents.update")[0]).release].map(
        (fn) => fn.mock.calls.length,
      ),
    ).toEqual([0, 0]);

    must(opened(gpu, "agent.provider_subagents.update")[1]).emitError(new Error("timed out"));
    subagents.release();
    stopUsage();
    stopWork();
    reconnect(gpu);
    flush();
    expect(counts()).toEqual([2, 2, 2, 1, 1]);
    pool.detach();
    cleanup();
  });

  it("keeps disabled peers manageable and only shows host chrome while remote work remains", async () => {
    const { pool, cleanup, remote, setRemote } = createRoot((cleanup) => {
      const [remote, setRemote] = createSignal(true);
      return { pool: createHostPool(), cleanup, remote, setRemote };
    });
    flush();
    const { origin, hostsSub } = makeFakeOrigin();
    pool.attach(origin);
    const self = { serverId: "srv_mac", label: "Mac" };
    const disabled = makeHost({ enabled: false, status: "disabled" });
    hostsSub.emitSnapshot({ self, hosts: [makeHost({ status: "offline" })] });
    await waitForUpdates();
    expect(pool.multiHostActive()).toBe(true);
    hostsSub.emitSnapshot({ self, hosts: [disabled] });
    await waitForUpdates();
    expect(pool.multiHostActive()).toBe(false);
    expect(poolHostOptions(pool, null, true)?.[1]).toMatchObject({
      value: disabled.serverId,
      disabled: true,
    });
    pool.setRemoteTerminals(remote);
    flush();
    expect(pool.multiHostActive()).toBe(true);
    setRemote(false);
    flush();
    expect(pool.multiHostActive()).toBe(false);
    pool.detach();
    cleanup();
  });

  it("stays invisible when empty, keeps primaryHost on stream failure, and classifies pending peers", async () => {
    const openChannel = vi.fn();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel }),
      cleanup,
    }));
    flush();
    const { origin, hostsSub } = makeFakeOrigin();
    pool.attach(origin);
    hostsSub.emitSnapshot({ self: { serverId: "srv_mac", label: "Mac Studio" }, hosts: [] });
    await waitForUpdates();
    expect([pool.loaded(), pool.multiHostActive(), openChannel.mock.calls.length]).toEqual([
      true,
      false,
      0,
    ]);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [
        makeHost({ serverId: "srv_off", status: "offline" }),
        makeHost({ serverId: "srv_dis", status: "disabled", enabled: false }),
      ],
    });
    await waitForUpdates();
    expect([
      pool.isPeerOfflineOrPending("srv_off"),
      pool.isPeerOfflineOrPending("srv_dis"),
      pool.isPeerOfflineOrPending("srv_gone"),
    ]).toEqual([true, false, false]);
    hostsSub.emitError(new Error("boom"));
    await waitForUpdates();
    expect(pool.primaryHost()).toEqual({ serverId: "srv_mac", label: "Mac Studio" });
    pool.detach();
    cleanup();
  });

  it("acquires peer channels lazily, pushes live project updates, recovers failed project subs, and tears down cleanly", async () => {
    const peer = makeFakePeer();
    const openChannel = vi.fn(async () => peer.routed);
    const listed: string[] = [];
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({
        openChannel,
        onPeerThreadsListed: (serverId, threads) =>
          listed.push(`${serverId}:${threads.map((a) => a.id).join(",")}`),
      }),
      cleanup,
    }));
    flush();
    const { origin, hostsSub } = makeFakeOrigin();
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    await waitForUpdates();
    const ch = pool.getChannel("srv_linux")!;
    const agent = { id: "p1", status: "idle", updatedAt: "2026-12-18T10:00:00.000Z" } as RenAgent;
    peer.agentsSub.emitSnapshot({ entries: [{ agent }] });
    flush();
    peer.agentsSub.emitUpdate({ type: "agent_update", payload: { kind: "upsert", agent } });
    flush();
    expect(listed).toEqual(["srv_linux:p1"]);
    const lab = {
      projectId: "p_lab",
      projectDisplayName: "lab",
      projectRootPath: "/lab",
      projectKind: "git",
    } as RenProject;
    peer.pushProject({ kind: "upsert", project: lab });
    flush();
    expect(ch.projects().map((p) => p.projectId)).toEqual(["p_lab"]);
    must(peer.projectSubs[0]).emitError(new Error("timeout"));
    expect(must(peer.projectSubs[0]).release).toHaveBeenCalledOnce();
    peer.setStatus("disconnected");
    peer.setStatus("connected");
    await waitForUpdates();
    expect([peer.projectSubs.length, peer.listProjects.mock.calls.length]).toEqual([2, 2]);

    hostsSub.emitUpdate({
      type: "hosts.changed",
      payload: {
        subscriptionId: "sub_1",
        directory: {
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost({ status: "offline" })],
        },
      },
    });
    await waitForUpdates();
    expect([
      pool.getChannel("srv_linux"),
      peer.dispose.mock.calls.length,
      peer.statusListeners.size,
    ]).toEqual([null, 1, 0]);
    pool.detach();
    cleanup();
  });

  it("lists a peer once its threads and locations are in, and holds them through a short drop", async () => {
    vi.useFakeTimers();
    try {
      const peers = [makeFakePeer(), makeFakePeer(), makeFakePeer()];
      let opened = 0;
      const openChannel = vi.fn(async () => must(peers[opened++]).routed);
      const { pool, cleanup } = createRoot((cleanup) => ({
        pool: createHostPool({ openChannel, retryDelayMs: 100 }),
        cleanup,
      }));
      flush();
      const { origin, hostsSub } = makeFakeOrigin();
      pool.attach(origin);
      const setHost = async (patch: Partial<HostSummary>) => {
        hostsSub.emitSnapshot({
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost(patch)],
        });
        await vi.advanceTimersByTimeAsync(0);
      };
      const load = (i: number, title: string) => {
        must(peers[i]).agentsSub.emitSnapshot({
          entries: [
            {
              agent: {
                id: "p1",
                title,
                status: "idle",
                updatedAt: "2026-12-18T10:00:00.000Z",
              } as RenAgent,
            },
          ],
        });
        flush();
        const early = pool.listedChannels().map((peer) => must(peer.threads()[0]).title);
        must(peers[i]).workspacesSub.emitSnapshot({ entries: [{ id: "ws1" } as RenWorkspace] });
        flush();
        return early;
      };
      const listed = () =>
        pool
          .listedChannels()
          .map((peer) => [must(peer.threads()[0]).title, peer.locations().length]);

      const snapshot = () => pool.peerSnapshot("srv_linux");
      expect(snapshot().waitForNavigation).toBe(true);
      await setHost({});
      expect(snapshot()).toMatchObject({ display: null, listsSettled: false, generation: 1 });
      expect(load(0, "first")).toEqual([]);
      expect(listed()).toEqual([["first", 1]]);

      const retryAt = Date.now() + 12_000;
      await setHost({ status: "offline", nextRetryAt: new Date(retryAt).toISOString() });
      expect(snapshot()).toMatchObject({
        route: null,
        retryAt,
        protectSelection: true,
        waitForNavigation: false,
      });
      expect(snapshot().display?.threads()[0]?.title).toBe("first");
      expect(pool.listedChannels()[0]?.connected()).toBe(false);
      expect([pool.getChannel("srv_linux"), listed(), pool.isPeerExpected("srv_linux")]).toEqual([
        null,
        [["first", 1]],
        true,
      ]);
      openChannel.mockRejectedValueOnce(new Error("route failed"));
      await setHost({ status: "online" });
      expect(snapshot()).toMatchObject({ route: null, retryAt: Date.now() + 100 });
      expect(listed()).toEqual([["first", 1]]);
      await vi.advanceTimersByTimeAsync(100);
      expect(snapshot().route?.connected()).toBe(true);
      expect(listed()).toEqual([["first", 1]]);
      expect(load(1, "second")).toEqual(["first"]);
      expect(listed()).toEqual([["second", 1]]);
      await vi.advanceTimersByTimeAsync(PEER_GRACE_MS);
      expect(listed()).toEqual([["second", 1]]);

      await setHost({ status: "offline" });
      await vi.advanceTimersByTimeAsync(PEER_GRACE_MS);
      expect([listed(), pool.isPeerExpected("srv_linux")]).toEqual([[], false]);

      await setHost({ status: "online" });
      load(2, "third");
      await setHost({ status: "disabled", enabled: false });
      expect(snapshot()).toMatchObject({ route: null, display: null, protectSelection: false });
      expect(listed()).toEqual([]);
      pool.detach();
      cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts handshake when peer disables mid-flight and retries flaky peers without bumping peerEpoch until open", async () => {
    let resolveOpen!: (ch: RoutedHostChannel) => void;
    let aborted = false;
    const late = makeFakePeer();
    const abortPool = createHostPool({
      openChannel: (_o, _id, signal) =>
        new Promise((res) => {
          signal.addEventListener("abort", () => (aborted = true));
          resolveOpen = res;
        }),
    });
    const aOrig = makeFakeOrigin();
    abortPool.attach(aOrig.origin);
    flush();
    aOrig.hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    flush();
    aOrig.hostsSub.emitUpdate({
      type: "hosts.changed",
      payload: {
        subscriptionId: "sub_1",
        directory: {
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost({ status: "disabled", enabled: false })],
        },
      },
    });
    flush();
    resolveOpen(late.routed);
    await waitForUpdates();
    expect([aborted, abortPool.getChannel("srv_linux"), late.dispose.mock.calls.length]).toEqual([
      true,
      null,
      1,
    ]);
    abortPool.detach();
    flush();

    vi.useFakeTimers();
    try {
      const peer = makeFakePeer();
      let attempts = 0;
      const { pool, cleanup } = createRoot((cleanup) => ({
        pool: createHostPool({
          openChannel: vi.fn(async () => {
            if (++attempts < 4) throw new Error("refused");
            return peer.routed;
          }),
          retryDelayMs: 10,
        }),
        cleanup,
      }));
      flush();
      const orig = makeFakeOrigin();
      pool.attach(orig.origin);
      orig.hostsSub.emitSnapshot({
        self: { serverId: "srv_mac", label: "Mac Studio" },
        hosts: [makeHost()],
      });
      flush();
      const before = pool.peerEpoch();
      const tracked = createMemo(() => pool.getChannel("srv_linux"));
      const firstAttempt = Date.now();
      await vi.advanceTimersByTimeAsync(35);
      expect(pool.peerSnapshot("srv_linux")).toMatchObject({
        retryAt: firstAttempt + 70,
        route: null,
        waitForNavigation: false,
        protectSelection: true,
      });
      expect([untrack(tracked), pool.peerEpoch()]).toEqual([null, before]);
      await vi.advanceTimersByTimeAsync(100);
      expect([untrack(tracked) !== null, pool.peerEpoch(), pool.peerEpochFor("srv_mac")]).toEqual([
        true,
        before + 1,
        0,
      ]);
      pool.detach();
      cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it("formats offline notices with countdowns", () => {
    const now = Date.parse("2026-12-18T10:00:00.000Z");
    const retrying = makeHost({ status: "offline", nextRetryAt: "2026-12-18T10:00:12.000Z" });
    expect(formatOfflineHostNotice("GPU", retrying, now)).toBe("GPU is offline, retrying in 12s");
    expect(formatOfflineHostNotice("GPU", makeHost({ status: "connecting" }), now)).toBe(
      "Connecting to GPU…",
    );
    expect([
      hasPendingRetryCountdown([retrying], now),
      hasPendingRetryCountdown([makeHost({ status: "offline" })], now),
    ]).toEqual([true, false]);
  });

  it("leaves primary identity unresolved until the directory reports it", () => {
    const pool = createHostPool();
    expect(pool.hostInfoFor(null)).toMatchObject({ isPrimary: true, hostId: null });
    const { origin, hostsSub } = makeFakeOrigin();
    pool.attach(origin);
    hostsSub.emitSnapshot({ self: { serverId: "srv_mac", label: "Mac" }, hosts: [] });
    flush();
    expect(pool.hostInfoFor(null)).toMatchObject({ isPrimary: true, hostId: "srv_mac" });
    pool.detach();
  });

  it("memoizes hostById and listedChannels references until inputs change", async () => {
    const peer = makeFakePeer();
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    await waitForUpdates();

    const mapA = pool.hostById();
    expect(pool.hostById()).toBe(mapA);
    expect(mapA.get(asHostId("srv_linux"))?.label).toBe("Linux Box");

    const emptyListed = pool.listedChannels();
    expect(pool.listedChannels()).toBe(emptyListed);
    expect(emptyListed).toEqual([]);

    peer.agentsSub.emitSnapshot({ entries: [] });
    flush();
    peer.workspacesSub.emitSnapshot({ entries: [] });
    flush();
    const loadedListed = pool.listedChannels();
    expect(loadedListed).not.toBe(emptyListed);
    expect(pool.listedChannels()).toBe(loadedListed);
    expect(loadedListed).toHaveLength(1);

    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost({ label: "Linux Renamed" })],
    });
    flush();
    const mapB = pool.hostById();
    expect(mapB).not.toBe(mapA);
    expect(pool.hostById()).toBe(mapB);
    expect(mapB.get(asHostId("srv_linux"))?.label).toBe("Linux Renamed");
    expect(pool.listedChannels()).toBe(loadedListed);

    pool.detach();
    cleanup();
  });

  it("retries a peer HostConfigStore refresh after disconnecting during its first read", async () => {
    const peer = makeFakePeer();
    let rejectFirst!: (err: Error) => void;
    let calls = 0;
    peer.routed.api.config.get = vi.fn(() => {
      calls++;
      if (calls === 1) {
        return new Promise((_, reject) => {
          rejectFirst = reject;
        });
      }
      return Promise.resolve({
        config: { ren: { mainCheckoutAutoUpdate: { enabled: false } } },
      });
    }) as unknown as RenApi["config"]["get"];
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    await waitForUpdates();

    const channel = pool.getChannel("srv_linux")!;
    const configStore = getHostConfigStore(channel.client);
    const firstRead = configStore.refresh().catch(() => {});

    peer.setStatus("disconnected");
    flush();
    rejectFirst(new Error("Connection lost"));
    await firstRead;
    expect([configStore.config(), configStore.error()]).toEqual([null, null]);

    peer.setStatus("connected");
    await waitForUpdates();
    expect(configStore.config()?.ren.mainCheckoutAutoUpdate.enabled).toBe(false);

    const configSub = peer.events.find((e) => e.event === "status.daemon_config_changed");
    expect(configSub).toBeDefined();
    configSub!.emitUpdate({
      type: "status",
      payload: {
        status: "daemon_config_changed",
        config: { ren: { mainCheckoutAutoUpdate: { enabled: true } } },
      },
    });
    flush();
    expect(configStore.config()?.ren.mainCheckoutAutoUpdate.enabled).toBe(true);

    pool.detach();
    cleanup();
  });

  it("commits initial peer config before slow projects.list finishes and refreshes config on reconnect", async () => {
    const peer = makeFakePeer();
    let resolveProjects!: (res: { projects: RenProject[] }) => void;
    peer.listProjects.mockImplementationOnce(
      () => new Promise((resolve) => (resolveProjects = resolve)),
    );
    let configCalls = 0;
    peer.routed.api.config.get = vi.fn(async () => {
      configCalls++;
      return {
        config: {
          agentProfiles: [
            { id: `p${configCalls}`, name: `Profile ${configCalls}`, provider: "codex" },
          ],
        },
      };
    }) as unknown as RenApi["config"]["get"];
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost()],
    });
    await waitForUpdates();

    const channel = pool.getChannel("srv_linux")!;
    expect([channel.profiles.loaded(), channel.profiles.list().map((p) => p.id)]).toEqual([
      true,
      ["p1"],
    ]);

    peer.setStatus("disconnected");
    flush();
    expect(channel.profiles.loaded()).toBe(false);
    peer.setStatus("connected");
    await waitForUpdates();

    expect([
      configCalls,
      channel.profiles.loaded(),
      channel.profiles.list().map((p) => p.id),
    ]).toEqual([2, true, ["p2"]]);
    resolveProjects({ projects: [] });
    await waitForUpdates();
    pool.detach();
    cleanup();
  });

  it("keeps a failed peer catalog unverified, shares its automatic retry and drops old generation replies", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const peer = makeFakePeer();
    peer.listProjects.mockRejectedValueOnce(new Error("unavailable"));
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    pool.attach(origin);
    hostsSub.emitSnapshot({ self: { serverId: "srv_mac", label: "Mac" }, hosts: [makeHost()] });
    await vi.advanceTimersByTimeAsync(0);
    peer.workspacesSub.emitSnapshot({ entries: [] });
    flush();
    peer.agentsSub.emitSnapshot({ entries: [] });
    flush();
    const channel = pool.getChannel("srv_linux")!;
    expect(channel.catalogLoaded()).toBe(false);
    expect(channel.projectsFailed()).toBe(true);
    const pending = Promise.withResolvers<{ projects: RenProject[] }>();
    peer.listProjects.mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(1000);
    expect(peer.listProjects).toHaveBeenCalledTimes(2);
    expect(channel.catalogLoaded()).toBe(false);
    expect(channel.projectsFailed()).toBe(true);
    channel.client.projects.refreshProjects();
    expect(peer.listProjects).toHaveBeenCalledTimes(2);
    const alpha = { projectId: "alpha" } as RenProject;
    peer.pushProject({ kind: "upsert", project: alpha });
    pending.resolve({ projects: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(channel.catalogLoaded()).toBe(true);
    expect(channel.projects()).toEqual([alpha]);
    const old = Promise.withResolvers<{ projects: RenProject[] }>();
    peer.listProjects.mockReturnValueOnce(old.promise);
    channel.client.projects.refreshProjects();
    peer.setStatus("disconnected");
    peer.setStatus("connected");
    await vi.advanceTimersByTimeAsync(0);
    old.resolve({ projects: [alpha] });
    await vi.advanceTimersByTimeAsync(0);
    expect(channel.projects()).toEqual([]);
    pool.detach();
    cleanup();
  });

  it("holds peer catalogLoaded false across incremental project updates until projects.list resolves", async () => {
    const peer = makeFakePeer();
    let resolveList!: (res: { projects: RenProject[] }) => void;
    peer.listProjects.mockImplementationOnce(
      () => new Promise((resolve) => (resolveList = resolve)),
    );
    const { origin, hostsSub } = makeFakeOrigin();
    const { pool, cleanup } = createRoot((cleanup) => ({
      pool: createHostPool({ openChannel: async () => peer.routed }),
      cleanup,
    }));
    flush();
    const routing = createHostRouting({
      hostPool: pool,
      connection: () => null,
      connected: () => true,
      primaryContext: () => ({
        projects: [],
        locations: [],
        profiles: {
          list: () => [],
          loaded: () => true,
          refresh: async () => {},
          set: () => {},
          upsert: () => {},
          remove: () => {},
        } as never,
        alternateAccounts: [],
      }),
    });
    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [makeHost({ registrationId: "reg_2", serverId: "srv_gpu", label: "GPU" })],
    });
    await waitForUpdates();

    peer.workspacesSub.emitSnapshot({ entries: [] });
    flush();
    peer.agentsSub.emitSnapshot({ entries: [] });
    await waitForUpdates();
    expect(routing.getHostContext("srv_gpu").loaded).toBe(false);

    const alpha = {
      projectId: "alpha",
      projectDisplayName: "alpha",
      projectRootPath: "/srv/alpha",
      projectKind: "non_git",
    } as RenProject;
    const beta = {
      projectId: "beta",
      projectDisplayName: "beta",
      projectRootPath: "/srv/beta",
      projectKind: "non_git",
    } as RenProject;
    peer.pushProject({ kind: "upsert", project: alpha });
    await waitForUpdates();
    const pendingCtx = routing.getHostContext("srv_gpu");
    expect(pendingCtx.projects.map((p) => p.projectId)).toEqual(["alpha"]);
    expect(pendingCtx.loaded).toBe(false);

    peer.pushProject({ kind: "remove", projectId: beta.projectId });
    flush();
    resolveList({ projects: [beta] });
    await waitForUpdates();
    const ctx = routing.getHostContext("srv_gpu");
    expect(ctx.loaded).toBe(true);
    expect(ctx.projects.map((p) => p.projectId)).toEqual(["alpha"]);

    pool.detach();
    cleanup();
  });

  it("enforces partial hydration gate, grace-window expiry, disabled eviction, and late-open disposal across epochs", async () => {
    vi.useFakeTimers();
    const drain = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    try {
      const peer1 = makeFakePeer();
      const peerLate = makeFakePeer();
      const open1 = Promise.withResolvers<RoutedHostChannel>();
      const openLate = Promise.withResolvers<RoutedHostChannel>();
      let openCount = 0;
      const origin1 = makeFakeOrigin();
      const origin2 = makeFakeOrigin();

      const { pool, cleanup } = createRoot((d) => ({
        pool: createHostPool({
          retryDelayMs: 500,
          openChannel: () => (++openCount === 1 ? open1.promise : openLate.promise),
        }),
        cleanup: d,
      }));
      flush();
      try {
        pool.attach(origin1.origin);
        origin1.hostsSub.emitSnapshot({
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost({ serverId: "srv_alpha", status: "online" })],
        });
        await drain();
        open1.resolve(peer1.routed);
        await drain();
        expect([
          pool.connectedChannels().map((c) => c.hostId),
          pool.listedChannels().map((c) => c.hostId),
        ]).toEqual([["srv_alpha"], []]);

        peer1.agentsSub.emitSnapshot({ entries: [] });
        await drain();
        expect(pool.listedChannels()).toEqual([]);

        peer1.workspacesSub.emitError(new Error("workspaces failed"));
        await drain();
        expect(pool.peerSnapshot("srv_alpha")).toMatchObject({
          listsSettled: true,
          threadsAuthoritative: true,
          locationsAuthoritative: false,
          waitForNavigation: false,
          protectSelection: false,
        });
        expect(pool.listedChannels().map((c) => c.hostId)).toEqual(["srv_alpha"]);

        origin1.hostsSub.emitSnapshot({
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost({ serverId: "srv_alpha", status: "offline" })],
        });
        await drain();
        expect(pool.listedChannels().map((c) => c.hostId)).toEqual(["srv_alpha"]);

        vi.advanceTimersByTime(PEER_GRACE_MS - 1);
        flush();
        expect(pool.listedChannels().map((c) => c.hostId)).toEqual(["srv_alpha"]);
        vi.advanceTimersByTime(1);
        flush();
        expect(pool.listedChannels()).toEqual([]);

        origin1.hostsSub.emitSnapshot({
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost({ serverId: "srv_alpha", status: "online" })],
        });
        await drain();
        pool.detach();
        pool.attach(origin2.origin);
        origin2.hostsSub.emitSnapshot({
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [makeHost({ serverId: "srv_alpha", enabled: false, status: "online" })],
        });
        await drain();

        openLate.resolve(peerLate.routed);
        await drain();
        expect([pool.connectedChannels(), pool.listedChannels()]).toEqual([[], []]);
        expect([peer1.dispose.mock.calls.length, peerLate.dispose.mock.calls.length]).toEqual([
          1, 1,
        ]);
      } finally {
        pool.detach();
        cleanup();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers custom label, then connected peer daemon hostname, then normalized target", async () => {
    const { origin, hostsSub } = makeFakeOrigin();
    const peer = makeFakePeer("build-mini");
    const openChannel = vi.fn(async () => peer.routed);
    const { pool, cleanup } = createRoot((dispose) => ({
      pool: createHostPool({ openChannel }),
      cleanup: dispose,
    }));
    const id = asHostId("srv_linux");
    const unlabeled = makeHost({
      label: null,
      status: "offline",
      targetDescription: "tcp://10.0.0.5:6768",
    });

    pool.attach(origin);
    hostsSub.emitSnapshot({
      self: { serverId: "srv_mac", label: "Mac Studio" },
      hosts: [unlabeled],
    });
    flush();

    expect(pool.hostLabelFor(id)).toBe("10.0.0.5");
    expect(pool.hostRawTargetFor(id)).toBe("tcp://10.0.0.5:6768");
    expect(poolHostOptions(pool, id, true)?.find((o) => o.value === id)?.label).toBe("10.0.0.5");

    hostsSub.emitUpdate({
      type: "hosts.changed",
      payload: {
        directory: {
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [{ ...unlabeled, status: "online" }],
        },
      },
    });
    await waitForUpdates();
    flush();

    expect(pool.hostLabelFor(id)).toBe("build-mini");
    expect(pool.hostRawTargetFor(id)).toBeNull();
    expect(pool.peerSnapshot(id).hostname).toBe("build-mini");
    expect(poolHostOptions(pool, id, true)?.find((o) => o.value === id)?.label).toBe("build-mini");

    hostsSub.emitUpdate({
      type: "hosts.changed",
      payload: {
        directory: {
          self: { serverId: "srv_mac", label: "Mac Studio" },
          hosts: [{ ...unlabeled, status: "online", label: "Custom Box" }],
        },
      },
    });
    flush();

    expect(pool.hostLabelFor(id)).toBe("Custom Box");
    expect(pool.hostRawTargetFor(id)).toBeNull();
    expect(poolHostOptions(pool, id, true)?.find((o) => o.value === id)?.label).toBe("Custom Box");

    pool.detach();
    cleanup();
  });

  it("reports connecting when an enabled online peer loses its route and restores online on recovery", async () => {
    vi.useFakeTimers();
    try {
      const { origin, hostsSub } = makeFakeOrigin();
      const linux = makeFakePeer("linux-box");
      const openChannel = vi.fn(async () => linux.routed);
      const { pool, cleanup } = createRoot((dispose) => ({
        pool: createHostPool({ openChannel, retryDelayMs: 100 }),
        cleanup: dispose,
      }));
      const id = asHostId("srv_linux");
      const selfId = asHostId("srv_mac");
      const now = () => Date.now();
      const self = { serverId: "srv_mac", label: "Mac Studio" };

      pool.attach(origin);
      hostsSub.emitSnapshot({ self, hosts: [makeHost()] });
      await vi.advanceTimersByTimeAsync(0);
      flush();

      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("online");

      linux.setStatus("disconnected");
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("connecting");

      linux.setStatus("connected");
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("online");

      expect(resolveHostStatus(pool, "reconnecting", id, selfId, now).tone).toBe("connecting");
      expect(resolveHostStatus(pool, "reconnecting", null, selfId, now).tone).toBe("connecting");
      expect(resolveHostStatus(pool, "error", null, selfId, now).tone).toBe("offline");

      hostsSub.emitUpdate({
        type: "hosts.changed",
        payload: {
          directory: {
            self,
            hosts: [
              makeHost({
                status: "offline",
                nextRetryAt: new Date(Date.now() + 12_000).toISOString(),
              }),
            ],
          },
        },
      });
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("retrying");

      openChannel.mockRejectedValueOnce(new Error("route failed"));
      hostsSub.emitUpdate({
        type: "hosts.changed",
        payload: { directory: { self, hosts: [makeHost({ status: "online" })] } },
      });
      await vi.advanceTimersByTimeAsync(0);
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("connecting");

      await vi.advanceTimersByTimeAsync(100);
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("online");

      hostsSub.emitUpdate({
        type: "hosts.changed",
        payload: {
          directory: {
            self,
            hosts: [
              makeHost({
                status: "error",
                error: { code: "auth_failed", message: "Authentication rejected." },
              }),
            ],
          },
        },
      });
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now)).toEqual({
        tone: "error",
        label: "Authentication rejected.",
      });

      hostsSub.emitUpdate({
        type: "hosts.changed",
        payload: {
          directory: {
            self,
            hosts: [makeHost({ status: "disabled", enabled: false })],
          },
        },
      });
      flush();
      expect(resolveHostStatus(pool, "connected", id, selfId, now).tone).toBe("disabled");

      const pendingRegId = asRegistrationId("reg_pending");
      hostsSub.emitUpdate({
        type: "hosts.changed",
        payload: {
          directory: {
            self,
            hosts: [
              makeHost({
                registrationId: pendingRegId,
                serverId: null,
                status: "offline",
                nextRetryAt: new Date(Date.now() + 9_000).toISOString(),
              }),
            ],
          },
        },
      });
      flush();
      expect(resolveRegistrationStatus(pool, "connected", pendingRegId, selfId, now)).toEqual({
        tone: "retrying",
        label: "Retrying in 9s",
      });

      pool.detach();
      cleanup();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createRoutedRenDaemonClient", () => {
  it("routes prefixed keys with raw IDs and resolves combined subagent readiness safely", async () => {
    const primarySend = vi.fn(async () => ({}));
    const peerSend = vi.fn(async () => ({}));
    const peerPrompts = vi.fn();
    const peerFetch = vi.fn(async (id: string) => ({ id, workspaceId: "ws9" }) as RenAgent);
    let resolvePeerReady!: () => void;
    const primary = {
      sendMessage: primarySend,
      listRunningHarnessSubagents: async () => new Map([["same", new Set(["local"])]]),
      subscribeHarnessSubagents: vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() })),
    } as unknown as RenDaemonClient;
    const peer = {
      sendMessage: peerSend,
      listRunningHarnessSubagents: async () => new Map([["same", new Set(["remote"])]]),
      fetchThread: peerFetch,
      fetchThreadPrompts: peerPrompts,
      subscribeHarnessSubagents: vi.fn(() => ({
        ready: new Promise<void>((r) => (resolvePeerReady = r)),
        release: vi.fn(),
      })),
    } as unknown as RenDaemonClient;
    const routed = createHostRouting({
      hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("srv_gpu", peer)] }),
      connection: () => null,
      connected: () => true,
      primaryContext: vi.fn(),
    }).createRoutedClient(primary);

    expect(await routed.listRunningHarnessSubagents()).toEqual(
      new Map([
        ["same", new Set(["local"])],
        ["srv_gpu:same", new Set(["remote"])],
      ]),
    );
    await routed.sendMessage("local_1", "hello");
    await routed.sendMessage("srv_gpu:remote_2", "run");
    await routed.fetchThreadPrompts({ threadId: "srv_gpu:remote_2", beforeSeq: 10 });
    expect(peerPrompts).toHaveBeenCalledWith({ threadId: "remote_2", beforeSeq: 10 });
    const fetched = await routed.fetchThread("srv_gpu:remote_2");
    expect([primarySend.mock.calls[0], peerSend.mock.calls[0]]).toEqual([
      ["local_1", "hello"],
      ["remote_2", "run"],
    ]);
    expect([fetched?.id, fetched?.workspaceId]).toEqual(["srv_gpu:remote_2", "srv_gpu:ws9"]);

    const sub = routed.subscribeHarnessSubagents(vi.fn(), vi.fn());
    let settled = false;
    void sub.ready.then(() => (settled = true));
    await waitForUpdates();
    expect(settled).toBe(false);
    resolvePeerReady();
    await waitForUpdates();
    expect(settled).toBe(true);
    sub.release();
  });
});
