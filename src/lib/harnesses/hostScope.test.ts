import { asHostId, type HostId } from "../daemon/hostRef";
import { flush as flushSolid, createRoot, createSignal } from "solid-js";
import type { HostSummary } from "../daemon/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { fakeDaemon, fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import type { HarnessCatalogEntry } from "./models";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { must } from "../../test/assert";
import { makeModel } from "../../test/builders";
import { PEER_RECONNECT_NOTICE_DELAY_MS, RECONNECT_NOTICE_DELAY_MS } from "../pending";

const catalogs = vi.hoisted(() => ({
  pending: [] as Array<
    (entries: HarnessCatalogEntry[] | null, settled?: boolean, loading?: string[]) => void
  >,
  cached: [] as HarnessCatalogEntry[],
  onLoad: null as (() => void) | null,
}));
vi.mock("./harnesses", () => ({
  hostHarnessCatalog: () => ({
    getCached: () => catalogs.cached,
    getRawSnapshot: () => null,
    load: () =>
      new Promise<{ entries: HarnessCatalogEntry[]; settled: boolean; loading: string[] } | null>(
        (resolve) => {
          catalogs.pending.push((entries, settled = true, loading = []) =>
            resolve(entries && { entries, settled, loading }),
          );
          flushSolid();
          catalogs.onLoad?.();
        },
      ),
  }),
}));

const entry = (harnessId: string): HarnessCatalogEntry => ({
  harnessId,
  label: harnessId,
  models: [],
  permissions: [],
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeClient() {
  const listeners = new Set<() => void>();
  const restored = new Set<() => void>();
  const client = {
    harnesses: {
      subscribe: (fn: () => void, options?: { onRestored?: () => void }) => {
        listeners.add(fn);
        if (options?.onRestored) restored.add(options.onRestored);
        return () => {
          listeners.delete(fn);
          if (options?.onRestored) restored.delete(options.onRestored);
        };
      },
    },
  } as unknown as RenDaemonClient;
  return {
    client,
    listeners,
    restore: () => {
      for (const fn of restored) fn();
    },
  };
}

const daemonWithPeer = (client: RenDaemonClient) =>
  fakeDaemon({
    getClient: () => client,
    hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("srv_gpu", client)] }),
  });

