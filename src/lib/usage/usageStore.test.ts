import { flush, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import type { UsageReportEntry } from "./usageReconcile";
import { evaluateAccountAuthStatus } from "./accountAuth";
import { createUsageStore } from "./usageStore";
import { must } from "../../test/assert";

const report = (sourceId: string, fetchedAt = "2026-12-13T13:00:00.000Z"): UsageReportEntry => ({
  id: `${sourceId}:1`,
  sourceId,
  sourceLabel: sourceId,
  account: {},
  fetchedAt,
  successfulAt: fetchedAt,
  refresh: "manual",
  report: {
    status: "available",
    windows: [
      { id: "week", label: "Weekly", summary: true, usedPct: 10, remainingPct: 90, tone: "ok" },
    ],
  },
});

interface Call {
  onReport: (entry: UsageReportEntry) => void;
  resolve: (reports: UsageReportEntry[]) => void;
  reject: (err: Error) => void;
}

let dispose = () => {};
afterEach(() => dispose());

function controlledClient() {
  const calls: Call[] = [];
  const pushes: ((entry: UsageReportEntry) => void)[] = [];
  const restored = vi.fn<() => void>();
  const release = vi.fn();
  const listUsageReports = vi.fn(
    (_opts: unknown, onReport: (entry: UsageReportEntry) => void) =>
      new Promise((resolve, reject) =>
        calls.push({
          onReport,
          resolve: (reports) => resolve({ reports }),
          reject,
        }),
      ),
  );
  const client = {
    listUsageReports,
    subscribeUsageReportChanges: (
      listener: (entry: UsageReportEntry) => void,
      restore?: () => void,
    ) => {
      if (restore) restored.mockImplementation(restore);
      pushes.push(listener);
      return release;
    },
  } as unknown as RenDaemonClient;
  return { client, calls, pushes, listUsageReports, restored, release };
}

function setup(peer?: RenDaemonClient, expected = true) {
  const { client, calls, pushes } = controlledClient();
  const result = createRoot((d) => {
    dispose = d;
    const [active, setPeer] = createSignal(peer);
    const [second, setSecond] = createSignal<RenDaemonClient>();
    const store = createUsageStore({
      getClient: () => client,
      clientEpoch: () => 1,
      connState: () => "connected",
      getPeers: () => {
        const current = active();
        const other = second();
        return [
          ...(current ? [{ serverId: "gpu", hostLabel: "GPU", client: current }] : []),
          ...(other ? [{ serverId: "box", hostLabel: "Box", client: other }] : []),
        ];
      },
      isPeerExpected: () => expected,
    });
    const ids = () => store.reports().map((entry) => entry.sourceId);
    const push = (entry: UsageReportEntry) => pushes.forEach((listener) => listener(entry));
    return { store, calls, ids, push, setPeer, setSecond };
  });
  flush();
  return result;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe("createUsageStore", () => {
  it("holds the first list back until it is complete, then shows it in its final order", async () => {
    const { store, calls, ids } = setup();
    const seen: string[][] = [];
    must(calls[0]).onReport(report("codex"));
    flush();
    seen.push(ids());
    must(calls[0]).onReport(report("claude"));
    flush();
    seen.push(ids());
    expect(seen).toEqual([[], []]);
    expect(store.loaded()).toBe(false);

    must(calls[0]).resolve([report("claude"), report("codex")]);
    await settle();
    expect(store.loaded()).toBe(true);
    expect(ids()).toEqual(["claude", "codex"]);
    expect(calls).toHaveLength(1);
  });

  it("streams reports into place on later refreshes", async () => {
    const { store, calls, ids } = setup();
    must(calls[0]).resolve([report("codex")]);
    await settle();
    void store.refreshAll();
    expect(calls).toHaveLength(2);
    must(calls[1]).onReport(report("claude", "2026-12-13T14:00:00.000Z"));
    flush();
    expect(ids()).toEqual(["claude", "codex"]);
  });

  it("keeps what streamed in when the first list fails", async () => {
    const { store, calls, ids } = setup();
    must(calls[0]).onReport(report("codex"));
    flush();
    must(calls[0]).reject(new Error("offline"));
    await settle();
    expect(store.error()).toBe("offline");
    expect(store.loaded()).toBe(false);
    expect(ids()).toEqual(["codex"]);
  });

  it("recovers only reports the failed first list sent, at their newest value", async () => {
    const { store, calls, ids, push } = setup();
    must(calls[0]).onReport(report("codex"));
    flush();
    push(report("claude"));
    push(report("codex", "2026-12-13T15:00:00.000Z"));
    flush();
    must(calls[0]).reject(new Error("offline"));
    await settle();
    expect(ids()).toEqual(["codex"]);
    expect(must(store.reports()[0]).fetchedAt).toBe("2026-12-13T15:00:00.000Z");
  });

  it("streams peer sources before completion and preserves primary precedence", async () => {
    const peer = controlledClient();
    const { calls, ids, store } = setup(peer.client);
    const request = must(peer.calls[0]);
    request.onReport(report("claude"));
    flush();
    expect(ids()).toEqual(["claude"]);
    expect(store.loaded()).toBe(true);
    must(calls[0]).resolve([report("claude")]);
    request.resolve([report("claude"), report("codex")]);
    await settle();
    expect(store.reports().map((entry) => entry.id)).toEqual(["claude:1", "codex:1@gpu"]);
  });

  it("merges unseen peer pushes on stream or completion and drops unlisted IDs", async () => {
    const peer = controlledClient();
    const { store, ids } = setup(peer.client);
    const push = must(peer.pushes[0]);
    const request = must(peer.calls[0]);
    const newer = "2026-12-13T14:00:00.000Z";
    push(report("claude", newer));
    flush();
    push(report("claude"));
    push(report("codex", newer));
    flush();
    push(report("opencode"));
    flush();
    push(report("unknown"));
    flush();
    expect(ids()).toEqual([]);
    request.onReport(report("claude"));
    flush();
    expect(store.reports()).toMatchObject([{ id: "claude:1@gpu", fetchedAt: newer }]);
    request.onReport(report("copilot"));
    flush();
    push(report("copilot", newer));
    flush();
    request.onReport(report("opencode", newer));
    flush();
    request.resolve([report("claude"), report("codex"), report("copilot"), report("opencode")]);
    await settle();
    expect(store.reports().map(({ id, fetchedAt }) => [id, fetchedAt])).toEqual([
      ["claude:1@gpu", newer],
      ["codex:1@gpu", newer],
      ["copilot:1@gpu", newer],
      ["opencode:1@gpu", newer],
    ]);
    expect(store.refreshingAll()).toBe(true);
  });

  it("discards buffered pushes on forced refresh without letting a stale list clear the new buffer", async () => {
    const peer = controlledClient();
    const { store } = setup(peer.client);
    const push = must(peer.pushes[0]);
    const newer = "2026-12-13T14:00:00.000Z";
    push(report("claude", newer));
    flush();
    void store.refreshAll();
    push(report("codex", newer));
    flush();
    must(peer.calls[0]).onReport(report("claude", newer));
    flush();
    must(peer.calls[0]).resolve([report("claude", newer)]);
    await settle();
    const next = must(peer.calls[1]);
    next.onReport(report("claude"));
    flush();
    next.resolve([report("claude"), report("codex")]);
    await settle();
    expect(store.reports()).toMatchObject([
      { id: "claude:1@gpu", fetchedAt: report("claude").fetchedAt },
      { id: "codex:1@gpu", fetchedAt: newer },
    ]);
  });

  it("isolates peer churn and rejects old pushes and targeted work on same-client rejoin", async () => {
    const peer = controlledClient();
    const other = controlledClient();
    const { store, setPeer, setSecond } = setup(peer.client, false);
    setSecond(other.client);
    flush();
    setSecond(undefined);
    flush();
    expect(other.release).toHaveBeenCalledOnce();
    expect(peer.pushes).toHaveLength(1);
    expect(peer.release).not.toHaveBeenCalled();
    must(peer.calls[0]).onReport(report("claude"));
    flush();
    const refresh = store.refreshReport("claude:1@gpu");
    const newer = report("codex", "2026-12-13T14:00:00.000Z");
    must(peer.pushes[0])(newer);
    setPeer(undefined);
    flush();
    setPeer(peer.client);
    flush();
    expect(peer.release).toHaveBeenCalledOnce();
    expect(peer.pushes).toHaveLength(2);
    must(peer.calls[2]).onReport(report("codex"));
    flush();
    must(peer.pushes[0])(newer);
    must(peer.calls[1]).onReport(report("claude"));
    flush();
    must(peer.calls[1]).resolve([report("claude")]);
    await refresh;
    expect(store.reports()).toMatchObject([
      { id: "codex:1@gpu", fetchedAt: report("codex").fetchedAt },
    ]);
    store.dispose();
    setSecond(other.client);
    flush();
    expect(other.pushes).toHaveLength(1);
    expect(peer.release).toHaveBeenCalledTimes(2);
  });

  it("coalesces automatic lists, retries failure and skips fresh reconnects until expiry", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const peer = controlledClient();
    const { store, setPeer, ids } = setup(peer.client);
    peer.restored();
    expect(peer.calls).toHaveLength(1);
    must(peer.calls[0]).reject(new Error("offline"));
    await settle();
    peer.restored();
    must(peer.calls[1]).resolve([report("claude")]);
    await settle();
    setPeer(undefined);
    flush();
    expect(ids()).toEqual(["claude"]);
    const next = controlledClient();
    clock.mockReturnValue(now + 59_999);
    setPeer(next.client);
    flush();
    next.restored();
    expect(next.calls).toHaveLength(0);
    void store.refreshReport("claude:1@gpu");
    expect(next.listUsageReports).toHaveBeenCalledWith(
      { forceRefresh: true, reportIds: ["claude:1"] },
      expect.any(Function),
    );
    must(next.calls[0]).resolve([report("claude")]);
    await settle();
    clock.mockReturnValue(now + 60_000);
    next.restored();
    expect(next.listUsageReports).toHaveBeenLastCalledWith(
      { forceRefresh: false },
      expect.any(Function),
    );
    void store.refreshAll();
    flush();
    expect(next.listUsageReports).toHaveBeenLastCalledWith(
      { forceRefresh: true },
      expect.any(Function),
    );
    must(next.calls[2]).resolve([report("codex")]);
    await settle();
    must(next.calls[1]).resolve([report("claude")]);
    await settle();
    expect(ids()).toEqual(["codex"]);
  });

  it("isolates primary pushes, pending lists and targeted refreshes across client changes", async () => {
    const first = controlledClient();
    const second = controlledClient();
    const [client, setClient] = createSignal(first.client);
    const store = createRoot((d) => {
      dispose = d;
      return createUsageStore({
        getClient: client,
        clientEpoch: () => 1,
        connState: () => "connected",
      });
    });
    flush();
    must(first.calls[0]).resolve([report("codex")]);
    await settle();
    const targeted = store.refreshReport("codex:1");
    const refresh = store.refreshAll();
    setClient(second.client);
    flush();
    expect(first.release).toHaveBeenCalledOnce();
    must(second.calls[0]).resolve([report("claude")]);
    await settle();
    must(first.pushes[0])(report("codex"));
    for (const call of first.calls.slice(1)) {
      call.onReport(report("codex"));
      call.resolve([report("codex")]);
    }
    await Promise.all([targeted, refresh]);
    flush();
    expect(store.primaryReports().map((entry) => entry.id)).toEqual(["claude:1"]);
    expect(store.refreshingAll()).toBe(false);
    expect(store.refreshingIds().size).toBe(0);
  });

  it("ignores streams, final lists and targeted refreshes from a replaced client", async () => {
    const old = controlledClient();
    const current = controlledClient();
    const { store, setPeer, ids } = setup(old.client);
    must(old.calls[0]).onReport(report("claude"));
    flush();
    void store.refreshReport("claude:1@gpu");
    expect(old.calls).toHaveLength(2);
    setPeer(current.client);
    flush();
    must(current.calls[0]).resolve([report("codex")]);
    await settle();
    for (const call of old.calls) {
      call.onReport(report("claude"));
      flush();
      expect(ids()).toEqual(["codex"]);
      call.resolve([report("claude")]);
      await settle();
      expect(ids()).toEqual(["codex"]);
    }
    old.restored();
    expect(old.calls).toHaveLength(2);
  });

  it("drops removed peers despite late pushes and targeted results and fetches again on re-add", async () => {
    const peer = controlledClient();
    const { store, setPeer, ids } = setup(peer.client, false);
    must(peer.calls[0]).resolve([report("claude")]);
    await settle();
    const refresh = store.refreshReport("claude:1@gpu");
    setPeer(undefined);
    flush();
    expect(ids()).toEqual([]);
    must(peer.pushes[0])(report("claude"));
    must(peer.calls[1]).onReport(report("claude"));
    flush();
    must(peer.calls[1]).resolve([report("claude")]);
    await refresh;
    expect(ids()).toEqual([]);
    const next = controlledClient();
    setPeer(next.client);
    flush();
    expect(next.calls).toHaveLength(1);
  });

  it("keeps reports and subscriptions through reconnect without reloading a fresh peer", async () => {
    const makeClient = (source: string) => {
      const subs: { onRestored?: () => void; release: ReturnType<typeof vi.fn> }[] = [];
      const list = vi.fn(async () => ({ reports: [report(source)] }));
      const client = {
        listUsageReports: list,
        subscribeUsageReportChanges: (_handler: unknown, onRestored?: () => void) => {
          const release = vi.fn();
          subs.push({ ...(onRestored ? { onRestored } : {}), release });
          return release;
        },
      } as unknown as RenDaemonClient;
      return { client, subs, list };
    };
    const primary = makeClient("codex");
    const peer = makeClient("claude");
    await createRoot(async (d) => {
      dispose = d;
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const peers = [{ serverId: "srv_gpu", hostLabel: "GPU", client: peer.client }];
      const store = createUsageStore({
        getClient: () => primary.client,
        clientEpoch: () => 1,
        connState,
        getPeers: () => peers,
      });
      await settle();
      const shown = store.reports().map((entry) => entry.sourceId);
      expect(shown).toHaveLength(2);

      primary.list.mockRejectedValueOnce(new Error("Connection lost"));
      void store.refreshAll();
      flush();
      setConnState("reconnecting");
      await settle();
      expect([store.reports().map((entry) => entry.sourceId), store.error()]).toEqual([
        shown,
        null,
      ]);

      setConnState("connected");
      flush();
      const peerCalls = peer.list.mock.calls.length;
      must(peer.subs[0]).onRestored?.();
      await settle();
      expect(peer.list.mock.calls.length).toBe(peerCalls);
      expect(store.reports().map((entry) => entry.sourceId)).toEqual(shown);
      for (const { subs } of [primary, peer]) {
        expect([subs.length, must(subs[0]).release.mock.calls.length]).toEqual([1, 0]);
      }
    });
  });

  it("shows the last good reports at once after a reload, and drops a peer's once it is offline", async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const makeClient = (reports: UsageReportEntry[]) => {
      const gate: (() => void)[] = [];
      const client = {
        listUsageReports: () => new Promise((resolve) => gate.push(() => resolve({ reports }))),
        subscribeUsageReportChanges: () => () => {},
      } as unknown as RenDaemonClient;
      return { client, open: () => gate.splice(0).forEach((release) => release()) };
    };
    const failed: UsageReportEntry = {
      ...report("copilot"),
      report: { status: "error", error: "Signed out" },
    };
    const primary = makeClient([report("codex"), failed]);
    const gpu = makeClient([report("claude")]);
    const mount = (peerOpen: boolean) =>
      createRoot((d) => {
        dispose = d;
        const [connected, setConnected] = createSignal(peerOpen);
        const [expected, setExpected] = createSignal(true);
        const store = createUsageStore({
          getClient: () => primary.client,
          clientEpoch: () => 1,
          connState: () => "connected",
          getPeers: () =>
            connected() ? [{ serverId: "srv_gpu", hostLabel: "GPU", client: gpu.client }] : [],
          isPeerExpected: expected,
        });
        return {
          store,
          setConnected,
          setExpected,
          shown: () => store.reports().map((entry) => [entry.sourceId, entry.hostLabel ?? null]),
        };
      });
    const first = mount(true);
    expect([first.store.loaded(), first.shown()]).toEqual([false, []]);
    flush();
    primary.open();
    gpu.open();
    await settle();
    expect(first.shown()).toEqual([
      ["claude", "GPU"],
      ["codex", null],
      ["copilot", null],
    ]);
    dispose();

    const second = mount(false);
    expect([second.store.loaded(), second.shown()]).toEqual([
      true,
      [
        ["claude", "GPU"],
        ["codex", null],
      ],
    ]);
    second.setConnected(true);
    flush();
    expect(second.shown()).toEqual([
      ["claude", "GPU"],
      ["codex", null],
    ]);
    second.setConnected(false);
    flush();
    second.setExpected(false);
    flush();
    expect(second.shown()).toEqual([["codex", null]]);
    dispose();

    saved.set(
      "ren.usageReports.v1",
      JSON.stringify({
        primary: [
          { id: "x" },
          { ...report("codex"), report: { status: "available", windows: null } },
          report("claude"),
        ],
        peers: { a: null },
      }),
    );
    expect(mount(false).shown()).toEqual([["claude", null]]);
    dispose();

    const unnamed = {
      ...report("codex"),
      report: { status: "available", windows: [{ remainingPct: 90, summary: true }] },
    };
    const mislabeled = { ...report("codex"), account: { label: 7 } };
    const misplaced = [{ hostLabel: 7 }, { rawReportId: 7 }].map((extra) => ({
      ...report("codex"),
      ...extra,
    }));
    saved.set(
      "ren.usageReports.v1",
      JSON.stringify({
        primary: [unnamed, mislabeled, ...misplaced],
        peers: { srv_gpu: { hostLabel: "GPU", reports: [report("claude")] } },
      }),
    );
    const peerOnly = mount(false);
    flush();
    expect([peerOnly.store.loaded(), peerOnly.store.refreshingAll(), peerOnly.shown()]).toEqual([
      true,
      true,
      [["claude", "GPU"]],
    ]);
    peerOnly.setExpected(false);
    flush();
    expect(peerOnly.shown()).toEqual([]);
    dispose();
    flush();
    expect(mount(false).shown()).toEqual([]);
  });

  it("syncs its clock on demand while the menu is closed", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.parse("2026-12-14T04:00:00Z"));
      const { store } = setup();
      const before = store.nowMs();
      vi.setSystemTime(Date.parse("2026-12-14T04:04:00Z"));
      expect(store.nowMs()).toBe(before);
      store.syncClock();
      flush();
      expect(store.nowMs()).toBe(Date.parse("2026-12-14T04:04:00Z"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("cleans up primary and peer subscriptions on root disposal and keeps peer subs isolated from directory label/retry updates", async () => {
    const primaryRelease = vi.fn();
    const peerRelease = vi.fn();
    const peerSubscribe = vi.fn(() => peerRelease);
    const peerList = vi.fn(async () => ({ reports: [report("claude")] }));
    const primaryClient = {
      listUsageReports: vi.fn(async () => ({ reports: [report("codex")] })),
      subscribeUsageReportChanges: vi.fn(() => primaryRelease),
    } as unknown as RenDaemonClient;
    const peerClient = {
      listUsageReports: peerList,
      subscribeUsageReportChanges: peerSubscribe,
    } as unknown as RenDaemonClient;

    let setHostDirTick!: (v: number) => void;
    let setExpected!: (v: boolean) => void;
    let setPeersOpen!: (v: boolean) => void;
    let peerClientReads = 0;
    const { store, cleanup } = createRoot((d) => {
      const [peersOpen, _setPeersOpen] = createSignal(true);
      const [expected, _setExpected] = createSignal(true);
      const [hostDirTick, _setHostDirTick] = createSignal(0);
      setPeersOpen = _setPeersOpen;
      setExpected = _setExpected;
      setHostDirTick = _setHostDirTick;
      const store = createUsageStore({
        getClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        getPeers: () => {
          if (!peersOpen()) return [];
          return [
            {
              serverId: "srv_gpu",
              get hostLabel() {
                return hostDirTick() >= 2 ? "GPU Renamed" : "GPU";
              },
              get client() {
                peerClientReads++;
                return peerClient;
              },
            },
          ];
        },
        isPeerExpected: () => {
          hostDirTick();
          return expected();
        },
      });
      return { store, cleanup: d };
    });
    flush();
    dispose = cleanup;
    await settle();
    expect(store.reports().map((entry) => [entry.sourceId, entry.hostLabel ?? null])).toEqual([
      ["claude", "GPU"],
      ["codex", null],
    ]);

    expect(peerList).toHaveBeenCalledOnce();
    peerClientReads = 0;
    const peerSubCallsBefore = peerSubscribe.mock.calls.length;
    const peerListCallsBefore = peerList.mock.calls.length;
    setHostDirTick(1);
    flush();
    setHostDirTick(2);
    flush();
    expect([peerClientReads, peerSubscribe.mock.calls.length, peerList.mock.calls.length]).toEqual([
      0,
      peerSubCallsBefore,
      peerListCallsBefore,
    ]);
    expect(store.reports().map((entry) => [entry.sourceId, entry.hostLabel ?? null])).toEqual([
      ["claude", "GPU Renamed"],
      ["codex", null],
    ]);

    setPeersOpen(false);
    flush();
    setHostDirTick(3);
    flush();
    expect([peerClientReads, peerSubscribe.mock.calls.length]).toEqual([0, peerSubCallsBefore]);
    expect(store.reports().map((entry) => entry.sourceId)).toEqual(["claude", "codex"]);

    setExpected(false);
    flush();
    expect(store.reports().map((entry) => entry.sourceId)).toEqual(["codex"]);

    cleanup();
    dispose = () => {};
    expect(primaryRelease).toHaveBeenCalledOnce();
    expect(peerRelease).toHaveBeenCalledOnce();
  });

  it("keeps primaryReports honest for Settings auth while reports adopts a healthy peer reading", async () => {
    const primaryRejected: UsageReportEntry = {
      id: "codex:acct-shared",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: { label: "sam@example.com" },
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
      },
    };
    const peerHealthy: UsageReportEntry = {
      id: "codex:acct-shared",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: { label: "sam@example.com" },
      fetchedAt: "2026-12-14T04:05:01.000Z",
      successfulAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 100, usedPct: 0 }],
      },
    };
    const primaryClient = {
      listUsageReports: vi.fn(async () => ({ reports: [primaryRejected] })),
      subscribeUsageReportChanges: vi.fn(() => () => {}),
    } as unknown as RenDaemonClient;
    const peerClient = {
      listUsageReports: vi.fn(async () => ({ reports: [peerHealthy] })),
      subscribeUsageReportChanges: vi.fn(() => () => {}),
    } as unknown as RenDaemonClient;
    const { store, cleanup } = createRoot((d) => ({
      store: createUsageStore({
        getClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        getPeers: () => [{ serverId: "srv_mini", hostLabel: "mini", client: peerClient }],
      }),
      cleanup: d,
    }));
    dispose = cleanup;
    flush();
    await settle();

    expect(store.reports()).toHaveLength(1);
    expect(store.reports()[0]?.report.status).toBe("available");
    expect(store.reports()[0]?.id).toBe("codex:acct-shared");

    expect(store.primaryReports()).toHaveLength(1);
    expect(store.primaryReports()[0]?.report).toEqual(primaryRejected.report);
    expect(
      evaluateAccountAuthStatus({
        account: { id: "codex", parentHarnessId: "codex" },
        harnesses: [
          {
            provider: "codex",
            label: "Codex",
            status: "ready",
            authStatus: "ready",
            error: null,
            modelCount: 1,
            enabled: true,
          },
        ],
        usageReports: store.primaryReports(),
        parentHarnessByAccountId: new Map(),
      }),
    ).toEqual({ kind: "error", message: "Access rejected (401)" });

    cleanup();
    dispose = () => {};
  });
});
