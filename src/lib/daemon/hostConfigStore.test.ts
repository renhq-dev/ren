import { flush, createRoot } from "solid-js";
import type { RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "./client";
import { createHostSession } from "./hostSession";
import { asHostId } from "./hostRef";
import {
  createHostConfigStore,
  getHostConfigStore,
  primaryHostConfig,
  setPrimaryHostConfigStore,
  type DaemonConfig,
} from "./hostConfigStore";

afterEach(() => {
  setPrimaryHostConfigStore(null);
});

function makeConfig(overrides: Partial<DaemonConfig> = {}): DaemonConfig {
  return {
    appendSystemPrompt: "Be brief.",
    features: { dictation: { enabled: true, stt: { provider: "local", model: "a" } } },
    ren: {
      threadTitles: { enabled: true },
      visuals: { enabled: true },
      mainCheckoutAutoUpdate: { enabled: true },
      promptPredictions: { enabled: true },
    },
    metadataGeneration: { providers: [] },
    ...overrides,
  } as unknown as DaemonConfig;
}

describe("hostConfigStore", () => {
  it("shares one HostConfigStore per host config transport and isolates distinct peers", () => {
    const sharedConfig = { get: vi.fn(), patch: vi.fn() };
    const primary = { config: sharedConfig } as unknown as RenDaemonClient;
    const routedPrimary = { config: sharedConfig } as unknown as RenDaemonClient;
    const peer = { config: { get: vi.fn(), patch: vi.fn() } } as unknown as RenDaemonClient;

    expect(getHostConfigStore(primary)).toBe(getHostConfigStore(routedPrimary));
    expect(getHostConfigStore(primary)).not.toBe(getHostConfigStore(peer));
  });

  it("coalesces concurrent config.get reads into one RPC", async () => {
    let resolveGet!: (res: { config: DaemonConfig }) => void;
    const get = vi.fn(
      () =>
        new Promise<{ config: DaemonConfig }>((resolve) => {
          resolveGet = resolve;
        }),
    );
    const client = { config: { get, patch: vi.fn() } } as unknown as RenDaemonClient;
    const store = createHostConfigStore(client);

    const first = store.forceRefresh();
    const second = store.capture();
    expect(get).toHaveBeenCalledTimes(1);

    const snapshot = makeConfig({ appendSystemPrompt: "Shared read." });
    resolveGet({ config: snapshot });
    const [refreshed, captured] = await Promise.all([first, second]);
    expect(refreshed).toBe(snapshot);
    expect(captured).toMatchObject({ status: "fulfilled", config: snapshot });
    expect(store.config()).toBe(snapshot);

    const reused = await store.capture({ reuseLoaded: true });
    expect(get).toHaveBeenCalledTimes(1);
    expect(reused).toMatchObject({ status: "fulfilled", config: snapshot });
    expect(reused.isCurrent()).toBe(true);
  });

  it("ignores stale get resolutions and rejections after a newer patch, and ignores out-of-order patches", async () => {
    let resolveGet!: (res: { config: DaemonConfig }) => void;
    let rejectGet!: (err: Error) => void;
    let resolvePatch1!: (res: { config: DaemonConfig }) => void;
    let resolvePatch2!: (res: { config: DaemonConfig }) => void;
    const get = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolveGet = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((_, reject) => {
            rejectGet = reject;
          }),
      );
    const patch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolvePatch1 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolvePatch2 = resolve;
          }),
      );
    const client: RenDaemonClient = { config: { get, patch } } as never;
    const store = createHostConfigStore(client);

    const staleGet = store.capture();
    const p1 = store.patch({ appendSystemPrompt: "First" });
    const p2 = store.patch({ appendSystemPrompt: "Second" });
    const second = makeConfig({ appendSystemPrompt: "Second" });
    const first = makeConfig({ appendSystemPrompt: "First" });
    resolvePatch2({ config: second });
    await p2;
    resolvePatch1({ config: first });
    await p1;
    resolveGet({ config: makeConfig({ appendSystemPrompt: "Stale" }) });
    const staleResult = await staleGet;

    expect(staleResult.status).toBe("stale");
    expect(store.config()?.appendSystemPrompt).toBe("Second");
    expect(store.error()).toBeNull();

    const failingGet = store.capture();
    store.cancelPending();
    rejectGet(new Error("Connection lost"));
    const dropped = await failingGet;
    expect(dropped.status).toBe("stale");
    expect(store.config()?.appendSystemPrompt).toBe("Second");
    expect(store.error()).toBeNull();
  });

  it("retains the confirmed snapshot on cancelPending, clears on clear, and isolates peers from primaryHostConfig", async () => {
    const primaryCfg = makeConfig({ appendSystemPrompt: "Primary" });
    const peerCfg = makeConfig({
      appendSystemPrompt: "Peer",
      features: { dictation: { enabled: false, stt: { provider: "local", model: "a" } } },
      ren: {
        threadTitles: { enabled: false },
        visuals: { enabled: false },
        mainCheckoutAutoUpdate: { enabled: false },
        promptPredictions: { enabled: false },
      },
    });

    let resolveLatePatch!: (res: { config: DaemonConfig }) => void;
    const primaryClient = {
      config: {
        get: vi.fn(async () => ({ config: primaryCfg })),
        patch: vi.fn(
          () =>
            new Promise<{ config: DaemonConfig }>((resolve) => {
              resolveLatePatch = resolve;
            }),
        ),
      },
    } as unknown as RenDaemonClient;
    const peerClient = {
      config: {
        get: vi.fn(async () => ({ config: peerCfg })),
        patch: vi.fn(async () => ({ config: peerCfg })),
      },
    } as unknown as RenDaemonClient;

    const primaryStore = getHostConfigStore(primaryClient);
    const peerStore = getHostConfigStore(peerClient);
    setPrimaryHostConfigStore(primaryStore);

    await primaryStore.forceRefresh();
    await peerStore.patch({ ren: { promptPredictions: { enabled: false } } });
    expect(primaryHostConfig()?.appendSystemPrompt).toBe("Primary");
    expect(primaryHostConfig()?.ren.promptPredictions.enabled).toBe(true);
    expect(peerStore.config()?.ren.promptPredictions.enabled).toBe(false);

    primaryStore.cancelPending();
    expect(primaryHostConfig()?.appendSystemPrompt).toBe("Primary");

    const latePatch = primaryStore.patch({ appendSystemPrompt: "Late" });
    primaryStore.clear();
    flush();
    expect(primaryHostConfig()).toBeNull();
    resolveLatePatch({ config: makeConfig({ appendSystemPrompt: "Late" }) });
    await latePatch;
    expect(primaryHostConfig()).toBeNull();
  });

  it("marks a pre-patch get stale even if it settles before the patch responds", async () => {
    let resolveGet!: (res: { config: DaemonConfig }) => void;
    let rejectGet!: (err: Error) => void;
    let resolvePatch1!: (res: { config: DaemonConfig }) => void;
    let resolvePatch2!: (res: { config: DaemonConfig }) => void;
    const get = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolveGet = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((_, reject) => {
            rejectGet = reject;
          }),
      );
    const patch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolvePatch1 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolvePatch2 = resolve;
          }),
      );
    const client: RenDaemonClient = { config: { get, patch } } as never;
    const store = createHostConfigStore(client);

    const earlyGet = store.capture();
    const p1 = store.patch({ appendSystemPrompt: "Updated" });
    resolveGet({ config: makeConfig({ appendSystemPrompt: "Pre-patch" }) });
    const settled = await earlyGet;
    settled.commit();
    expect([settled.status, settled.isCurrent(), store.config()]).toEqual(["stale", false, null]);
    resolvePatch1({ config: makeConfig({ appendSystemPrompt: "Updated" }) });
    await p1;
    expect(store.config()?.appendSystemPrompt).toBe("Updated");

    const failingGet = store.capture();
    const p2 = store.patch({ appendSystemPrompt: "Final" });
    rejectGet(new Error("Pre-patch network glitch"));
    const failed = await failingGet;
    failed.commit();
    expect([failed.status, store.error()]).toEqual(["stale", null]);
    resolvePatch2({ config: makeConfig({ appendSystemPrompt: "Final" }) });
    await p2;
    expect([store.config()?.appendSystemPrompt, store.error()]).toEqual(["Final", null]);
  });

  it("subscribes to status.daemon_config_changed, invalidates in-flight gets, and renews on reconnect", async () => {
    let resolveGet!: (res: { config: DaemonConfig }) => void;
    const get = vi.fn(
      () =>
        new Promise<{ config: DaemonConfig }>((resolve) => {
          resolveGet = resolve;
        }),
    );
    const statusListeners = new Set<(state: { status: string }) => void>();
    const subs: Array<{
      update?: ((msg: unknown) => void) | undefined;
      error?: ((err: unknown) => void) | undefined;
      release: ReturnType<typeof vi.fn>;
    }> = [];
    const daemon = {
      isConnected: true,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    };
    const api = {
      observeEvents: vi.fn(() => {
        const entry: (typeof subs)[number] = { release: vi.fn(async () => {}) };
        subs.push(entry);
        return {
          ready: Promise.resolve({}),
          subscribe: (obs: { update?: (msg: unknown) => void; error?: (err: unknown) => void }) => {
            entry.update = obs.update;
            entry.error = obs.error;
            return () => {
              entry.update = undefined;
              entry.error = undefined;
            };
          },
          release: entry.release,
        };
      }),
    };
    const client = { config: { get, patch: vi.fn() } } as unknown as RenDaemonClient;
    const store = createHostConfigStore(client);
    const seen: Array<string | null> = [];
    const unsubChanges = store.subscribe((cfg) => seen.push(cfg?.appendSystemPrompt ?? null));
    const stopObserving = store.observe(daemon as never, api as never);
    await vi.waitFor(() => expect(subs).toHaveLength(1));

    const staleRead = store.capture();
    const pushed = makeConfig({ appendSystemPrompt: "Pushed live." });
    subs[0]!.update?.({
      type: "status",
      payload: { status: "daemon_config_changed", config: pushed },
    });
    flush();
    resolveGet({ config: makeConfig({ appendSystemPrompt: "Stale read." }) });
    const settled = await staleRead;
    settled.commit();

    expect(settled.status).toBe("stale");
    expect(store.config()?.appendSystemPrompt).toBe("Pushed live.");
    expect(seen).toEqual(["Pushed live."]);

    subs[0]!.error?.(new Error("dropped"));
    for (const listener of statusListeners) listener({ status: "connected" });
    await vi.waitFor(() => expect(api.observeEvents).toHaveBeenCalledTimes(2));

    const afterReconnect = makeConfig({ appendSystemPrompt: "After reconnect." });
    subs[1]!.update?.({
      type: "status",
      payload: { status: "daemon_config_changed", config: afterReconnect },
    });
    flush();
    expect(store.config()?.appendSystemPrompt).toBe("After reconnect.");
    expect(seen).toEqual(["Pushed live.", "After reconnect."]);

    stopObserving();
    unsubChanges();
    await vi.waitFor(() => expect(subs[1]!.release).toHaveBeenCalledTimes(1));
  });

  it("reports cancelPending accurately, preserves confirmed config on failed patches, and recovers on reconnect", async () => {
    let rejectGet!: (err: Error) => void;
    let resolveReconnectGet!: (res: { config: DaemonConfig }) => void;
    const get = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((_, reject) => {
            rejectGet = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ config: DaemonConfig }>((resolve) => {
            resolveReconnectGet = resolve;
          }),
      );
    const patch = vi
      .fn()
      .mockResolvedValueOnce({ config: makeConfig({ appendSystemPrompt: "Saved" }) })
      .mockRejectedValueOnce(new Error("patch failed"));
    const client = { config: { get, patch } } as unknown as RenDaemonClient;
    const store = createHostConfigStore(client);

    expect(store.cancelPending()).toBe(false);
    const pendingGet = store.capture();
    expect(store.cancelPending()).toBe(true);
    expect(store.cancelPending()).toBe(false);
    rejectGet(new Error("disconnect"));
    const stale = await pendingGet;
    expect([stale.status, stale.isCurrent(), store.loaded(), store.error()]).toEqual([
      "stale",
      false,
      false,
      null,
    ]);

    await store.patch({ appendSystemPrompt: "Saved" });
    await expect(store.patch({ appendSystemPrompt: "Broken" })).rejects.toThrow("patch failed");
    expect([store.loaded(), store.config()?.appendSystemPrompt]).toEqual([true, "Saved"]);

    const recovered = store.forceRefresh();
    resolveReconnectGet({ config: makeConfig({ appendSystemPrompt: "Recovered" }) });
    await recovered;
    expect([store.loaded(), store.config()?.appendSystemPrompt, store.error()]).toEqual([
      true,
      "Recovered",
      null,
    ]);
  });

  it("flushes event subscriptions before initial project.list and config.get reads on primary and peer sessions", async () => {
    const makeSessionConn = (order: string[]) => {
      const makeSub = () => ({
        ready: Promise.resolve({ entries: [] }),
        subscribe: () => () => {},
        release: vi.fn(async () => {}),
      });
      const daemon = {
        isConnected: true,
        subscribeConnectionStatus: () => () => {},
        observeWorkspaces: () => makeSub(),
        observeAgents: () => makeSub(),
      } as unknown as DaemonClient;
      const api = {
        observeEvents: vi.fn((events: string[]) => {
          order.push(`observe:${events.join(",")}`);
          return makeSub();
        }),
        projects: {
          list: vi.fn(async () => {
            order.push("projects.list");
            return { projects: [] };
          }),
        },
        config: {
          get: vi.fn(async () => {
            order.push("config.get");
            return { config: makeConfig() };
          }),
          patch: vi.fn(async () => ({ config: makeConfig() })),
        },
      } as unknown as RenApi;
      return { daemon, api };
    };

    const primaryOrder: string[] = [];
    const primaryConn = makeSessionConn(primaryOrder);
    const primaryDispose = createRoot((dispose) => {
      const session = createHostSession({
        hostId: null,
        connection: () => primaryConn,
        admitThread: (thread) => thread,
        onBoot: () => {},
        onBootError: () => {},
      });
      session.ensureObservers(primaryConn, () => true);
      const refresh = session.refreshAux(primaryConn, () => true);
      return { session, refresh, dispose };
    });
    await primaryDispose.refresh;
    expect(primaryOrder[0]).toBe(
      "observe:plugin.notification,project.update,status.daemon_config_changed",
    );
    expect(primaryOrder.slice(1).sort()).toEqual(["config.get", "projects.list"]);
    primaryDispose.session.releaseObservers();
    primaryDispose.dispose();

    const peerOrder: string[] = [];
    const peerConn = makeSessionConn(peerOrder);
    const peerDispose = createRoot((dispose) => {
      const session = createHostSession({
        hostId: asHostId("srv_gpu"),
        connection: () => peerConn,
        admitThread: (thread) => thread,
        onThreads: () => {},
        onLocations: () => {},
      });
      session.ensureObservers(peerConn, () => true);
      const refresh = session.refreshAux(peerConn, () => true);
      return { session, refresh, dispose };
    });
    await peerDispose.refresh;
    expect(peerOrder[0]).toBe(
      "observe:plugin.notification,project.update,status.daemon_config_changed",
    );
    expect(peerOrder.slice(1).sort()).toEqual(["config.get", "projects.list"]);
    peerDispose.session.releaseObservers();
    peerDispose.dispose();

    const staleOrder: string[] = [];
    const staleConn = makeSessionConn(staleOrder);
    let staleCurrent = true;
    const staleDispose = createRoot((dispose) => {
      const session = createHostSession({
        hostId: asHostId("srv_stale"),
        connection: () => staleConn,
        admitThread: (thread) => thread,
        onThreads: () => {},
        onLocations: () => {},
      });
      session.ensureObservers(staleConn, () => staleCurrent);
      const refresh = session.refreshAux(staleConn, () => staleCurrent);
      staleCurrent = false;
      return { session, refresh, dispose };
    });
    await staleDispose.refresh;
    expect(staleOrder).toEqual([
      "observe:plugin.notification,project.update,status.daemon_config_changed",
    ]);
    staleDispose.session.releaseObservers();
    staleDispose.dispose();
  });

  it("reuses live-observed config in ensureLoaded and invalidates liveness across disconnects, failures, and unobserve", async () => {
    let promptText = "Fresh.";
    const get = vi.fn(async () => ({ config: makeConfig({ appendSystemPrompt: promptText }) }));
    const patch = vi.fn(async (next: Partial<DaemonConfig>) => {
      if (typeof next.appendSystemPrompt === "string") promptText = next.appendSystemPrompt;
      return { config: makeConfig({ appendSystemPrompt: promptText }) };
    });
    const statusListeners = new Set<(state: { status: string }) => void>();
    let connected = true;
    const daemon = {
      get isConnected() {
        return connected;
      },
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    };
    const subs: Array<{
      snapshot?: ((snap: unknown) => void) | undefined;
      update?: ((msg: unknown) => void) | undefined;
      error?: ((err: unknown) => void) | undefined;
    }> = [];
    const api = {
      observeEvents: vi.fn(() => {
        const entry: (typeof subs)[number] = {};
        subs.push(entry);
        return {
          ready: Promise.resolve({}),
          subscribe: (obs: {
            snapshot?: (snap: unknown) => void;
            update?: (msg: unknown) => void;
            error?: (err: unknown) => void;
          }) => {
            entry.snapshot = obs.snapshot;
            entry.update = obs.update;
            entry.error = obs.error;
            return () => {};
          },
          release: vi.fn(async () => {}),
        };
      }),
    };
    const client = { config: { get, patch } } as unknown as RenDaemonClient;
    const store = createHostConfigStore(client);

    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(1);
    expect(store.isLive()).toBe(false);
    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(2);

    const stop = store.observe(daemon as never, api as never);
    await vi.waitFor(() => expect(subs).toHaveLength(1));
    expect(store.isLive()).toBe(false);

    subs[0]!.error?.(new Error("subscription rejected"));
    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(3);
    expect(store.isLive()).toBe(false);

    await store.patch({ appendSystemPrompt: "Patched while unobserved." });
    expect(store.isLive()).toBe(false);

    promptText = "Changed on daemon.";
    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(4);
    expect(store.config()?.appendSystemPrompt).toBe("Changed on daemon.");
    expect(store.isLive()).toBe(false);

    promptText = "Changed again.";
    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(5);
    expect(store.config()?.appendSystemPrompt).toBe("Changed again.");
    expect(store.isLive()).toBe(false);

    for (const listener of statusListeners) listener({ status: "connected" });
    await vi.waitFor(() => expect(subs).toHaveLength(2));
    subs[1]!.snapshot?.({});
    expect(store.isLive()).toBe(false);

    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(6);
    expect(store.isLive()).toBe(true);

    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(6);

    connected = false;
    for (const listener of statusListeners) listener({ status: "reconnecting" });
    expect(store.isLive()).toBe(false);

    connected = true;
    for (const listener of statusListeners) listener({ status: "connected" });
    subs[1]!.snapshot?.({});
    await store.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(7);
    expect(store.isLive()).toBe(true);

    subs[1]!.error?.(new Error("dropped"));
    expect(store.isLive()).toBe(false);
    await store.patch({ appendSystemPrompt: "Patched after drop." });
    expect(store.isLive()).toBe(false);

    stop();
    expect(store.isLive()).toBe(false);
  });
});
