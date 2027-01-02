import { flush, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessKeyMode, HarnessKeyView } from "@ren/protocol/ren/credentials";
import type { DaemonRpcClient } from "../daemon/daemonRpc";
import {
  findExhaustedQuotaWindow,
  API_KEY_SPANS_LABEL,
  parseApiKeySpans,
  serializeApiKeySpans,
} from "./apiKeyFallback";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../harnesses/accountRegistry";
import { createModeSwitch } from "./apiKeyModeSwitch";
import { createAntigravityKeyStore, createClaudeKeyStore, type ApiKeyThread } from "./apiKeyStore";
import { fakeKeyHost, type FakeKeyState } from "../../test/fakeKeyHost";
import type { UsageReportEntry } from "./usageReconcile";

const START = Date.parse("2026-12-18T12:00:00.000Z");

interface Thread extends ApiKeyThread {
  createdAt: string;
}

const agyThread = (id: string, patch: Partial<Thread> = {}): Thread => ({
  id,
  provider: "antigravity",
  status: "idle",
  labels: {},
  createdAt: "2026-12-18T09:00:00.000Z",
  updatedAt: "2026-12-18T11:59:00.000Z",
  ...patch,
});
const claudeThread = (id: string, patch: Partial<ApiKeyThread> = {}): ApiKeyThread => ({
  id,
  provider: "claude",
  status: "idle",
  labels: {},
  updatedAt: "2026-12-18T11:00:00.000Z",
  archivedAt: null,
  workspaceId: "ws-1",
  ...patch,
});
const openSpan = {
  [API_KEY_SPANS_LABEL]: serializeApiKeySpans([{ from: "2026-12-18T11:00:00.000Z" }]),
};

const withKey = (): FakeKeyState => ({ key: "AIzaSyKEY1234", mode: "subscription" });
const onKey = (): FakeKeyState => ({ key: "AIzaSyKEY1234", mode: "key" });

