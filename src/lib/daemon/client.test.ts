import type { RenAgent, RenAgentHandle, RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createRenDaemonClient,
  hostHomeDir,
  type RenDaemonClient,
  type RenThreadHandle,
  type RoutedRenDaemonClient,
} from "./client";
import {
  observeWorktreeSetup,
  subscribeBackgroundWorkForDaemon,
  subscribeRenewedEvent,
  subscribeScopedEvent,
  toHarnessSubagentInfo,
} from "./clientSubscriptions";
import { subscribePlugin, type PluginRpcClient } from "./pluginSubscription";
import { createTranslator } from "../i18n/messages.ts";
import { setLocale, t } from "../i18n/runtime";
import { createHostRouting } from "./hostRouting";
import type { ProjectsHost } from "./projects";
import { fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import { must } from "../../test/assert";

function makeFullSdkHandle() {
  const timeline = { refetch: vi.fn(), subscribe: vi.fn() };
  const queue = { list: vi.fn(), withdraw: vi.fn(), promote: vi.fn(), subscribe: vi.fn() };
  const backgroundWork = { stop: vi.fn(), list: vi.fn(), subscribe: vi.fn() };
  const setOptions = vi.fn(async () => {});
  const reload = vi.fn(async () => null);
  const send = vi.fn(async () => {});
  const full = {
    id: "t1",
    timeline,
    queue,
    backgroundWork,
    setOptions,
    reload,
    send,
  } as unknown as RenAgentHandle;
  return { full, timeline, queue, backgroundWork, setOptions, reload, send };
}

function makeClientWithRef(ref: RenApi["agents"]["ref"]): RenDaemonClient {
  return createRenDaemonClient({
    daemon: {} as unknown as DaemonClient,
    api: {
      config: {} as RenApi["config"],
      agents: { ref },
      providers: {} as RenApi["providers"],
    } as unknown as RenApi,
    projectsHost: {} as ProjectsHost,
    confirmLocalThread: vi.fn(async () => {}),
    mergeLocalOptions: vi.fn(() => ({ options: {} })),
    upsertLocalThread: vi.fn(),
  });
}

describe("RenThreadHandle narrowing", () => {
  it("exposes only timeline, queue, and backgroundWork at runtime on createRenDaemonClient", () => {
    const sdk = makeFullSdkHandle();
    const ref = vi.fn(() => sdk.full);
    const client = makeClientWithRef(ref);

    const handle = client.threads.ref("t1");

    expect(ref).toHaveBeenCalledExactlyOnceWith("t1");
    expect(handle.timeline).toBe(sdk.timeline);
    expect(handle.queue).toBe(sdk.queue);
    expect(handle.backgroundWork).toBe(sdk.backgroundWork);
    expect(Object.keys(handle).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in handle).toBe(false);
    expect("reload" in handle).toBe(false);
    expect("send" in handle).toBe(false);
    expect("id" in handle).toBe(false);
    expect((handle as Record<string, unknown>).setOptions).toBeUndefined();
    expect((handle as Record<string, unknown>).reload).toBeUndefined();
  });

  it("preserves multi-host routing, strips unsafe methods on routed handles, and never falls back to primary when offline", () => {
    const primarySdk = makeFullSdkHandle();
    const peerSdk = makeFullSdkHandle();
    const primaryRef = vi.fn(() => primarySdk.full);
    const peerRef = vi.fn(() => peerSdk.full);
    const primary = makeClientWithRef(primaryRef);
    const peer = makeClientWithRef(peerRef);
    const readFile = vi.fn();
    peer.readFile = readFile;
    const changeModel = vi.fn(async () => {});
    const cancelDictation = vi.fn();
    peer.setThreadModel = changeModel;
    primary.cancelDictationStream = cancelDictation;

    let activeRouted: RoutedRenDaemonClient | null = null;
    const routing = createHostRouting({
      hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("srv_gpu", peer)] }),
      connection: () => (activeRouted ? { primaryClient: primary, client: activeRouted } : null),
      connected: () => true,
      primaryContext: () => ({
        projects: [],
        locations: [],
        profiles: fakeProfiles(),
        alternateAccounts: [],
      }),
    });
    const routedRef = routing.createRoutedClient(primary);
    activeRouted = routedRef;
    expect("listHarnessSubagentsBatch" in routedRef).toBe(false);
    expect("listRunningHarnessSubagents" in routedRef).toBe(false);

    const peerThreadClient = routing.getClientForThread("srv_gpu:remote_2");
    expect(peerThreadClient).not.toBeNull();
    expect("listHarnessSubagentsBatch" in peerThreadClient!).toBe(false);
    expect("listRunningHarnessSubagents" in peerThreadClient!).toBe(false);
    const viaThreadClient = peerThreadClient!.threads.ref("srv_gpu:remote_2");
    expect(peerRef).toHaveBeenCalledWith("remote_2");
    expect(viaThreadClient.timeline).toBe(peerSdk.timeline);
    expect(Object.keys(viaThreadClient).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in viaThreadClient).toBe(false);
    expect("reload" in viaThreadClient).toBe(false);

    const localHandle = routedRef.threads.ref("local_1");
    expect(primaryRef).toHaveBeenCalledExactlyOnceWith("local_1");
    expect(localHandle.timeline).toBe(primarySdk.timeline);
    expect(Object.keys(localHandle).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in localHandle).toBe(false);
    expect("reload" in localHandle).toBe(false);

    const remoteHandle = routedRef.threads.ref("srv_gpu:remote_2");
    expect(peerRef).toHaveBeenCalledWith("remote_2");
    expect(remoteHandle.queue).toBe(peerSdk.queue);
    expect(Object.keys(remoteHandle).sort()).toEqual(["backgroundWork", "queue", "timeline"]);
    expect("setOptions" in remoteHandle).toBe(false);
    expect("reload" in remoteHandle).toBe(false);

    const remoteThreadObj = { id: "srv_gpu:remote_3" } as RenAgent;
    const remoteObjHandle = routedRef.threads.ref(remoteThreadObj);
    expect(peerRef).toHaveBeenCalledWith({ id: "remote_3" });
    expect(remoteObjHandle.backgroundWork).toBe(peerSdk.backgroundWork);
    expect("setOptions" in remoteObjHandle).toBe(false);
    expect("reload" in remoteObjHandle).toBe(false);

    expect(routing.getClientForThread("srv_offline:x")).toBeNull();
    expect(() => routedRef.threads.ref("srv_offline:x")).toThrow("Host is offline.");
    expect(primaryRef).toHaveBeenCalledTimes(1);

    void peerThreadClient!.readFile("/work", "notes.txt");
    expect(readFile).toHaveBeenCalledWith("/work", "notes.txt");
    void peerThreadClient!.setThreadModel("srv_gpu:remote_2", "next");
    expect(changeModel).toHaveBeenCalledExactlyOnceWith("remote_2", "next");
    expect(() => routedRef.setThreadModel("srv_offline:x", "next")).toThrow("Host is offline.");
    peerThreadClient!.cancelDictationStream("speech");
    expect(cancelDictation).toHaveBeenCalledExactlyOnceWith("speech");
    expect(peerThreadClient!.threads.ref("local_1").timeline).toBe(primarySdk.timeline);
    expect(peerThreadClient!.threads.ref("srv_mac:local_2").timeline).toBe(primarySdk.timeline);
    expect(primaryRef).toHaveBeenLastCalledWith("local_2");
  });

  it("rejects setOptions and reload at compile time on both direct and routed thread handles", () => {
    const checkRejections = (client: RenDaemonClient, routed: RoutedRenDaemonClient) => {
      const directHandle = client.threads.ref("t1");
      const routedHandle = routed.threads.ref("srv_gpu:t1");

      // @ts-expect-error setOptions is not exposed on RenThreadHandle
      void directHandle.setOptions({ model: "x" });
      // @ts-expect-error reload is not exposed on RenThreadHandle
      void directHandle.reload();
      // @ts-expect-error setOptions is not exposed on routed RenThreadHandle
      void routedHandle.setOptions({ model: "x" });
      // @ts-expect-error reload is not exposed on routed RenThreadHandle
      void routedHandle.reload();

      expectTypeOf<
        Extract<
          keyof RoutedRenDaemonClient,
          "listHarnessSubagentsBatch" | "listRunningHarnessSubagents"
        >
      >().toBeNever();
      expectTypeOf<
        Extract<keyof RenDaemonClient, "listHarnessSubagentsBatch" | "listRunningHarnessSubagents">
      >().toEqualTypeOf<"listHarnessSubagentsBatch" | "listRunningHarnessSubagents">();

      const narrowed: readonly RenThreadHandle[] = [directHandle, routedHandle];
      return [
        narrowed,
        directHandle.timeline,
        directHandle.queue,
        directHandle.backgroundWork,
        routedHandle.timeline,
        routedHandle.queue,
        routedHandle.backgroundWork,
      ];
    };

    expect(typeof checkRejections).toBe("function");
  });
});