describe("hostRegistry.select", () => {
  afterEach(() => {
    catalogs.pending.length = 0;
    catalogs.cached = [];
    catalogs.onLoad = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hears a harness update that lands while the first load is still running", async () => {
    const { client, listeners } = fakeClient();
    catalogs.onLoad = () => {
      catalogs.onLoad = null;
      for (const update of listeners) update();
    };
    await createRoot(async (dispose) => {
      const { catalog } = fakeHostRegistry(daemonWithPeer(client)).select({
        hostId: () => asHostId("srv_gpu"),
      });
      await flush();
      expect(catalogs.pending.length).toBe(2);
      must(catalogs.pending[0])([], false);
      must(catalogs.pending[1])([entry("codex")]);
      await flush();
      expect(catalog().map((item) => item.harnessId)).toEqual(["codex"]);
      dispose();
    });
  });

  it("retries a failed remote catalog while retained and stops when released", async () => {
    vi.useFakeTimers();
    const peer = fakeClient();
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(daemonWithPeer(peer.client)).select({
        hostId: () => asHostId("srv_gpu"),
      }),
      dispose,
    }));
    flushSolid();
    must(catalogs.pending.shift())([], false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(scope.remoteCatalogLoaded()).toBe(false);
    must(catalogs.pending.shift())([entry("codex")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(scope.catalog()).toEqual([entry("codex")]);
    expect(scope.remoteCatalogLoaded()).toBe(true);
    peer.restore();
    must(catalogs.pending.shift())([], false);
    await vi.advanceTimersByTimeAsync(0);
    dispose();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(catalogs.pending).toHaveLength(0);
  });

  it("retries a shared catalog when another consumer opens after bounded retries", async () => {
    vi.useFakeTimers();
    const { client } = fakeClient();
    const { registry, dispose } = createRoot((dispose) => ({
      registry: fakeHostRegistry(daemonWithPeer(client)),
      dispose,
    }));
    const observe = () =>
      createRoot((dispose) => ({
        scope: registry.select({ hostId: () => asHostId("srv_gpu") }),
        dispose,
      }));
    const first = observe();
    flushSolid();
    for (let attempt = 0; attempt < 4; attempt++) {
      must(catalogs.pending.shift())([], false);
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(catalogs.pending).toHaveLength(0);
    const draft = observe();
    flushSolid();
    must(catalogs.pending.shift())([entry("codex")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.scope.remoteCatalogLoaded()).toBe(true);
    expect(first.scope.catalog()).toEqual([entry("codex")]);
    draft.dispose();
    first.dispose();
    dispose();
  });

  it("stays zero-overhead on primary host without remote subscriptions or host labels", () => {
    const primary = [entry("claude")];
    const result = createRoot((dispose) => {
      const scope = fakeHostRegistry(fakeDaemon(), () => primary).select({ hostId: () => null });
      return { scope, dispose };
    });
    flushSolid();

    expect(result.scope.catalog()).toBe(primary);
    expect(result.scope.hostLabel()).toBeNull();
    expect(result.scope.offlineNotice()).toBeNull();
    expect(result.scope.offlinePlaceholder()).toBeNull();
    expect(result.scope.offlineBusy()).toBe(false);
    expect(result.scope.offlineConnecting()).toBe(false);
    expect(catalogs.pending).toHaveLength(0);
    result.dispose();
  });

  it("tracks remote catalog, offline peer notices, and retry countdown clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T10:00:00.000Z"));
    flushSolid();
    vi.stubGlobal("window", { setInterval, clearInterval });

    const peer = fakeClient();
    const offlineHost: HostSummary = {
      registrationId: "reg-1",
      serverId: "srv_gpu",
      label: "GPU",
      enabled: true,
      status: "offline",
      nextRetryAt: "2026-12-20T10:00:05.000Z",
    } as HostSummary;
    const primary = [entry("codex")];
    const remote = [entry("claude")];

    const ctx = createRoot((dispose) => {
      const [hostId, setHostId] = createSignal<HostId | null>(asHostId("srv_gpu"));
      const [online, setOnline] = createSignal(false);
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const scope = fakeHostRegistry(
        fakeDaemon({
          connState,
          getClient: () => peer.client,
          hostPool: fakeHostPool({
            hosts: () => [offlineHost],
            connectedChannels: () =>
              online()
                ? [
                    fakePeer("srv_gpu", peer.client, {
                      profiles: fakeProfiles({ list: () => [{ id: "p-gpu" } as never] }),
                      alternateAccounts: () => [{ id: "acc-gpu" } as never],
                    }),
                  ]
                : [],
          }),
        }),
        () => primary,
      ).select({ hostId });
      return { scope, setHostId, setOnline, setConnState, dispose };
    });
    flushSolid();

    expect(ctx.scope.hostLabel()).toBe("GPU");
    expect(ctx.scope.offlineBusy()).toBe(true);
    expect(ctx.scope.offlineNotice()).toContain("GPU");
    expect(ctx.scope.offlineNotice()).toContain("5s");
    expect(ctx.scope.offlinePlaceholder()).not.toContain("5s");
    expect([ctx.scope.profiles(), ctx.scope.alternateAccounts()]).toEqual([[], []]);

    vi.advanceTimersByTime(2000);
    flushSolid();
    expect(ctx.scope.offlineNotice()).toContain("3s");

    ctx.setOnline(true);
    flushSolid();
    expect(ctx.scope.offlineNotice()).toBeNull();
    expect(ctx.scope.profiles()).toEqual([{ id: "p-gpu" }]);
    expect(ctx.scope.alternateAccounts()).toEqual([{ id: "acc-gpu" }]);
    expect(ctx.scope.offlineBusy()).toBe(false);
    expect(ctx.scope.remoteCatalogLoaded()).toBe(false);
    catalogs.pending.shift()?.(remote, true);
    vi.useRealTimers();
    await flush();
    expect([ctx.scope.catalog(), ctx.scope.remoteCatalogLoaded()]).toEqual([remote, true]);

    ctx.setHostId(null);
    flushSolid();
    expect(ctx.scope.catalog()).toBe(primary);
    expect(peer.listeners.size).toBe(0);
    ctx.dispose();
  });

  it("retains the model and reasoning catalog across a lost route only for the same peer", async () => {
    const peer = fakeClient();
    const [hostId, setHostId] = createSignal<HostId | null>(asHostId("mini"));
    const [client, setClient] = createSignal<RenDaemonClient | null>(peer.client);
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(
        fakeDaemon({
          hostPool: fakeHostPool({
            connectedChannels: () => {
              const current = client();
              return current ? [fakePeer("mini", current)] : [];
            },
          }),
        }),
      ).select({ hostId, client }),
      dispose,
    }));
    flushSolid();
    const model = makeModel("gemini-4-neon", "Gemini Neon");
    model.reasoningOptions = [{ id: "high", label: "High" }];
    const catalog = [{ ...entry("antigravity"), models: [model] }];
    must(catalogs.pending[0])(catalog);
    await flush();
    setClient(null);
    flushSolid();
    expect(peer.listeners.size).toBe(0);
    expect([scope.catalog(), scope.remoteCatalogLoaded()]).toEqual([catalog, true]);
    setClient(peer.client);
    flushSolid();
    expect(scope.catalog()).toEqual(catalog);
    must(catalogs.pending[1])([entry("updated")]);
    await flush();
    expect(scope.catalog()).toEqual([entry("updated")]);
    setClient(null);
    flushSolid();
    setHostId(asHostId("gpu"));
    flushSolid();
    expect([scope.catalog(), scope.remoteCatalogLoaded()]).toEqual([[], false]);
    dispose();
  });

  it("gives each online peer a full route opening window, including on landing and reconnect", () => {
    vi.useFakeTimers();
    const [hostId, setHostId] = createSignal<HostId | null>(asHostId("mini"));
    const [status, setStatus] = createSignal<HostSummary["status"]>("online");
    const [connected, setConnected] = createSignal(false);
    const peer = fakePeer("gpu", fakeClient().client);
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(
        fakeDaemon({
          hostPool: fakeHostPool({
            hosts: () =>
              ["mini", "gpu"].map(
                (serverId) =>
                  ({
                    serverId,
                    status: status(),
                    enabled: status() !== "disabled",
                  }) as HostSummary,
              ),
            connectedChannels: () => (connected() ? [peer] : []),
          }),
        }),
      ).select({ hostId }),
      dispose,
    }));
    flushSolid();
    const notices = () => [
      scope.offlineNotice(),
      scope.offlinePlaceholder(),
      scope.offlineConnecting(),
      scope.offlineBusy(),
    ];
    const hidden = [null, null, false, false];
    expect(notices()).toEqual(hidden);
    vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS - 1);
    flushSolid();
    expect(notices()).toEqual(hidden);
    setHostId(asHostId("gpu"));
    flushSolid();
    vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS - 1);
    flushSolid();
    expect(notices()).toEqual(hidden);
    setConnected(true);
    flushSolid();
    vi.advanceTimersByTime(1);
    flushSolid();
    expect(notices()).toEqual(hidden);
    setConnected(false);
    flushSolid();
    vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS - 1);
    flushSolid();
    expect(notices()).toEqual(hidden);
    vi.advanceTimersByTime(1);
    flushSolid();
    expect(notices()).toEqual([
      expect.stringContaining("gpu"),
      expect.stringContaining("gpu"),
      true,
      true,
    ]);
    setHostId(asHostId("mini"));
    flushSolid();
    expect(notices()).toEqual(hidden);
    for (const state of ["offline", "error", "disabled"] as const) {
      setStatus(state);
      flushSolid();
      expect(notices()).toEqual([
        expect.stringContaining("mini"),
        expect.stringContaining("mini"),
        false,
        false,
      ]);
      setStatus("online");
      flushSolid();
      expect(notices()).toEqual(hidden);
    }
    dispose();
  });

  it("delays peer re-verification notices but shows an offline peer immediately", () => {
    vi.useFakeTimers();
    const peer = fakePeer("mini", fakeClient().client);
    const [online, setOnline] = createSignal(true);
    const [status, setStatus] = createSignal<HostSummary["status"]>("connecting");
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(
        fakeDaemon({
          hostPool: fakeHostPool({
            hosts: () => [{ serverId: "mini", enabled: true, status: status() } as HostSummary],
            connectedChannels: () => (online() ? [peer] : []),
          }),
        }),
      ).select({ hostId: () => asHostId("mini") }),
      dispose,
    }));
    flushSolid();
    const notices = () => [
      scope.offlineNotice(),
      scope.offlinePlaceholder(),
      scope.offlineConnecting(),
    ];
    setOnline(false);
    flushSolid();
    vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS - 1);
    flushSolid();
    expect(scope.connected()).toBe(false);
    expect(notices()).toEqual([null, null, false]);
    setOnline(true);
    flushSolid();
    vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS);
    flushSolid();
    expect(notices()).toEqual([null, null, false]);
    setOnline(false);
    flushSolid();
    vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS);
    flushSolid();
    expect(notices()).toEqual([
      expect.stringContaining("mini"),
      expect.stringContaining("mini"),
      true,
    ]);
    setStatus("online");
    flushSolid();
    expect(scope.offlineConnecting()).toBe(true);
    setOnline(true);
    flushSolid();
    setOnline(false);
    flushSolid();
    setStatus("offline");
    flushSolid();
    expect(notices()).toEqual([
      expect.stringContaining("mini"),
      expect.stringContaining("mini"),
      false,
    ]);
    dispose();
  });

  it("shows a cached remote catalog at once but reports it loaded only after a fresh load", async () => {
    const peer = fakeClient();
    catalogs.cached = [entry("cached-claude")];
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(daemonWithPeer(peer.client)).select({
        hostId: () => asHostId("srv_gpu"),
      }),
      dispose,
    }));
    flushSolid();
    expect([scope.catalog(), scope.remoteCatalogLoaded()]).toEqual([catalogs.cached, false]);
    catalogs.pending.at(-1)?.([entry("live-claude")], true);
    await flush();
    expect([scope.catalog(), scope.remoteCatalogLoaded()]).toEqual([[entry("live-claude")], true]);
    dispose();
  });

  it("keeps one host session across views and revalidates after the last view closes", async () => {
    const peer = fakeClient();
    const { registry, dispose } = createRoot((dispose) => ({
      registry: fakeHostRegistry(daemonWithPeer(peer.client)),
      dispose,
    }));
    const hostId = () => asHostId("srv_gpu");
    const open = () => createRoot((close) => ({ scope: registry.select({ hostId }), close }));
    const first = open();
    const other = open();
    expect(first.scope.context()).toBe(other.scope.context());
    expect(registry.get(null)).toBe(registry.get("srv_mac"));
    expect(peer.listeners.size).toBe(1);
    expect(catalogs.pending.length).toBe(1);
    must(catalogs.pending.shift())([entry("codex")]);
    await flush();
    expect(other.scope.remoteCatalogLoaded()).toBe(true);
    first.close();
    other.close();
    flushSolid();
    expect(peer.listeners.size).toBe(0);
    const reopened = open();
    expect(reopened.scope.remoteCatalogLoaded()).toBe(false);
    expect(catalogs.pending.length).toBe(1);
    reopened.close();
    dispose();
  });

  it("does not restart remote catalog loading when enabled stays true across object updates", async () => {
    const peer = fakeClient();
    const [selected, setSelected] = createSignal<{ id: string; rev: number } | null>({
      id: "sub-1",
      rev: 1,
    });
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(daemonWithPeer(peer.client)).select({
        hostId: () => asHostId("srv_gpu"),
        enabled: () => selected() !== null,
      }),
      dispose,
    }));
    flushSolid();
    expect(catalogs.pending).toHaveLength(1);
    expect(peer.listeners.size).toBe(1);

    setSelected({ id: "sub-1", rev: 2 });
    flushSolid();
    setSelected({ id: "sub-1", rev: 3 });
    flushSolid();
    expect(catalogs.pending).toHaveLength(1);
    expect(peer.listeners.size).toBe(1);

    const remote = [entry("remote-codex")];
    catalogs.pending[0]?.(remote, true);
    await flush();
    expect([scope.catalog(), scope.remoteCatalogLoaded()]).toEqual([remote, true]);

    setSelected(null);
    flushSolid();
    expect(peer.listeners.size).toBe(0);
    dispose();
  });

  it("keeps remote catalog and subscription intact across brief connState drops and refreshes on restore", async () => {
    const peer = fakeClient();
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(
        fakeDaemon({
          connState,
          getClient: () => peer.client,
          hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("srv_gpu", peer.client)] }),
        }),
      ).select({ hostId: () => asHostId("srv_gpu") }),
      dispose,
    }));
    flushSolid();

    catalogs.pending[0]?.([entry("claude")], true);
    await flush();
    expect([scope.catalog(), scope.remoteCatalogLoaded(), peer.listeners.size]).toEqual([
      [entry("claude")],
      true,
      1,
    ]);

    setConnState("reconnecting");
    flushSolid();
    expect([scope.catalog(), scope.remoteCatalogLoaded(), peer.listeners.size]).toEqual([
      [entry("claude")],
      true,
      1,
    ]);

    peer.restore();
    catalogs.pending.at(-1)?.([entry("codex")], true);
    await flush();
    expect([scope.catalog(), scope.remoteCatalogLoaded()]).toEqual([[entry("codex")], true]);
    dispose();
  });

  it("never marks the connected primary host offline when given the primary serverId", () => {
    const { scope, dispose } = createRoot((dispose) => ({
      scope: fakeHostRegistry(
        fakeDaemon({
          hostPool: fakeHostPool({
            primaryHost: () => ({ serverId: "self", label: "Primary" }),
          }),
        }),
      ).select({ hostId: () => asHostId("self") }),
      dispose,
    }));
    flushSolid();
    expect([scope.offlineNotice(), scope.offlinePlaceholder(), scope.offlineBusy()]).toEqual([
      null,
      null,
      false,
    ]);
    dispose();
  });
});