describe("apiKeyStore", () => {
  const disposers: (() => void)[] = [];
  beforeEach(() => vi.useFakeTimers({ now: START }));
  afterEach(() => {
    disposers.splice(0).forEach((d) => d());
    vi.useRealTimers();
  });
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  const setupAgy = (
    initialThreads: Thread[],
    server: FakeKeyState = { key: null, mode: "subscription" },
  ) => {
    const host = fakeKeyHost("antigravity", server);
    const order: string[] = [];
    const [connected, setConnected] = createSignal(true);
    const [threads, setThreads] = createSignal<Thread[]>(initialThreads);
    const reportsValue: UsageReportEntry[] = [];
    const reports = () => reportsValue;
    const refreshThread = vi.fn(async (id: string) => {
      order.push(`refresh:${id}:${server.mode}`);
    });
    const updateThreadLabels = vi.fn(async (id: string, labels: Record<string, string>) => {
      order.push(`labels:${id}`);
      setThreads((list) =>
        list.map((t) => (t.id === id ? { ...t, labels: { ...t.labels, ...labels } } : t)),
      );
    });
    const sendText = vi.fn(async (id: string, text: string) => {
      order.push(`send:${id}:${text}`);
    });
    const listThreads = vi.fn(async () => {
      order.push("list");
      return untrack(threads);
    });
    const store = createRoot((d) => {
      disposers.push(d);
      return createAntigravityKeyStore({
        client: () => host,
        connected,
        now: () => Date.now(),
        listThreads,
        threads,
        reports,
        refreshThread,
        updateThreadLabels,
        refreshUsage: vi.fn(),
        sendText,
      });
    });
    flush();
    return {
      store,
      server,
      setConnected,
      order,
      listThreads,
      refreshThread,
      updateThreadLabels,
      sendText,
      refreshed: () => refreshThread.mock.calls.map(([id]) => id),
      labelsOf: (id: string) => threads().find((t) => t.id === id)!.labels,
    };
  };

  it("saves a key, shows the daemon's own words when it is rejected, and loads once the host connects", async () => {
    const t = setupAgy([]);
    await settle();
    await t.store.saveKey("AIzaSyKEY1234");
    expect(t.store.view()).toEqual({
      hasKey: true,
      hint: "…1234",
      mode: "subscription",
      keySince: null,
    });
    await expect(t.store.saveKey("bad-key-0000")).rejects.toThrow(
      new Error("Gemini rejected the API key."),
    );

    t.setConnected(false);
    flush();
    t.server.key = null;
    await expect(t.store.load()).rejects.toThrow("Not connected to the primary host.");
    expect(t.store.view()?.hasKey).toBe(true);
    t.setConnected(true);
    await settle();
    expect([t.store.view()?.hasKey, t.store.loadError()]).toEqual([false, null]);
  });

  it("continues local Antigravity threads once, rejects non-local/other harnesses, and keeps error without switching off on reload/send failure", async () => {
    const t = setupAgy(
      [
        agyThread("a", { status: "error" }),
        agyThread("c", { provider: "claude" }),
        agyThread("srv_p:a"),
      ],
      withKey(),
    );
    await settle();
    for (const id of ["c", "srv_p:a", "missing"]) {
      await expect(
        t.store.continueThread({ threadId: id, turnKey: "t1", after: null }),
      ).rejects.toThrow("Only Antigravity threads on the primary host");
    }
    expect(t.server.mode).toBe("subscription");

    await t.store.continueThread({ threadId: "a", turnKey: "t1", after: null });
    expect(t.order).toEqual(["refresh:a:key", "labels:a", "send:a:continue"]);
    expect(parseApiKeySpans(t.labelsOf("a"))).toEqual([{ from: "2026-12-18T12:00:00.000Z" }]);

    const fail = setupAgy([agyThread("a")], withKey());
    fail.refreshThread.mockRejectedValueOnce(new Error("gone"));
    await settle();
    await fail.store.continueThread({ threadId: "a", turnKey: "t1", after: null });
    const failCont = fail.store.continuation("a");
    expect([
      failCont?.kind === "error" ? failCont.error : null,
      fail.server.mode,
      fail.sendText.mock.calls.length,
    ]).toEqual(["gone", "key", 0]);

    const dedupe = setupAgy([agyThread("a", { status: "error" })], withKey());
    const dedupeGate = Promise.withResolvers<void>();
    dedupe.refreshThread.mockImplementationOnce(() => dedupeGate.promise);
    await settle();
    const first = dedupe.store.continueThread({ threadId: "a", turnKey: "turn-1", after: null });
    await settle();
    expect(dedupe.store.continuation("a")).toEqual({ kind: "busy", turnKey: "turn-1" });
    await dedupe.store.continueThread({ threadId: "a", turnKey: "turn-1-remounted", after: null });
    dedupeGate.resolve();
    await first;
    expect(dedupe.refreshThread).toHaveBeenCalledTimes(1);
    expect(dedupe.sendText).toHaveBeenCalledTimes(1);
  });

  it("switches Antigravity mode, restarts open threads, closes/opens spans, retries only failed threads, and serializes with in-flight continue", async () => {
    const t = setupAgy(
      [
        agyThread("a", { labels: openSpan }),
        agyThread("b", { status: "running" }),
        agyThread("closed", { status: "closed", labels: openSpan }),
        agyThread("claude", { provider: "claude", labels: openSpan }),
      ],
      onKey(),
    );
    await settle();
    expect(await t.store.planModeSwitch()).toEqual({ restart: 2, busy: 1 });
    t.order.length = 0;
    await t.store.switchMode("subscription");
    expect(t.order).toEqual([
      "list",
      "refresh:a:subscription",
      "labels:a",
      "refresh:b:subscription",
      "labels:closed",
    ]);
    expect(parseApiKeySpans(t.labelsOf("a"))[0]?.to).toBe("2026-12-18T12:00:00.000Z");
    expect(parseApiKeySpans(t.labelsOf("claude"))[0]?.to).toBeUndefined();

    const partial = setupAgy(
      [agyThread("a", { labels: openSpan }), agyThread("b", { labels: openSpan })],
      onKey(),
    );
    partial.refreshThread.mockImplementationOnce(async () => {
      throw new Error("gone");
    });
    await settle();
    await partial.store.switchMode("subscription");
    expect([partial.store.switchFailure()?.target, partial.labelsOf("a")]).toEqual([
      "subscription",
      openSpan,
    ]);
    partial.refreshThread.mockClear();
    await partial.store.retrySwitch();
    expect([partial.refreshed(), partial.store.switchFailure()]).toEqual([["a"], null]);

    const backOnKey = setupAgy([agyThread("a", { labels: openSpan })], onKey());
    backOnKey.refreshThread.mockRejectedValueOnce(new Error("Thread is gone"));
    await settle();
    await backOnKey.store.switchMode("subscription");
    backOnKey.server.mode = "key";
    backOnKey.refreshThread.mockClear();
    await expect(backOnKey.store.retrySwitch()).rejects.toThrow(
      "Antigravity is on the API key again.",
    );
    expect(backOnKey.store.switchFailure()).toBeNull();
    expect(backOnKey.refreshThread).not.toHaveBeenCalled();

    const race = setupAgy([agyThread("a", { status: "error" })], onKey());
    race.server.mode = "subscription";
    const gate = Promise.withResolvers<void>();
    race.refreshThread.mockImplementationOnce(async (id) => {
      race.order.push(`refresh:${id}:${race.server.mode}`);
      await gate.promise;
    });
    await settle();
    const cont = race.store.continueThread({ threadId: "a", turnKey: "t1", after: null });
    await settle();
    const sw = race.store.switchMode("subscription");
    await settle();
    expect(race.order).toEqual(["refresh:a:key"]);
    gate.resolve();
    await Promise.all([cont, sw]);
    expect(race.server.mode).toBe("subscription");
  });

  it("removes Antigravity key restarting only when on key, and refuses to switch without a key", async () => {
    const on = setupAgy([agyThread("a", { labels: openSpan })], onKey());
    await settle();
    await on.store.removeKey();
    expect([on.store.view()?.mode, on.refreshed()]).toEqual(["subscription", ["a"]]);

    const noKey = setupAgy([agyThread("a")]);
    await settle();
    await expect(noKey.store.switchMode("key")).rejects.toThrow("Save an API key first.");
  });

  it("scopes Claude mode switches and key removal strictly to local default Claude threads", async () => {
    const order: string[] = [];
    const server: FakeKeyState = { key: "sk-ant-12345678", mode: "subscription" };
    const host = fakeKeyHost("claude", server, order);
    const span = {
      [API_KEY_SPANS_LABEL]: serializeApiKeySpans([{ from: "2026-12-18T10:00:00.000Z" }]),
    };
    let list = [
      claudeThread("c-open", { status: "running" }),
      claudeThread("c-idle"),
      claudeThread("c-closed", { status: "closed", labels: span }),
      claudeThread("c-archived", { archivedAt: "2026-12-18T10:30:00.000Z", labels: span }),
      claudeThread("c-bg", { background: true, status: "running", labels: span }),
      claudeThread("c-no-ws", { workspaceId: undefined, status: "running", labels: span }),
      claudeThread("w-work", { provider: "claude-work", status: "running", labels: span }),
      claudeThread("srv_peer:c-remote", { provider: "claude", status: "running", labels: span }),
      claudeThread("a-agy", { provider: "antigravity", status: "running", labels: span }),
    ];
    const refreshed: string[] = [];
    const labeled: string[] = [];
    const store = createRoot((d) => {
      disposers.push(d);
      return createClaudeKeyStore({
        client: () => host,
        connected: () => true,
        now: () => START,
        listThreads: async () => list,
        threads: () => list,
        reports: () => [],
        refreshThread: async (id) => {
          refreshed.push(id);
        },
        updateThreadLabels: async (id, labels) => {
          labeled.push(id);
          list = list.map((t) => (t.id === id ? { ...t, labels: { ...t.labels, ...labels } } : t));
        },
        refreshUsage: () => {},
        sendText: async () => {},
      });
    });
    await settle();
    expect(await store.planModeSwitch()).toEqual({ restart: 2, busy: 1 });
    await store.switchMode("key");
    expect(refreshed).toEqual(["c-open", "c-idle"]);
    refreshed.length = 0;
    labeled.length = 0;
    await store.removeKey();
    expect(store.view()).toEqual({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    });
    expect(refreshed).toEqual(["c-open", "c-idle"]);
    expect(labeled).toEqual(["c-open", "c-idle", "c-closed", "c-archived"]);
  });

  it("retries only failed Claude thread IDs and rejects continueThread on alternate/remote/background threads", async () => {
    const order: string[] = [];
    const server: FakeKeyState = { key: "sk-ant-12345678", mode: "subscription", failMode: false };
    const host = fakeKeyHost("claude", server, order);
    let list = [
      claudeThread("c-1"),
      claudeThread("c-2"),
      claudeThread("w-work", { provider: "claude-work" }),
      claudeThread("srv_peer:c1"),
      claudeThread("c-bg", { background: true }),
      claudeThread("c-no-ws", { workspaceId: undefined }),
    ];
    const refreshed: string[] = [];
    const refreshedUsage: string[] = [];
    let failSecond = true;
    const personal = {
      id: "claude:1.org-p",
      providerId: "claude",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "sam@p.test" },
      report: { status: "available", windows: [] },
    } as unknown as UsageReportEntry;
    const work = {
      id: "claude:2.org-w",
      providerId: "claude-work",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "sam@w.test" },
      report: { status: "available", windows: [] },
    } as unknown as UsageReportEntry;
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work" },
    ]);
    flush();
    disposers.push(resetRegisteredAlternateAccounts);
    const store = createRoot((d) => {
      disposers.push(d);
      return createClaudeKeyStore({
        client: () => host,
        connected: () => true,
        now: () => START,
        listThreads: async () => list,
        threads: () => list,
        reports: () => [personal, work],
        refreshThread: async (id) => {
          refreshed.push(id);
          order.push(`refresh:${id}`);
          if (id === "c-2" && failSecond) {
            list = list.map((t) => (t.id === "c-2" ? { ...t, status: "closed" } : t));
            throw new Error("boom");
          }
        },
        updateThreadLabels: async (id) => {
          order.push(`label:${id}`);
        },
        refreshUsage: (id) => refreshedUsage.push(id),
        sendText: async (id, text) => {
          order.push(`send:${id}:${text}`);
        },
      });
    });
    await settle();
    for (const threadId of ["w-work", "srv_peer:c1", "c-bg", "c-no-ws", "missing"]) {
      await expect(store.continueThread({ threadId, turnKey: "k1", after: null })).rejects.toThrow(
        "Only threads on the primary host's default Claude Code account can continue on the API key.",
      );
    }
    expect(order).toEqual([]);
    expect(server.mode).toBe("subscription");
    expect(refreshed).toEqual([]);

    await store.switchMode("key");
    expect(store.switchFailure()?.target).toBe("key");
    server.failMode = true;
    await expect(store.switchMode("subscription")).rejects.toThrow("Couldn't save the change.");
    server.failMode = false;
    refreshed.length = 0;
    failSecond = false;
    await store.retrySwitch();
    expect(refreshed).toEqual(["c-2"]);
    expect(store.switchFailure()).toBeNull();

    order.length = 0;
    await store.continueThread({
      threadId: "c-1",
      turnKey: "k2",
      after: "2026-12-18T11:59:00.000Z",
    });
    expect(order).toEqual(["mode:key", "refresh:c-1", "label:c-1", "send:c-1:continue"]);
    expect(refreshedUsage).toEqual(["claude:1.org-p"]);
  });

  it("stays silent on bare visibilitychange and refreshes on reconnect", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    try {
      const server: FakeKeyState = { key: "AIzaSyKEY1234", mode: "subscription" };
      const host = fakeKeyHost("antigravity", server);
      const rpcSpy = vi.spyOn(host.admin, "invokePluginRpc");
      const [connected, setConnected] = createSignal(true);
      const store = createRoot((d) => {
        disposers.push(d);
        return createAntigravityKeyStore({
          client: () => host,
          connected,
          now: () => Date.now(),
          listThreads: async () => [],
          threads: () => [],
          reports: () => [],
          refreshThread: async () => {},
          updateThreadLabels: async () => {},
          refreshUsage: () => {},
          sendText: async () => {},
        });
      });
      await settle();
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(store.view()?.hint).toBe("…1234");

      server.key = "AIzaSyKEY9999";
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      doc.visibilityState = "visible";
      doc.dispatchEvent(new Event("visibilitychange"));
      await settle();
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(store.view()?.hint).toBe("…1234");

      setConnected(false);
      await settle();
      expect(store.view()?.hint).toBe("…1234");
      setConnected(true);
      await settle();
      expect(rpcSpy).toHaveBeenCalledTimes(2);
      expect(store.view()?.hint).toBe("…9999");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("handles NaN resetsAt ordering, overlapping modeSwitch races, host-switch isolation, and removeKey restart gap", async () => {
    const drainMicrotasks = async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };
    const reports: UsageReportEntry[] = [
      {
        id: "antigravity:1",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: {},
        fetchedAt: "2026-12-18T11:00:00.000Z",
        report: {
          status: "available",
          windows: [
            {
              id: "gemini-null",
              label: "Gemini · Null",
              remainingPct: 0,
              resetsAt: null,
              tone: "default",
            },
            {
              id: "gemini-invalid",
              label: "Gemini · Invalid",
              remainingPct: 0,
              resetsAt: "bad-date",
              tone: "default",
            },
            {
              id: "gemini-valid",
              label: "Gemini · Valid",
              remainingPct: 0,
              resetsAt: "2026-12-19T00:00:00.000Z",
              tone: "default",
            },
          ],
        },
      } as unknown as UsageReportEntry,
    ];
    expect(findExhaustedQuotaWindow(reports, START)).toEqual({
      windowId: "gemini-valid",
      resetsAt: "2026-12-19T00:00:00.000Z",
    });

    const invalidOnly: UsageReportEntry[] = [
      {
        id: "antigravity:2",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: {},
        fetchedAt: "2026-12-18T11:00:00.000Z",
        report: {
          status: "available",
          windows: [
            {
              id: "gemini-invalid",
              label: "Gemini · Invalid",
              remainingPct: 0,
              resetsAt: "bad-date",
              tone: "default",
            },
          ],
        },
      } as unknown as UsageReportEntry,
    ];
    expect(findExhaustedQuotaWindow(invalidOnly, START)).toEqual({
      windowId: "gemini-invalid",
      resetsAt: null,
    });

    const plan1 = Promise.withResolvers<{ restart: number; busy: number }>();
    const plan2 = Promise.withResolvers<{ restart: number; busy: number }>();
    let planCalls = 0;
    const switchedTargets: HarnessKeyMode[] = [];
    const ms = createRoot((d) => {
      disposers.push(d);
      return createModeSwitch({
        planModeSwitch: () => (++planCalls === 1 ? plan1.promise : plan2.promise),
        switchMode: async (target) => {
          switchedTargets.push(target);
        },
        busy: () => false,
        switchFailure: () => null,
        retrySwitch: async () => {},
      });
    });
    flush();
    const r1 = ms.request("key");
    const r2 = ms.request("subscription");
    plan2.resolve({ restart: 2, busy: 0 });
    await r2;
    expect(ms.busy()).toBe(true);
    expect(ms.pending()).toEqual({ target: "subscription", restart: 2, busy: 0 });
    plan1.resolve({ restart: 0, busy: 0 });
    await r1;
    expect(ms.busy()).toBe(false);
    expect(ms.pending()).toEqual({ target: "subscription", restart: 2, busy: 0 });
    expect(switchedTargets).toEqual([]);

    const plan3 = Promise.withResolvers<{ restart: number; busy: number }>();
    let calls2 = 0;
    const ms2 = createRoot((d) => {
      disposers.push(d);
      return createModeSwitch({
        planModeSwitch: () => {
          calls2++;
          return plan3.promise;
        },
        switchMode: async (target) => {
          switchedTargets.push(target);
        },
        busy: () => false,
        switchFailure: () => null,
        retrySwitch: async () => {},
      });
    });
    flush();
    const r3 = ms2.request("key");
    ms2.cancel();
    plan3.resolve({ restart: 3, busy: 1 });
    await r3;
    expect(calls2).toBe(1);
    expect(ms2.pending()).toBeNull();
    expect(ms2.busy()).toBe(false);
    expect(switchedTargets).toEqual([]);

    const hostASaveCalls: string[] = [];
    const hostBSaveCalls: string[] = [];
    const hostAGate = Promise.withResolvers<HarnessKeyView>();
    const hostA = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { apiKey?: string };
          if (method === "save") {
            hostASaveCalls.push(input.apiKey ?? "");
            return hostAGate.promise;
          }
          return { hasKey: true, hint: "…AAA1", mode: "subscription", keySince: null };
        },
      } as DaemonRpcClient,
    };
    const hostB = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { apiKey?: string };
          if (method === "save") hostBSaveCalls.push(input.apiKey ?? "");
          return { hasKey: false, hint: null, mode: "subscription", keySince: null };
        },
      } as DaemonRpcClient,
    };
    const [client, setClient] = createSignal<{ admin: DaemonRpcClient } | null>(hostA);
    const isoStore = createRoot((d) => {
      const s = createAntigravityKeyStore({
        client,
        connected: () => true,
        listThreads: async () => [],
        threads: () => [],
        reports: () => [],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
      disposers.push(() => {
        s.dispose();
        d();
      });
      flush();
      return s;
    });
    await settle();
    expect(isoStore.view()?.hint).toBe("…AAA1");
    const saveOnA = isoStore.saveKey("AIzaHostA");
    await drainMicrotasks();
    expect(hostASaveCalls).toEqual(["AIzaHostA"]);
    setClient(hostB);
    await settle();
    expect(isoStore.view()).toEqual({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    });
    hostAGate.resolve({ hasKey: true, hint: "…AAA2", mode: "subscription", keySince: null });
    await expect(saveOnA).rejects.toThrow("Not connected to the primary host.");
    expect(isoStore.view()).toEqual({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    });
    const cancelledBeforeStart = isoStore.saveKey("AIzaQueued");
    setClient(hostA);
    await expect(cancelledBeforeStart).rejects.toThrow("Not connected to the primary host.");
    expect(hostASaveCalls).toEqual(["AIzaHostA"]);
    expect(hostBSaveCalls).toEqual([]);

    const planGateA = Promise.withResolvers<readonly ApiKeyThread[]>();
    let hostAMode: HarnessKeyMode = "subscription";
    let hostBMode: HarnessKeyMode = "subscription";
    const hostAModeCalls: HarnessKeyMode[] = [];
    const hostBModeCalls: HarnessKeyMode[] = [];
    const makePlanHost = (
      hint: string,
      getMode: () => HarnessKeyMode,
      setMode: (m: HarnessKeyMode) => void,
      calls: HarnessKeyMode[],
    ) => ({
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { mode?: HarnessKeyMode };
          if (method === "mode" && input.mode) {
            calls.push(input.mode);
            setMode(input.mode);
            flush();
            return {
              hasKey: true,
              hint,
              mode: getMode(),
              keySince: getMode() === "key" ? "2026-12-18T11:30:00.000Z" : null,
              changed: true,
            };
          }
          return { hasKey: true, hint, mode: getMode(), keySince: null };
        },
      } as DaemonRpcClient,
    });
    const planHostA = makePlanHost(
      "…PLA1",
      () => hostAMode,
      (m) => (hostAMode = m),
      hostAModeCalls,
    );
    const planHostB = makePlanHost(
      "…PLB1",
      () => hostBMode,
      (m) => (hostBMode = m),
      hostBModeCalls,
    );
    const [planClient, setPlanClient] = createSignal<{ admin: DaemonRpcClient } | null>(planHostA);
    let planListCalls = 0;
    const planModeSwitch = createRoot((d) => {
      const s = createAntigravityKeyStore({
        client: planClient,
        connected: () => true,
        listThreads: () => {
          planListCalls++;
          if (planListCalls === 1) return planGateA.promise;
          return Promise.resolve([agyThread("t-b1", { status: "running" })]);
        },
        threads: () => [agyThread("t-b1", { status: "running" })],
        reports: () => [],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
      disposers.push(() => {
        s.dispose();
        d();
      });
      flush();
      return createModeSwitch(s, { harnessLabel: "Antigravity" });
    });
    await settle();
    const staleReq = planModeSwitch.request("key");
    await drainMicrotasks();
    setPlanClient(planHostB);
    await settle();
    planGateA.resolve([]);
    await staleReq;
    expect([hostBModeCalls, hostBMode, planModeSwitch.pending()]).toEqual([
      [],
      "subscription",
      null,
    ]);
    await planModeSwitch.request("key");
    expect(planModeSwitch.pending()).toEqual({ target: "key", restart: 1, busy: 1 });
    setPlanClient(planHostA);
    await settle();
    expect(planModeSwitch.pending()).toBeNull();
    await planModeSwitch.confirm();
    expect([hostAModeCalls, hostBModeCalls]).toEqual([[], []]);

    const refreshGate = Promise.withResolvers<void>();
    const refreshed: string[] = [];
    const race = setupAgy([agyThread("t-race")], withKey());
    race.refreshThread.mockImplementation(async (id) => {
      refreshed.push(`${id}:${race.server.mode}`);
      if (refreshed.length === 1) await refreshGate.promise;
    });
    await settle();
    const sw = race.store.switchMode("key");
    await settle();
    const rem = race.store.removeKey();
    refreshGate.resolve();
    await Promise.all([sw, rem]);
    expect(refreshed).toEqual(["t-race:key", "t-race:subscription"]);
    expect([race.store.busy(), race.store.switching()]).toEqual([false, false]);
  });

  it("coalesces concurrent view loads within the same connection epoch into one RPC", async () => {
    const viewGate = Promise.withResolvers<HarnessKeyView>();
    const invokePluginRpc = vi.fn(() => viewGate.promise);
    const client = { admin: { invokePluginRpc } as unknown as DaemonRpcClient };
    const store = createRoot((d) => {
      disposers.push(d);
      return createClaudeKeyStore({
        client: () => client,
        connected: () => true,
        listThreads: async () => [],
        threads: () => [],
        reports: () => [],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
    });
    flush();
    const extra = store.load();
    expect(invokePluginRpc).toHaveBeenCalledTimes(1);
    const payload: HarnessKeyView = {
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    };
    viewGate.resolve(payload);
    await expect(extra).resolves.toEqual(payload);
    expect(store.view()).toEqual(payload);
  });
});