describe("providers.subscribe renewal", () => {
  const flushEvents = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };

  it("renews on error and fires onRestored on reconnect snapshots without duplicating initial connect", async () => {
    type EventObserver = {
      snapshot?: () => void;
      update?: (msg: unknown) => void;
      error?: (err: unknown) => void;
    };
    const observers: EventObserver[] = [];
    const statusListeners = new Set<(state: { status: string }) => void>();
    const release = vi.fn(async () => {});
    const observeEvents = vi.fn(() => ({
      ready: Promise.resolve(),
      subscribe: (observer: EventObserver) => {
        observers.push(observer);
        return vi.fn();
      },
      release,
    }));
    const daemon = {
      isConnected: false,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    } as unknown as DaemonClient;
    const client = createRenDaemonClient({
      daemon,
      api: {
        config: {} as RenApi["config"],
        agents: { ref: vi.fn() },
        providers: {} as RenApi["providers"],
        observeEvents,
      } as unknown as RenApi,
      projectsHost: {} as ProjectsHost,
      confirmLocalThread: vi.fn(async () => {}),
      mergeLocalOptions: vi.fn(() => ({ options: {} })),
      upsertLocalThread: vi.fn(),
    });

    const onUpdate = vi.fn();
    const onRestored = vi.fn();
    const onFailed = vi.fn();
    const onEstablished = vi.fn();
    const unsub = client.harnesses.subscribe(onUpdate, { onRestored, onFailed, onEstablished });
    await flushEvents();

    expect(observeEvents).toHaveBeenCalledWith(["providers_snapshot_update"]);
    must(observers[0]).snapshot?.();
    expect(onEstablished).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledTimes(0);

    must(observers[0]).update?.({
      type: "providers_snapshot_update",
      payload: { entries: [] },
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);

    must(observers[0]).snapshot?.();
    expect(onEstablished).toHaveBeenCalledTimes(2);
    expect(onRestored).toHaveBeenCalledTimes(1);

    must(observers[0]).error?.(new Error("dropped"));
    expect(onFailed).toHaveBeenCalledTimes(1);
    for (const listener of statusListeners) listener({ status: "connected" });
    await flushEvents();
    expect(observeEvents).toHaveBeenCalledTimes(2);
    must(observers[1]).snapshot?.();
    expect(onEstablished).toHaveBeenCalledTimes(3);
    expect(onRestored).toHaveBeenCalledTimes(2);

    unsub();
    await flushEvents();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("re-evaluates fallback subagent titles when locale changes and honors explicit translators", async () => {
    const info = toHarnessSubagentInfo({
      id: "sub_1",
      title: null,
      description: null,
      status: "running",
      createdAt: "2026-12-26T00:00:00.000Z",
    });
    expect(info.title).toBe("Subagent");

    await setLocale("en-XA", "en");
    try {
      expect(info.title).toBe(t("locations.host.subagentFallback"));
      expect(info.title).not.toBe("Subagent");
    } finally {
      await setLocale("en", "en");
    }
    expect(info.title).toBe("Subagent");

    const custom = createTranslator({
      locale: "ja",
      catalog: { "locations.host.subagentFallback": "サブエージェント" },
    });
    expect(
      toHarnessSubagentInfo(
        {
          id: "sub_2",
          title: null,
          description: null,
          status: "running",
          createdAt: "2026-12-26T00:00:00.000Z",
        },
        custom,
      ).title,
    ).toBe("サブエージェント");
  });

  it("normalizes hostHomeDir over empty, whitespace, slash-heavy, and weird paths", () => {
    const check = (raw: string | null | undefined) =>
      hostHomeDir({
        admin: {
          getLastServerInfoMessage: () =>
            raw === undefined
              ? null
              : ({
                  homeDir: raw,
                } as unknown as ReturnType<DaemonClient["getLastServerInfoMessage"]>),
        } as unknown as DaemonClient,
      });

    for (const empty of [undefined, null, "", "   ", "\t\n"]) {
      expect(check(empty), String(empty)).toBeNull();
    }
    expect(check("/")).toBe("/");
    expect(check("///")).toBe("/");
    expect(check(" / ")).toBe("/");
    expect(check("/Users/me/")).toBe("/Users/me");
    expect(check("/Users//me///")).toBe("/Users/me");
    expect(check("  /home/dev//sub/  ")).toBe("/home/dev/sub");
    expect(check("relative/path/")).toBe("relative/path");
    expect(check("C:\\Users\\dev\\")).toBe("C:\\Users\\dev\\");
    expect(check("/Users/a\0b/")).toBe("/Users/a\0b");
  });

  it("handles re-entrant release during renewal, stale lost(), unhandled ready rejections, post-dispose silence, and plugin.rpc.closed", async () => {
    type EventObserver = {
      snapshot?: () => void;
      update?: (msg: unknown) => void;
      error?: (err: unknown) => void;
    };
    const statusListeners = new Set<(state: { status: string }) => void>();
    const releases: number[] = [];
    const observers: EventObserver[] = [];
    let nextId = 0;
    const observeEvents = vi.fn(() => {
      const id = ++nextId;
      return {
        ready: Promise.reject(new Error(`ready-fail-${id}`)),
        subscribe: (obs: EventObserver) => {
          observers.push(obs);
          if (id === 2) obs.snapshot?.();
          return () => {};
        },
        release: vi.fn(async () => {
          releases.push(id);
        }),
      };
    });
    const daemon = {
      isConnected: true,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => {
          statusListeners.delete(listener);
        };
      },
    } as unknown as DaemonClient;
    const api = { observeEvents } as unknown as RenApi;

    let releaseSub = () => {};
    const sub = subscribeRenewedEvent(daemon, api, "providers_snapshot_update", () => {}, {
      onRestored: () => {
        releaseSub();
      },
    });
    releaseSub = sub.release;
    await flushEvents();
    observers[0]?.error?.(new Error("transient"));
    for (const l of statusListeners) l({ status: "connected" });
    await flushEvents();
    expect([observeEvents.mock.calls.length, releases, statusListeners.size]).toEqual([
      2,
      [1, 2],
      0,
    ]);

    const staleReleases: number[] = [];
    const staleObservers: EventObserver[] = [];
    let staleId = 0;
    const staleApi = {
      observeEvents: vi.fn(() => {
        const id = ++staleId;
        return {
          ready: Promise.resolve(),
          subscribe: (obs: EventObserver) => {
            staleObservers.push(obs);
            return () => {};
          },
          release: vi.fn(async () => {
            staleReleases.push(id);
          }),
        };
      }),
    } as unknown as RenApi;
    const staleUpdates: unknown[] = [];
    const liveSub = subscribeRenewedEvent(
      daemon,
      staleApi,
      "providers_snapshot_update",
      (msg) => staleUpdates.push(msg),
      {},
    );
    await flushEvents();
    staleObservers[0]?.error?.(new Error("first-drop"));
    for (const l of statusListeners) l({ status: "connected" });
    await flushEvents();
    expect(staleApi.observeEvents).toHaveBeenCalledTimes(2);
    staleObservers[0]?.update?.({
      type: "providers_snapshot_update",
      payload: { entries: [], seq: 1 },
    });
    expect(staleUpdates).toEqual([]);
    staleObservers[1]?.update?.({
      type: "providers_snapshot_update",
      payload: { entries: [], seq: 2 },
    });
    expect(staleUpdates).toHaveLength(1);
    staleObservers[0]?.error?.(new Error("late-stale-error"));
    for (const l of statusListeners) l({ status: "connected" });
    await flushEvents();
    expect(staleApi.observeEvents).toHaveBeenCalledTimes(2);
    liveSub.release();
    liveSub.release();
    await flushEvents();
    expect(staleReleases).toEqual([1, 2]);

    const worktreeSnaps: unknown[] = [];
    let wtObs: { snapshot?: (r: { snapshot: null }) => void; error?: () => void } = {};
    const wtRelease = vi.fn(async () => {});
    const unsubWt = observeWorktreeSetup(
      {
        observeWorkspaceSetup: () =>
          ({
            ready: Promise.resolve({ snapshot: null }),
            subscribe: (o: typeof wtObs) => {
              wtObs = o;
              return () => {};
            },
            release: wtRelease,
          }) as unknown as ReturnType<DaemonClient["observeWorkspaceSetup"]>,
        subscribeConnectionStatus: daemon.subscribeConnectionStatus,
      },
      "wt-1",
      (snap) => worktreeSnaps.push(snap),
    );
    unsubWt();
    unsubWt();
    wtObs.snapshot?.({ snapshot: null });
    wtObs.error?.();
    expect([worktreeSnaps, wtRelease.mock.calls.length]).toEqual([[], 1]);

    const bgItems: unknown[] = [];
    const bgHandlers: Array<(items: unknown[]) => void> = [];
    const unsubBg = subscribeBackgroundWorkForDaemon(
      daemon,
      {
        agents: {
          ref: () => ({
            backgroundWork: {
              subscribe: (handler: (items: unknown[]) => void) => {
                bgHandlers.push(handler);
                return () => {};
              },
            },
          }),
        },
      } as unknown as RenApi,
      "t-1",
      (items) => bgItems.push(items),
    );
    unsubBg();
    for (const h of bgHandlers) h([]);
    expect(bgItems).toEqual([]);

    vi.useFakeTimers();
    try {
      const pluginListeners = new Set<(state: { status: string }) => void>();
      const subs: Array<{
        update?: ((msg: unknown) => void) | undefined;
        off: ReturnType<typeof vi.fn>;
        release: ReturnType<typeof vi.fn>;
      }> = [];
      const pluginClient = {
        invokePluginRpc: vi.fn(),
        observePluginRpc: vi.fn(() => {
          const entry: (typeof subs)[number] = { off: vi.fn(), release: vi.fn(async () => {}) };
          subs.push(entry);
          return {
            ready: Promise.resolve({}),
            subscribe: (obs: { update?: (msg: unknown) => void }) => {
              entry.update = obs.update;
              return entry.off;
            },
            release: entry.release,
          };
        }),
        subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
          pluginListeners.add(listener);
          return () => pluginListeners.delete(listener);
        },
      } as unknown as PluginRpcClient;

      const onUnavailable = vi.fn();
      const disposePlugin = subscribePlugin(pluginClient, "ren-sidebar", {
        onEvent: vi.fn(),
        onUnavailable,
      });
      subs[0]!.update?.({ type: "plugin.rpc.closed", payload: {} });
      expect([
        onUnavailable.mock.calls.length,
        subs[0]!.off.mock.calls.length,
        subs[0]!.release.mock.calls.length,
      ]).toEqual([1, 1, 1]);
      disposePlugin();
      for (const listener of pluginListeners) listener({ status: "disconnected" });
      for (const listener of pluginListeners) listener({ status: "connected" });
      vi.advanceTimersByTime(60_000);
      expect(subs).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces event subscriptions per host, avoids same-turn churn, shrinks without spurious restores, and orders snapshot after event flush", async () => {
    type EventObserver = {
      snapshot?: () => void;
      update?: (msg: unknown) => void;
      error?: (err: unknown) => void;
    };
    const calls: string[][] = [];
    const order: string[] = [];
    const subs: Array<{
      events: string[];
      obs: EventObserver;
      release: ReturnType<typeof vi.fn>;
    }> = [];
    const statusListeners = new Set<(state: { status: string }) => void>();
    const daemon = {
      isConnected: true,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    } as unknown as DaemonClient;
    const api = {
      config: {} as RenApi["config"],
      agents: { ref: vi.fn() },
      providers: {
        snapshot: vi.fn(async () => {
          order.push("snapshot");
          return { entries: [] };
        }),
      } as unknown as RenApi["providers"],
      observeEvents: vi.fn((events: string[]) => {
        calls.push(events);
        order.push(`observe:${events.join(",")}`);
        const entry: (typeof subs)[number] = {
          events,
          obs: {},
          release: vi.fn(async () => {}),
        };
        subs.push(entry);
        return {
          ready: Promise.resolve(),
          subscribe: (obs: EventObserver) => {
            entry.obs = obs;
            return () => {};
          },
          release: entry.release,
        };
      }),
    } as unknown as RenApi;

    const client = createRenDaemonClient({
      daemon,
      api,
      projectsHost: {} as ProjectsHost,
      confirmLocalThread: vi.fn(async () => {}),
      mergeLocalOptions: vi.fn(() => ({ options: {} })),
      upsertLocalThread: vi.fn(),
    });

    const providerUpdates: unknown[] = [];
    const providerRestored = vi.fn();
    const projectUpdates: unknown[] = [];
    const usageUpdates: unknown[] = [];
    const usageRestored = vi.fn();

    const offProviders = client.harnesses.subscribe((snap) => providerUpdates.push(snap), {
      onRestored: providerRestored,
    });
    const snapPromise = client.harnesses.snapshot();
    const projectSub = subscribeScopedEvent(api, "project.update", (msg) =>
      projectUpdates.push(msg),
    );
    const offUsage = client.subscribeUsageReportChanges(
      (report) => usageUpdates.push(report),
      usageRestored,
    );
    await snapPromise;

    expect(calls).toEqual([
      ["project.update", "providers_snapshot_update", "status.usage_report_changed"],
    ]);
    expect(order).toEqual([
      "observe:project.update,providers_snapshot_update,status.usage_report_changed",
      "snapshot",
    ]);

    subs[0]!.obs.snapshot?.();
    expect([providerRestored.mock.calls.length, usageRestored.mock.calls.length]).toEqual([0, 0]);

    subs[0]!.obs.update?.({ type: "project.update", payload: { kind: "remove", projectId: "p1" } });
    subs[0]!.obs.update?.({ type: "providers_snapshot_update", payload: { entries: [] } });
    expect([providerUpdates.length, projectUpdates.length, usageUpdates.length]).toEqual([1, 1, 0]);

    const prevOffUsage = offUsage;
    prevOffUsage();
    const offUsage2 = client.subscribeUsageReportChanges(
      (report) => usageUpdates.push(report),
      usageRestored,
    );
    await flushEvents();
    expect(calls).toHaveLength(1);
    expect(subs[0]!.release).not.toHaveBeenCalled();

    projectSub.release();
    await flushEvents();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(["providers_snapshot_update", "status.usage_report_changed"]);
    expect(subs[0]!.release).not.toHaveBeenCalled();

    subs[0]!.obs.update?.({ type: "providers_snapshot_update", payload: { entries: [] } });
    expect(providerUpdates).toHaveLength(2);

    subs[1]!.obs.snapshot?.();
    expect(subs[0]!.release).toHaveBeenCalledOnce();
    expect([providerRestored.mock.calls.length, usageRestored.mock.calls.length]).toEqual([0, 0]);

    subs[1]!.obs.error?.(new Error("dropped"));
    expect(subs[1]!.release).toHaveBeenCalledOnce();
    for (const listener of statusListeners) listener({ status: "connected" });
    await flushEvents();
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual(["providers_snapshot_update", "status.usage_report_changed"]);
    subs[2]!.obs.snapshot?.();
    expect([providerRestored.mock.calls.length, usageRestored.mock.calls.length]).toEqual([1, 1]);

    offProviders();
    offUsage2();
    await flushEvents();
    expect(subs[2]!.release).toHaveBeenCalledOnce();
  });

  it("works without Promise.withResolvers, honors ready rejection/acceptance on release, and preserves in-flight handoff before first ack", async () => {
    const savedWithResolvers = Object.getOwnPropertyDescriptor(Promise, "withResolvers");
    Object.defineProperty(Promise, "withResolvers", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const bareApi = {
        observeEvents: vi.fn(() => ({
          ready: Promise.resolve({ subscriptionId: "s-bare" }),
          subscribe: (obs: { snapshot?: (s: unknown) => void }) => {
            obs.snapshot?.({ subscriptionId: "s-bare" });
            return () => {};
          },
          release: vi.fn(async () => {}),
        })),
      } as unknown as RenApi;
      const bare = subscribeScopedEvent(bareApi, "project.update", () => {});
      await expect(bare.ready).resolves.toEqual({ subscriptionId: "s-bare" });
      bare.release();
      await flushEvents();
    } finally {
      if (savedWithResolvers) {
        Object.defineProperty(Promise, "withResolvers", savedWithResolvers);
      }
    }

    type Obs = {
      snapshot?: (snap: unknown) => void;
      update?: (msg: unknown) => void;
      error?: (err: unknown) => void;
    };
    const makeControlledApi = () => {
      const created: Array<{
        events: string[];
        obs: Obs;
        resolveReady: (v: unknown) => void;
        rejectReady: (e: unknown) => void;
        released: ReturnType<typeof vi.fn>;
      }> = [];
      const api = {
        observeEvents: vi.fn((events: string[]) => {
          let resolveReady!: (v: unknown) => void;
          let rejectReady!: (e: unknown) => void;
          const ready = new Promise((res, rej) => {
            resolveReady = res;
            rejectReady = rej;
          });
          let accepted: { value: unknown } | null = null;
          const entry: (typeof created)[number] = {
            events,
            obs: {},
            resolveReady: (v) => {
              accepted = { value: v };
              resolveReady(v);
            },
            rejectReady,
            released: vi.fn(async () => {
              if (accepted) resolveReady(accepted.value);
              else rejectReady(new Error("Subscription released"));
            }),
          };
          created.push(entry);
          return {
            ready,
            subscribe: (obs: Obs) => {
              entry.obs = {
                ...obs,
                snapshot: (snap) => {
                  accepted = { value: snap };
                  obs.snapshot?.(snap);
                },
              };
              return () => {};
            },
            release: entry.released,
          };
        }),
      } as unknown as RenApi;
      return { api, created };
    };

    const preFlush = makeControlledApi();
    const early = subscribeScopedEvent(preFlush.api, "project.update", () => {});
    early.release();
    await expect(early.ready).rejects.toMatchObject({ name: "AbortError" });
    await flushEvents();
    expect(preFlush.created).toHaveLength(0);

    const postFlush = makeControlledApi();
    const pendingSub = subscribeScopedEvent(postFlush.api, "project.update", () => {});
    await flushEvents();
    pendingSub.release();
    await expect(pendingSub.ready).rejects.toMatchObject({ name: "AbortError" });

    const sameTick = makeControlledApi();
    const acceptedSub = subscribeScopedEvent(sameTick.api, "project.update", () => {});
    await flushEvents();
    sameTick.created[0]!.obs.snapshot?.({ subscriptionId: "ack-1" });
    acceptedSub.release();
    await expect(acceptedSub.ready).resolves.toEqual({ subscriptionId: "ack-1" });

    const handoff = makeControlledApi();
    const seenUpdates: unknown[] = [];
    const onError = vi.fn();
    const subA = subscribeScopedEvent(handoff.api, "project.update", () => {});
    const subB = subscribeScopedEvent(
      handoff.api,
      "agent.provider_subagents.update",
      (msg) => seenUpdates.push(msg),
      onError,
    );
    await flushEvents();
    expect(handoff.created).toHaveLength(1);

    subA.release();
    await expect(subA.ready).rejects.toMatchObject({ name: "AbortError" });
    await flushEvents();
    expect(handoff.created).toHaveLength(2);
    expect(handoff.created[0]!.released).not.toHaveBeenCalled();

    handoff.created[0]!.obs.update?.({
      type: "agent.provider_subagents.update",
      payload: { kind: "remove", parentAgentId: "a1", subagentId: "s1" },
    });
    expect(seenUpdates).toHaveLength(1);

    handoff.created[1]!.obs.snapshot?.({ subscriptionId: "new-2" });
    handoff.created[1]!.resolveReady({ subscriptionId: "new-2" });
    expect(handoff.created[0]!.released).toHaveBeenCalledOnce();
    await expect(subB.ready).resolves.toEqual({ subscriptionId: "new-2" });
    expect(onError).not.toHaveBeenCalled();

    subB.release();
    await flushEvents();
    expect(handoff.created[1]!.released).toHaveBeenCalledOnce();
  });

  it("notifies surviving established listeners once on reconnect after an offline shrink regardless of ack order, while suppressing online handoff", async () => {
    type Obs = { snapshot?: (snap: unknown) => void; update?: (msg: unknown) => void };
    const runScenario = async (ackOrder: "retiring-first" | "replacement-first") => {
      let connected = true;
      const statusListeners = new Set<(state: { status: string }) => void>();
      const emitStatus = (status: string) => {
        connected = status === "connected";
        for (const listener of Array.from(statusListeners)) listener({ status });
      };
      const subs: Array<{ events: string[]; obs: Obs; release: ReturnType<typeof vi.fn> }> = [];
      const daemon = {
        get isConnected() {
          return connected;
        },
        subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
      } as unknown as DaemonClient;
      const api = {
        config: {} as RenApi["config"],
        agents: { ref: vi.fn() },
        providers: {
          snapshot: vi.fn(async () => ({ entries: [] })),
        } as unknown as RenApi["providers"],
        observeEvents: vi.fn((events: string[]) => {
          const entry: (typeof subs)[number] = {
            events,
            obs: {},
            release: vi.fn(async () => {}),
          };
          subs.push(entry);
          return {
            ready: Promise.resolve({ subscriptionId: `sub-${subs.length}` }),
            subscribe: (obs: Obs) => {
              entry.obs = obs;
              return () => {};
            },
            release: entry.release,
          };
        }),
      } as unknown as RenApi;
      const client = createRenDaemonClient({
        daemon,
        api,
        projectsHost: {} as ProjectsHost,
        confirmLocalThread: vi.fn(async () => {}),
        mergeLocalOptions: vi.fn(() => ({ options: {} })),
        upsertLocalThread: vi.fn(),
      });

      const onCatalogRestored = vi.fn();
      const offCatalog = client.harnesses.subscribe(() => {}, { onRestored: onCatalogRestored });
      const offUsage = client.subscribeUsageReportChanges(() => {});
      await flushEvents();
      expect(subs).toHaveLength(1);
      subs[0]!.obs.snapshot?.({ subscriptionId: "sub-1" });
      expect(onCatalogRestored).toHaveBeenCalledTimes(0);

      emitStatus("disconnected");
      offUsage();
      await flushEvents();
      expect(subs).toHaveLength(2);
      expect(subs[1]!.events).toEqual(["providers_snapshot_update"]);
      expect(subs[0]!.release).not.toHaveBeenCalled();

      emitStatus("connected");
      const [first, second] =
        ackOrder === "retiring-first"
          ? [
              { sub: subs[0]!, snap: { subscriptionId: "sub-1-reconnected" } },
              { sub: subs[1]!, snap: { subscriptionId: "sub-2" } },
            ]
          : [
              { sub: subs[1]!, snap: { subscriptionId: "sub-2" } },
              { sub: subs[0]!, snap: { subscriptionId: "sub-1-reconnected" } },
            ];
      first.sub.obs.snapshot?.(first.snap);
      expect(onCatalogRestored).toHaveBeenCalledTimes(1);
      second.sub.obs.snapshot?.(second.snap);
      expect(onCatalogRestored).toHaveBeenCalledTimes(1);
      expect(subs[0]!.release).toHaveBeenCalledOnce();

      const offUsageOnline = client.subscribeUsageReportChanges(() => {});
      await flushEvents();
      offUsageOnline();
      await flushEvents();
      expect(onCatalogRestored).toHaveBeenCalledTimes(1);

      offCatalog();
      await flushEvents();
      expect(statusListeners.size).toBe(0);
    };

    await runScenario("retiring-first");
    await runScenario("replacement-first");
  });
});
