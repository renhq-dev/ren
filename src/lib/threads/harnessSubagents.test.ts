import { fakeRoutedClient } from "../../test/fakeDaemon";
import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../daemon/domain";
import { asHostId } from "../daemon/hostRef";
import { selectRunningHarnessSubagents } from "./activeWork";
import type {
  HarnessSubagentInfo,
  HarnessSubagentUpdate,
  DaemonConnState,
  RoutedRenDaemonClient,
} from "../daemon/daemon";
import { createSubagentTimeline } from "./subagentTimeline";
import { createThreadPeek } from "./threadPeek";
import { buildSubagentTree } from "./subagentTree";
import {
  createHarnessSubagentStore,
  createHarnessSubagentTracker,
  findInvokedSubagent,
  formatCompactSubagentModelLabel,
  formatHarnessSubagentModelLabel,
  matchInvokedSubagent,
  selectHarnessSubagents,
  selectThreadIdsWithRunningSubagents,
  sortHarnessSubagents,
  type HarnessSubagentHostClient,
  type HarnessSubagentPeerChannel,
  type HarnessSubagentsByThread,
} from "./harnessSubagents";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import { buildSidebarSections } from "../sidebar/sidebar";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const sub = (id: string, status: HarnessSubagentInfo["status"]): HarnessSubagentInfo => ({
  id,
  harnessId: "claude",
  model: null,
  title: id,
  subtitle: null,
  status,
  cwd: null,
  createdAt: "2026-12-14T06:00:00.000Z",
});
type Lifecycle = NonNullable<Parameters<RoutedRenDaemonClient["subscribeHarnessSubagents"]>[2]>;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setupTracker(initial: HarnessSubagentsByThread = new Map()) {
  let current = initial;
  const requests: string[] = [];
  const settle = new Map<
    string,
    { resolve: (subs: HarnessSubagentInfo[]) => void; reject: (err: Error) => void }
  >();
  const tracker = createHarnessSubagentTracker({
    initial,
    list: (agentId) => (
      requests.push(agentId),
      new Promise((resolve, reject) => settle.set(agentId, { resolve, reject }))
    ),
    onChange: (next) => {
      current = next;
    },
  });
  const statuses = (threads: Thread[]) =>
    Object.fromEntries(
      buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE, {
        waitingThreadIds: selectThreadIdsWithRunningSubagents(threads, current),
      }).inbox.map((n) => [n.thread.id, n.effectiveStatus]),
    );
  return { tracker, requests, settle, statuses, current: () => current };
}

describe("harnessSubagentTracker & selection", () => {
  it("tracks running subagents into sidebar status, keeps needs_input/error/closed precedence, and replays in-flight completions", async () => {
    const { tracker, settle, requests, statuses, current } = setupTracker();
    const threads = [
      makeThread("idle"),
      makeThread("unread", { requiresAttention: true, attentionReason: "finished" }),
      makeThread("blocked", { requiresAttention: true, attentionReason: "permission" }),
      makeThread("failed", { status: "error" }),
      makeThread("closed", { status: "closed" }),
    ];
    tracker.sync(["idle", "unread"]);
    tracker.sync(["idle"]);
    tracker.apply({ kind: "upsert", parentThreadId: "idle", subagent: sub("s1", "completed") });
    settle.get("idle")!.resolve([sub("s1", "running")]);
    settle.get("unread")!.resolve([sub("s2", "running")]);
    await flush();
    expect(requests).toEqual(["idle", "unread"]);
    expect(current().get("idle")).toEqual([sub("s1", "completed")]);

    for (const id of ["blocked", "failed", "closed"])
      tracker.apply({ kind: "upsert", parentThreadId: id, subagent: sub("s", "running") });
    expect(statuses(threads)).toEqual({
      idle: "idle",
      unread: "waiting",
      blocked: "needs_input",
      failed: "failed",
      closed: "idle",
    });
    tracker.apply({ kind: "remove", parentThreadId: "unread", subagentId: "s2" });
    expect(statuses(threads).unread).toBe("finished");
  });

  it("forgets removed parents, ignores their late snapshots and reloads them on return", async () => {
    const { tracker, requests, settle, current } = setupTracker(
      new Map([
        ["gone", [sub("a", "running")]],
        ["closed", [sub("b", "completed")]],
      ]),
    );
    tracker.sync(["gone"]);
    const first = must(settle.get("gone"));
    tracker.retain(new Map([["closed", makeThread("closed", { status: "closed" })]]));
    expect([...current().keys()]).toEqual(["closed"]);
    first.resolve([sub("stale", "running")]);
    await flush();
    expect(current().has("gone")).toBe(false);
    tracker.sync(["gone"]);
    expect(requests).toEqual(["gone", "gone"]);
    must(settle.get("gone")).resolve([sub("fresh", "completed")]);
    await flush();
    expect(current().get("gone")).toEqual([sub("fresh", "completed")]);
  });

  it("retries failed snapshots, sorts running before settled newest-first, and hides running state on closed threads", async () => {
    const stale = new Map([
      ["ended", [sub("s1", "running")]],
      ["unknown", [sub("s2", "running")]],
    ]);
    const { tracker, settle, requests, current } = setupTracker(stale);
    tracker.sync(["ended", "unknown"]);
    settle.get("ended")!.resolve([sub("s1", "completed")]);
    settle.get("unknown")!.reject(new Error("offline"));
    await flush();
    tracker.sync(["ended", "unknown"]);
    expect(requests).toEqual(["ended", "unknown", "unknown"]);
    settle.get("unknown")!.resolve([]);
    await flush();
    expect(current().has("unknown")).toBe(false);

    const byThread = new Map([["p", [sub("stuck", "running"), sub("done", "completed")]]]);
    expect(
      selectHarnessSubagents(makeThread("p", { status: "closed" }), byThread).map((s) => s.id),
    ).toEqual(["done"]);
    expect(selectRunningHarnessSubagents([sub("done", "completed")])).toEqual([]);
    const at = (id: string, status: HarnessSubagentInfo["status"], m: number) => ({
      ...sub(id, status),
      createdAt: `2026-12-14T06:0${m}:00.000Z`,
    });
    expect(
      sortHarnessSubagents([
        at("old", "completed", 1),
        at("r1", "running", 2),
        at("r2", "running", 4),
      ]).map((s) => s.id),
    ).toEqual(["r2", "r1", "old"]);
    expect(
      sortHarnessSubagents([
        at("r1", "running", 2),
        at("r2", "failed", 4),
        at("tie-b", "running", 3),
        at("tie-a", "failed", 3),
      ]).map((s) => s.id),
    ).toEqual(["r2", "tie-a", "tie-b", "r1"]);
  });
});

describe("createHarnessSubagentStore", () => {
  it("loads closed threads on open, surfaces subscription failures in timeline inspector, and recovers on retry", async () => {
    const readies: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    let lifecycle!: Lifecycle;
    const fetched = vi.fn(async () => ({
      requestId: "r",
      parentAgentId: "a",
      subagentId: "a-done",
      provider: "claude",
      direction: "tail",
      epoch: "e1",
      startCursor: null,
      endCursor: null,
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      hasOlder: false,
      hasNewer: false,
      rows: [],
      error: null,
    }));
    const client = fakeRoutedClient({
      listHarnessSubagents: async (id: string) => [sub(`${id}-done`, "completed")],
      subscribeHarnessSubagents: (_apply: unknown, _timeline: unknown, events: Lifecycle) => (
        (lifecycle = events),
        {
          ready: new Promise<void>((resolve, reject) => readies.push({ resolve, reject })),
          release: () => {},
        }
      ),
      fetchHarnessSubagentTimeline: fetched,
    });
    const reconnect = vi.fn();

    await createRoot(async (dispose) => {
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const [activeId, setActiveId] = createSignal("a");
      const [extraId, setExtraId] = createSignal<string | null>(null);
      const store = createHarnessSubagentStore({
        client: () => client,
        clientEpoch: () => 1,
        connState,
        threads: () => [
          makeThread("a"),
          makeThread("shut", { status: "closed" }),
          makeThread("peeked", { status: "closed" }),
        ],
        activeThreadId: activeId,
        extraThreadId: extraId,
        reconnect,
      });
      await flush();
      must(readies[0]).resolve();
      setActiveId("shut");
      setExtraId("peeked");
      await flush();
      expect(store.forThread("shut").map((s) => s.id)).toEqual(["shut-done"]);
      expect(store.forThread("peeked").map((s) => s.id)).toEqual(["peeked-done"]);

      lifecycle.onFailed(null);
      const { timeline, disposeTimeline } = createRoot((disposeTimeline) => ({
        disposeTimeline,
        timeline: createSubagentTimeline({
          client: () => client,
          subscription: () => store.subscription("a"),
          recover: store.recover,
          parentThreadId: () => "a",
          subagentId: () => "a-done",
          onTimeline: store.onTimeline,
        }),
      }));
      await flush();
      expect(timeline()!.state().error).toBe("Couldn't load this subagent.");
      timeline()!.refresh();
      await flush();
      must(readies[1]).resolve();
      await flush();
      expect([fetched.mock.calls.length, timeline()!.state().loaded]).toEqual([1, true]);
      setConnState("error");
      await flush();
      timeline()!.refresh();
      expect(reconnect).toHaveBeenCalledOnce();
      disposeTimeline();
      dispose();
    });
  });

  it("keeps one subscription and its subagents through a reconnect, and relists each host once it is restored", async () => {
    let lifecycle!: Lifecycle;
    let status: HarnessSubagentInfo["status"] = "running";
    const release = vi.fn();
    const subscribe = vi.fn((_apply: unknown, _timeline: unknown, events: Lifecycle) => {
      lifecycle = events;
      return { ready: Promise.resolve(), release };
    });
    const list = vi.fn(async (id: string) => [sub(`${id}-s`, status)]);
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    await createRoot(async (dispose) => {
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const store = createHarnessSubagentStore({
        client: () => client,
        clientEpoch: () => 1,
        connState,
        threads: () => [makeThread("a"), makeThread("srv_gpu:b")],
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      });
      const refreshed: string[] = [];
      store.onTimeline((event) => refreshed.push(event.subagentId));
      await flush();
      expect([...store.runningThreadIds()]).toEqual(["a", "srv_gpu:b"]);

      setConnState("reconnecting");
      await flush();
      expect([[...store.runningThreadIds()], store.subscription("a")]).toEqual([
        ["a", "srv_gpu:b"],
        "pending",
      ]);
      status = "completed";
      list.mockClear();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "ready",
        "pending",
      ]);
      await flush();
      expect([list.mock.calls, [...store.runningThreadIds()]]).toEqual([[["a"]], ["srv_gpu:b"]]);
      lifecycle.onRestored("srv_gpu");
      await flush();
      expect([store.subscription("srv_gpu:b"), store.runningThreadIds().size]).toEqual([
        "ready",
        0,
      ]);
      expect(refreshed).toEqual([]);

      lifecycle.onRestored("srv_gpu");
      expect(refreshed).toEqual(["srv_gpu:b-s"]);
      expect([subscribe.mock.calls.length, release.mock.calls.length]).toEqual([1, 0]);

      lifecycle.onFailed("srv_gpu");
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "ready",
        "failed",
      ]);
      list.mockClear();
      lifecycle.onRestored("srv_gpu");
      await flush();
      expect([store.subscription("srv_gpu:b"), list.mock.calls]).toEqual([
        "ready",
        [["srv_gpu:b"]],
      ]);
      lifecycle.onFailed(null);
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "failed",
        "failed",
      ]);
      lifecycle.onRestored(null);
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "ready",
        "ready",
      ]);
      expect([subscribe.mock.calls.length, release.mock.calls.length]).toEqual([1, 0]);
      dispose();
    });
  });

  it("recovers without a retry when the first subscription failed and a later connection restores it", async () => {
    let lifecycle!: Lifecycle;
    const client = fakeRoutedClient({
      listHarnessSubagents: async (id: string) => [sub(`${id}-s`, "running")],
      subscribeHarnessSubagents: (_apply: unknown, _timeline: unknown, events: Lifecycle) => (
        (lifecycle = events),
        { ready: Promise.reject(new Error("timed out")), release: () => {} }
      ),
    });
    await createRoot(async (dispose) => {
      const store = createHarnessSubagentStore({
        client: () => client,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => [makeThread("a")],
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      });
      await flush();
      expect(store.subscription("a")).toBe("failed");
      lifecycle.onRestored(null);
      await flush();
      expect([store.subscription("a"), [...store.runningThreadIds()]]).toEqual(["ready", ["a"]]);
      dispose();
    });
  });

  it("uses one bulk running summary on boot, lazy-loads only active and peeked threads, and replays in-flight deltas", async () => {
    let applyUpdate!: (event: HarnessSubagentUpdate) => void;
    let resolveSummary!: (value: ReadonlyMap<string, ReadonlySet<string>> | null) => void;
    const list = vi.fn(async (id: string) =>
      id === "t0" ? [sub("s-active", "completed")] : [sub(`${id}-s`, "running")],
    );
    const listRunning = vi.fn(
      () =>
        new Promise<ReadonlyMap<string, ReadonlySet<string>> | null>((resolve) => {
          resolveSummary = resolve;
        }),
    );
    const subscribe = vi.fn((apply: (event: HarnessSubagentUpdate) => void) => {
      applyUpdate = apply;
      return { ready: Promise.resolve(), release: vi.fn() };
    });
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: list,
      listRunningHarnessSubagents: listRunning,
      subscribeHarnessSubagents: subscribe,
    };
    const threads = Array.from({ length: 10 }, (_, i) => makeThread(`t${i}`));

    await createRoot(async (dispose) => {
      const [activeId, setActiveId] = createSignal<string | null>("t0");
      const [extraId, setExtraId] = createSignal<string | null>(null);
      const store = createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => threads,
        activeThreadId: activeId,
        extraThreadId: extraId,
        reconnect: vi.fn(),
      });
      await flush();
      expect(listRunning).toHaveBeenCalledOnce();
      expect(list.mock.calls).toEqual([["t0"]]);

      applyUpdate({ kind: "upsert", parentThreadId: "t2", subagent: sub("s2-done", "completed") });
      applyUpdate({ kind: "upsert", parentThreadId: "t3", subagent: sub("s3-live", "running") });
      applyUpdate({ kind: "upsert", parentThreadId: "t4", subagent: sub("s4-old", "completed") });

      resolveSummary(
        new Map([
          ["t1", new Set(["s1"])],
          ["t2", new Set(["s2-done"])],
          ["t4", new Set(["s4-still"])],
        ]),
      );
      await flush();

      expect([...store.runningThreadIds()].sort()).toEqual(["t1", "t3", "t4"]);
      expect(list.mock.calls).toEqual([["t0"]]);

      applyUpdate({ kind: "remove", parentThreadId: "t1", subagentId: "s1" });
      applyUpdate({ kind: "upsert", parentThreadId: "t4", subagent: sub("s4-still", "completed") });
      await flush();
      expect([...store.runningThreadIds()]).toEqual(["t3"]);

      setExtraId("t5");
      await flush();
      expect(list.mock.calls).toEqual([["t0"], ["t5"]]);
      expect(store.forThread("t5").map((s) => s.id)).toEqual(["t5-s"]);

      setActiveId("t6");
      await flush();
      expect(list.mock.calls).toEqual([["t0"], ["t5"], ["t6"]]);
      dispose();
    });
  });

  it("refreshes running summary on reconnect, drops stale badges for inactive threads, and reloads them on select", async () => {
    let lifecycle!: Lifecycle;
    let runningNow: ReadonlyMap<string, ReadonlySet<string>> = new Map([["t1", new Set(["s1"])]]);
    let t1Status: HarnessSubagentInfo["status"] = "running";
    const list = vi.fn(async (id: string) =>
      id === "t1" ? [sub("s1", t1Status)] : [sub(`${id}-s`, "completed")],
    );
    const listRunning = vi.fn(async () => runningNow);
    const subscribe = (_apply: unknown, _timeline: unknown, events: Lifecycle) => {
      lifecycle = events;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: list,
      listRunningHarnessSubagents: listRunning,
      subscribeHarnessSubagents: subscribe,
    };

    await createRoot(async (dispose) => {
      const [activeId, setActiveId] = createSignal<string | null>("t1");
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const store = createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState,
        threads: () => [makeThread("t0"), makeThread("t1"), makeThread("t2")],
        activeThreadId: activeId,
        reconnect: vi.fn(),
      });
      await flush();
      expect([...store.runningThreadIds()]).toEqual(["t1"]);
      expect(list.mock.calls).toEqual([["t1"]]);

      setActiveId("t0");
      await flush();
      expect(list.mock.calls).toEqual([["t1"], ["t0"]]);

      setConnState("reconnecting");
      await flush();
      expect([...store.runningThreadIds()]).toEqual(["t1"]);

      runningNow = new Map();
      t1Status = "completed";
      list.mockClear();
      listRunning.mockClear();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();

      expect(listRunning).toHaveBeenCalledOnce();
      expect(list.mock.calls).toEqual([["t0"]]);
      expect([...store.runningThreadIds()]).toEqual([]);

      setActiveId("t1");
      await flush();
      expect(list.mock.calls).toEqual([["t0"], ["t1"]]);
      expect(store.forThread("t1")).toEqual([sub("s1", "completed")]);
      dispose();
    });
  });

  it("isolates primary and peer subscriptions on connect/disconnect and falls back per-peer for older daemons", async () => {
    const makeHostStub = (options: {
      running: ReadonlyMap<string, ReadonlySet<string>> | null;
      listImpl?: (id: string) => Promise<HarnessSubagentInfo[]>;
    }) => {
      let apply!: (event: HarnessSubagentUpdate) => void;
      const release = vi.fn();
      const subscribe = vi.fn((onUpdate: (event: HarnessSubagentUpdate) => void) => {
        apply = onUpdate;
        return { ready: Promise.resolve(), release };
      });
      const list = vi.fn(options.listImpl ?? (async (id: string) => [sub(`${id}-s`, "completed")]));
      const listRunning = vi.fn(async () => options.running);
      const client: HarnessSubagentHostClient = {
        listHarnessSubagents: list,
        listRunningHarnessSubagents: listRunning,
        subscribeHarnessSubagents: subscribe,
      };
      return {
        client,
        list,
        listRunning,
        subscribe,
        release,
        emit: (event: HarnessSubagentUpdate) => apply(event),
      };
    };

    const primary = makeHostStub({ running: new Map([["p-bg", new Set(["sp"])]]) });
    const modernPeer = makeHostStub({ running: new Map([["m-bg", new Set(["sm"])]]) });
    const legacyPeer = makeHostStub({
      running: null,
      listImpl: async (id) => [sub(`${id}-legacy`, id === "l-run" ? "running" : "completed")],
    });
    const gpuId = asHostId("srv_gpu");
    const oldId = asHostId("srv_old");

    await createRoot(async (dispose) => {
      const [peers, setPeers] = createSignal<readonly HarnessSubagentPeerChannel[]>([]);
      const [threads, setThreads] = createSignal<Thread[]>([
        makeThread("p-active"),
        makeThread("p-bg"),
      ]);
      const store = createHarnessSubagentStore({
        client: () => null,
        primaryClient: () => primary.client,
        peerChannels: peers,
        primaryHostId: () => asHostId("srv_mac"),
        clientEpoch: () => 1,
        connState: () => "connected",
        threads,
        activeThreadId: () => "p-active",
        reconnect: vi.fn(),
      });
      await flush();

      expect(primary.subscribe).toHaveBeenCalledTimes(1);
      expect(primary.release).toHaveBeenCalledTimes(0);
      expect(primary.listRunning).toHaveBeenCalledTimes(1);
      expect(primary.list.mock.calls).toEqual([["p-active"]]);
      expect([...store.runningThreadIds()]).toEqual(["p-bg"]);

      setThreads([
        makeThread("p-active"),
        makeThread("p-bg"),
        makeThread("srv_gpu:m-idle"),
        makeThread("srv_gpu:m-bg"),
      ]);
      setPeers([{ hostId: gpuId, client: modernPeer.client }]);
      await flush();

      expect(primary.subscribe).toHaveBeenCalledTimes(1);
      expect(primary.release).toHaveBeenCalledTimes(0);
      expect(primary.listRunning).toHaveBeenCalledTimes(1);
      expect(primary.list.mock.calls).toEqual([["p-active"]]);
      expect(modernPeer.subscribe).toHaveBeenCalledTimes(1);
      expect(modernPeer.listRunning).toHaveBeenCalledTimes(1);
      expect(modernPeer.list.mock.calls).toEqual([]);
      expect([...store.runningThreadIds()].sort()).toEqual(["p-bg", "srv_gpu:m-bg"]);

      setThreads([
        makeThread("p-active"),
        makeThread("p-bg"),
        makeThread("srv_gpu:m-idle"),
        makeThread("srv_gpu:m-bg"),
        makeThread("srv_old:l-idle"),
        makeThread("srv_old:l-run"),
      ]);
      setPeers([
        { hostId: gpuId, client: modernPeer.client },
        { hostId: oldId, client: legacyPeer.client },
      ]);
      await flush();

      expect(primary.subscribe).toHaveBeenCalledTimes(1);
      expect(primary.release).toHaveBeenCalledTimes(0);
      expect(modernPeer.subscribe).toHaveBeenCalledTimes(1);
      expect(modernPeer.release).toHaveBeenCalledTimes(0);
      expect(legacyPeer.listRunning).toHaveBeenCalledTimes(1);
      expect(legacyPeer.list.mock.calls.map(([id]) => id).sort()).toEqual(["l-idle", "l-run"]);
      expect([...store.runningThreadIds()].sort()).toEqual([
        "p-bg",
        "srv_gpu:m-bg",
        "srv_old:l-run",
      ]);

      modernPeer.emit({ kind: "upsert", parentThreadId: "m-bg", subagent: sub("sm", "completed") });
      await flush();
      expect([...store.runningThreadIds()].sort()).toEqual(["p-bg", "srv_old:l-run"]);

      setPeers([{ hostId: oldId, client: legacyPeer.client }]);
      await flush();
      expect(modernPeer.release).toHaveBeenCalledTimes(1);
      expect(primary.release).toHaveBeenCalledTimes(0);
      expect(legacyPeer.release).toHaveBeenCalledTimes(0);
      expect(store.subscription("srv_gpu:m-idle")).toBe("pending");
      expect(store.subscription("p-active")).toBe("ready");
      expect(store.subscription("srv_old:l-run")).toBe("ready");
      dispose();
    });
  });

  it("batch-loads displayed tree descendants and switcher threads (including settled subagents) and reconciles live deltas", async () => {
    let applyUpdate!: (event: HarnessSubagentUpdate) => void;
    let resolveSwitcherBatch!: (value: ReadonlyMap<string, HarnessSubagentInfo[]> | null) => void;
    const list = vi.fn(async (id: string) => [sub(`${id}-single`, "completed")]);
    const listBatch = vi.fn(async (ids: readonly string[]) => {
      if (ids.includes("c")) {
        return new Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>((resolve) => {
          resolveSwitcherBatch = resolve;
        });
      }
      return new Map<string, HarnessSubagentInfo[]>([
        ["a", [sub("sa-done", "completed")]],
        ["b", [sub("sb-run", "running"), sub("sb-done", "completed")]],
      ]);
    });
    const listRunning = vi.fn(async () => new Map([["b", new Set(["sb-run"])]]));
    const subscribe = (apply: (event: HarnessSubagentUpdate) => void) => {
      applyUpdate = apply;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: list,
      listHarnessSubagentsBatch: listBatch,
      listRunningHarnessSubagents: listRunning,
      subscribeHarnessSubagents: subscribe,
    };
    const threads = [
      makeThread("a"),
      makeThread("b", { labels: { [PARENT_AGENT_ID_LABEL]: "a" } }),
      makeThread("c"),
      makeThread("d", { status: "closed" }),
    ];

    await createRoot(async (dispose) => {
      const store = createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => threads,
        activeThreadId: () => "a",
        extraThreadIds: () => ["a", "b"],
        reconnect: vi.fn(),
      });
      await flush();

      expect(list).not.toHaveBeenCalled();
      expect(listBatch.mock.calls).toEqual([[["a", "b"]]]);
      expect(store.forThread("b").map((s) => `${s.id}:${s.status}`)).toEqual([
        "sb-run:running",
        "sb-done:completed",
      ]);

      const { inbox } = buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE, {
        waitingThreadIds: store.runningThreadIds(),
      });
      const nodeById = new Map<string, (typeof inbox)[number]>();
      const indexNodes = (nodes: readonly (typeof inbox)[number][]) => {
        for (const node of nodes) {
          nodeById.set(node.thread.id, node);
          indexNodes(node.children);
        }
      };
      indexNodes(inbox);
      const tree = buildSubagentTree({
        nodeById,
        threadId: "a",
        harnessForThread: store.forThread,
      });
      expect(
        tree.activeEntries
          .filter((entry) => entry.kind === "harness")
          .map((entry) => `${entry.parentThreadId}:${entry.subagent.id}`),
      ).toEqual(["b:sb-run"]);
      expect(
        tree.completedEntries.map((entry) => `${entry.parentThreadId}:${entry.subagent.id}`),
      ).toEqual(["a:sa-done", "b:sb-done"]);

      store.setAllThreadsRequired(true);
      await flush();
      expect(listBatch.mock.calls).toEqual([[["a", "b"]], [["c", "d"]]]);

      applyUpdate({ kind: "upsert", parentThreadId: "c", subagent: sub("sc-live", "running") });
      resolveSwitcherBatch(
        new Map([
          ["c", [sub("sc-old", "completed")]],
          ["d", [sub("sd-old", "completed"), sub("sd-stuck", "running")]],
        ]),
      );
      await flush();

      expect(store.forThread("c").map((s) => `${s.id}:${s.status}`)).toEqual([
        "sc-old:completed",
        "sc-live:running",
      ]);
      expect(store.forThread("d").map((s) => `${s.id}:${s.status}`)).toEqual(["sd-old:completed"]);
      expect([...store.runningThreadIds()].sort()).toEqual(["b", "c"]);
      dispose();
    });
  });

  it("keeps the parent of a peeked unlisted harness subagent focused and refetched on reconnect", async () => {
    let lifecycle!: Lifecycle;
    const emit = vi.fn<(event: HarnessSubagentUpdate) => void>();
    const list = vi.fn(async (id: string) => [sub(`${id}-sub`, "running")]);
    const listBatch = vi.fn(
      async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, [sub(`${id}-sub`, "running")]])),
    );
    const listRunning = vi.fn(
      async () =>
        new Map([
          ["a", new Set(["a-sub"])],
          ["b", new Set(["b-sub"])],
        ]),
    );
    const subscribe = (
      apply: (event: HarnessSubagentUpdate) => void,
      _timeline: unknown,
      events: Lifecycle,
    ) => {
      emit.mockImplementation(apply);
      lifecycle = events;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: list,
      listHarnessSubagentsBatch: listBatch,
      listRunningHarnessSubagents: listRunning,
      subscribeHarnessSubagents: subscribe,
    };

    await createRoot(async (dispose) => {
      const peek = createThreadPeek();
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const store = createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState,
        threads: () => [makeThread("a")],
        activeThreadId: () => "a",
        extraThreadId: () => peek.presentedTargetId(),
        reconnect: vi.fn(),
      });
      await flush();

      peek.peek("b");
      peek.peekHarness("b", "b-sub");
      await flush();
      expect(peek.threadId()).toBeNull();
      expect(peek.presentedTargetId()).toBe("b");
      expect(store.forThread("b").map((s) => s.id)).toEqual(["b-sub"]);

      emit({ kind: "upsert", parentThreadId: "b", subagent: sub("b-sub", "completed") });
      await flush();
      expect(store.forThread("b")[0]?.status).toBe("completed");
      expect(store.runningThreadIds().has("b")).toBe(false);
      list.mockClear();
      listBatch.mockClear();
      setConnState("reconnecting");
      await flush();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();

      expect(listBatch.mock.calls).toEqual([[["a", "b"]]]);
      expect(store.forThread("b").map((s) => s.id)).toEqual(["b-sub"]);
      peek.close();
      await flush();
      emit({ kind: "upsert", parentThreadId: "b", subagent: sub("late", "running") });
      await flush();
      expect(store.forThread("b")).toEqual([]);
      peek.peek("b");
      await flush();
      expect(list).toHaveBeenCalledExactlyOnceWith("b");
      expect(store.forThread("b").map((s) => s.id)).toEqual(["b-sub"]);
      dispose();
    });
  });

  it("re-evaluates running-summary support on restore after a legacy daemon upgrades", async () => {
    let lifecycle!: Lifecycle;
    let upgraded = false;
    const list = vi.fn(async (id: string) => [
      sub(`${id}-s`, id === "t2" ? "running" : "completed"),
    ]);
    const listRunning = vi.fn(async () => (upgraded ? new Map([["t2", new Set(["t2-s"])]]) : null));
    const listBatch = vi.fn(async (ids: readonly string[]) =>
      upgraded ? new Map(ids.map((id) => [id, [sub(`${id}-s`, "completed")]])) : null,
    );
    const subscribe = (_apply: unknown, _timeline: unknown, events: Lifecycle) => {
      lifecycle = events;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: list,
      listHarnessSubagentsBatch: listBatch,
      listRunningHarnessSubagents: listRunning,
      subscribeHarnessSubagents: subscribe,
    };

    await createRoot(async (dispose) => {
      const [activeId, setActiveId] = createSignal<string | null>("t0");
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const store = createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState,
        threads: () => [makeThread("t0"), makeThread("t1"), makeThread("t2")],
        activeThreadId: activeId,
        reconnect: vi.fn(),
      });
      await flush();

      expect(listRunning).toHaveBeenCalledTimes(1);
      expect(list.mock.calls.map(([id]) => id).sort()).toEqual(["t0", "t1", "t2"]);
      expect([...store.runningThreadIds()]).toEqual(["t2"]);

      upgraded = true;
      list.mockClear();
      listBatch.mockClear();
      listRunning.mockClear();
      setConnState("reconnecting");
      await flush();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();

      expect(listRunning).toHaveBeenCalledTimes(1);
      expect(list.mock.calls).toEqual([["t0"]]);
      expect(listBatch).not.toHaveBeenCalled();
      expect([...store.runningThreadIds()]).toEqual(["t2"]);

      setActiveId("t1");
      await flush();
      expect(list.mock.calls).toEqual([["t0"], ["t1"]]);
      dispose();
    });
  });

  it("preserves new selection, peek, and switcher demand issued while a restore running summary is pending", async () => {
    let lifecycle!: Lifecycle;
    let resolveSummary!: (value: ReadonlyMap<string, ReadonlySet<string>> | null) => void;
    let resolveB!: (value: HarnessSubagentInfo[]) => void;
    let resolveC!: (value: HarnessSubagentInfo[]) => void;
    let deferRestore = false;
    const list = vi.fn((id: string) => {
      if (deferRestore && id === "b") {
        return new Promise<HarnessSubagentInfo[]>((resolve) => {
          resolveB = resolve;
        });
      }
      if (deferRestore && id === "c") {
        return new Promise<HarnessSubagentInfo[]>((resolve) => {
          resolveC = resolve;
        });
      }
      return Promise.resolve([sub(`${id}-s`, "completed")]);
    });
    const listBatch = vi.fn(
      async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, [sub(`${id}-batch`, "completed")]])),
    );
    const listRunning = vi.fn(() => {
      if (!deferRestore)
        return Promise.resolve<ReadonlyMap<string, ReadonlySet<string>> | null>(new Map());
      return new Promise<ReadonlyMap<string, ReadonlySet<string>> | null>((resolve) => {
        resolveSummary = resolve;
      });
    });
    const subscribe = (_apply: unknown, _timeline: unknown, events: Lifecycle) => {
      lifecycle = events;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: list,
      listHarnessSubagentsBatch: listBatch,
      listRunningHarnessSubagents: listRunning,
      subscribeHarnessSubagents: subscribe,
    };

    await createRoot(async (dispose) => {
      const [activeId, setActiveId] = createSignal<string | null>("a");
      const [extraId, setExtraId] = createSignal<string | null>(null);
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const store = createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState,
        threads: () => [makeThread("a"), makeThread("b"), makeThread("c"), makeThread("d")],
        activeThreadId: activeId,
        extraThreadId: extraId,
        reconnect: vi.fn(),
      });
      await flush();
      expect(list.mock.calls).toEqual([["a"]]);

      deferRestore = true;
      list.mockClear();
      listBatch.mockClear();
      setConnState("reconnecting");
      await flush();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();
      expect(list.mock.calls).toEqual([["a"]]);

      setActiveId("b");
      await flush();
      setExtraId("c");
      await flush();
      expect(list.mock.calls).toEqual([["a"], ["b"], ["c"]]);

      resolveSummary(new Map([["b", new Set(["b-fresh"])]]));
      await flush();

      resolveB([sub("b-fresh", "running")]);
      resolveC([sub("c-fresh", "completed")]);
      await flush();
      expect(store.forThread("b").map((s) => s.id)).toEqual(["b-fresh"]);
      expect(store.forThread("c").map((s) => s.id)).toEqual(["c-fresh"]);

      list.mockClear();
      listBatch.mockClear();
      setActiveId("a");
      setExtraId(null);
      await flush();
      setConnState("reconnecting");
      await flush();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();

      store.setAllThreadsRequired(true);
      await flush();
      expect(listBatch.mock.calls).toEqual([[["b", "c", "d"]]]);
      resolveSummary(null);
      await flush();
      expect(list.mock.calls).toEqual([["a"]]);
      expect(store.forThread("d").map((s) => s.id)).toEqual(["d-batch"]);
      dispose();
    });
  });

  it("matches native Antigravity subsessions by child session, then tool call, and nothing else", () => {
    const native = (detail: Record<string, unknown>, callId: string) =>
      ({
        key: "k",
        type: "tool_call",
        name: "invoke_subagent",
        status: "running",
        callId,
        detail: { type: "sub_agent", log: "", ...detail },
      }) satisfies Parameters<typeof matchInvokedSubagent>[0];
    const subs = [
      { ...sub("conv-1", "running"), title: "Check hello.txt", toolCallId: "call_inv_1" },
      { ...sub("conv-2", "completed"), title: "Check hello.txt", toolCallId: null },
      { ...sub("disk-3", "running"), title: "Auditor", toolCallId: null },
    ];
    expect(
      matchInvokedSubagent(
        native(
          { subAgentType: "Code Scout", description: "Check hello.txt", childSessionId: "conv-2" },
          "call_inv_1",
        ),
        subs,
      ),
    ).toBe("conv-2");
    expect(
      matchInvokedSubagent(
        native(
          {
            subAgentType: "Code Scout",
            description: "Check hello.txt",
            childSessionId: "conv-missing",
          },
          "call_inv_1",
        ),
        subs,
      ),
    ).toBe("conv-1");
    expect(
      matchInvokedSubagent(native({ description: "Check hello.txt" }, "call_unknown"), subs),
    ).toBeNull();
    const agentCall = (callId: string, detail: Record<string, unknown> = {}) =>
      ({
        key: "k",
        type: "tool_call",
        name: "Agent",
        status: "running",
        callId,
        detail: {
          type: "sub_agent",
          subAgentType: "Explore",
          description: "Audit lanes",
          ...detail,
        },
      }) satisfies Parameters<typeof matchInvokedSubagent>[0];
    expect(matchInvokedSubagent(agentCall("call_inv_1"), subs)).toBe("conv-1");
    expect(matchInvokedSubagent(agentCall("toolu_x", { childSessionId: "conv-2" }), subs)).toBe(
      "conv-2",
    );
    expect(matchInvokedSubagent(agentCall("toolu_x"), subs)).toBeNull();
    const plain = {
      key: "k",
      type: "tool_call",
      name: "invoke_subagent",
      status: "completed",
      callId: "call_unknown",
      detail: { type: "plain_text", label: "Auditor", text: "Role: Auditor\n\nAudit lanes" },
    } satisfies Parameters<typeof matchInvokedSubagent>[0];
    expect(matchInvokedSubagent(plain, subs)).toBeNull();
    expect(matchInvokedSubagent({ ...plain, callId: "call_inv_1" }, subs)).toBe("conv-1");
    expect(
      matchInvokedSubagent({ ...plain, name: "Agent", callId: "call_inv_1" }, subs),
    ).toBeNull();
    expect(
      findInvokedSubagent(agentCall("call_inv_1"), [
        { ...must(subs[0]), harnessId: "claude", model: "claude-haiku-4-5" },
      ]),
    ).toMatchObject({ id: "conv-1", harnessId: "claude", model: "claude-haiku-4-5" });
  });

  it("formats native subagent model labels from catalog, parent account fallback, and raw model fallback", () => {
    const catalog = [
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [{ id: "claude-haiku-4-5", label: "Haiku 4.5", reasoningOptions: [] }],
        permissions: [],
      },
      {
        harnessId: "antigravity",
        label: "Antigravity",
        models: [{ id: "gemini-4-neon", label: "Gemini Neon", reasoningOptions: [] }],
        permissions: [],
      },
    ];
    const parents = new Map([["claude-work", "claude"]]);
    expect(
      formatHarnessSubagentModelLabel({ harnessId: "claude", model: "claude-haiku-4-5" }, catalog),
    ).toBe("Haiku 4.5");
    expect(
      formatHarnessSubagentModelLabel(
        { harnessId: "claude-work", model: "claude-haiku-4-5" },
        catalog,
        parents,
      ),
    ).toBe("Haiku 4.5");
    expect(
      formatHarnessSubagentModelLabel(
        { harnessId: "antigravity", model: "gemini-4-neon-high" },
        catalog,
      ),
    ).toBe("Gemini Neon");
    expect(
      formatHarnessSubagentModelLabel(
        { harnessId: "omp", model: "anthropic/claude-sonnet-4-5" },
        catalog,
      ),
    ).toBe("claude-sonnet-4-5");
    expect(
      formatHarnessSubagentModelLabel({ harnessId: "claude", model: null }, catalog),
    ).toBeNull();
  });

  it("preserves peer running summaries arriving before peer thread lists settle when an unrelated primary thread is removed", async () => {
    const primaryList = vi.fn(async () => [] as HarnessSubagentInfo[]);
    const peerList = vi.fn(async () => [] as HarnessSubagentInfo[]);
    const primaryClient: HarnessSubagentHostClient = {
      listHarnessSubagents: primaryList,
      listRunningHarnessSubagents: async () => new Map(),
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    };
    const peerClient: HarnessSubagentHostClient = {
      listHarnessSubagents: peerList,
      listRunningHarnessSubagents: async () => new Map([["bg", new Set(["s-peer"])]]),
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    };

    const [threads, setThreads] = createSignal([makeThread("p1"), makeThread("p-drop")]);
    const [peerChannels, setPeerChannels] = createSignal<readonly HarnessSubagentPeerChannel[]>([]);

    const { store, dispose } = createRoot((dispose) => ({
      dispose,
      store: createHarnessSubagentStore({
        client: () => null,
        primaryClient: () => primaryClient,
        peerChannels,
        primaryHostId: () => asHostId("srv_primary"),
        clientEpoch: () => 1,
        connState: () => "connected",
        threads,
        activeThreadId: () => "p1",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await flush();
      setPeerChannels([{ hostId: asHostId("srv_peer"), client: peerClient }]);
      await flush();
      expect(store.subscription("srv_peer:bg")).toBe("ready");

      setThreads([makeThread("p1")]);
      await flush();

      setThreads([makeThread("p1"), makeThread("srv_peer:bg")]);
      await flush();

      expect(store.subscription("srv_peer:bg")).toBe("ready");
      expect([...store.runningThreadIds()]).toEqual(["srv_peer:bg"]);
      expect(peerList).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("tracks snapshot-hydrated subagent ids while switcher hydration is active and clears them on close", async () => {
    let applyUpdate!: (event: HarnessSubagentUpdate) => void;
    let resolveBatch!: (value: ReadonlyMap<string, HarnessSubagentInfo[]> | null) => void;
    const subscribe = (apply: (event: HarnessSubagentUpdate) => void) => {
      applyUpdate = apply;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: async () => [],
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: async () => [],
      listRunningHarnessSubagents: async () => new Map(),
      listHarnessSubagentsBatch: () =>
        new Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>((resolve) => {
          resolveBatch = resolve;
        }),
      subscribeHarnessSubagents: subscribe,
    };
    const { store, dispose } = createRoot((dispose) => ({
      dispose,
      store: createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => [makeThread("a"), makeThread("b"), makeThread("c")],
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await flush();
      store.setAllThreadsRequired(true);
      await flush();

      applyUpdate({
        kind: "upsert",
        parentThreadId: "b",
        subagent: sub("s-live", "running"),
      });
      await flush();
      expect(store.switcherHydratedSubagents().size).toBe(0);

      resolveBatch(new Map([["b", [sub("s-snap", "completed")]]]));
      await flush();
      expect([...(store.switcherHydratedSubagents().get("b") ?? [])]).toEqual(["s-snap"]);
      expect(store.forThread("b").map((item) => item.id)).toEqual(["s-snap", "s-live"]);

      store.setAllThreadsRequired(false);
      await flush();
      expect(store.switcherHydratedSubagents().size).toBe(0);
    } finally {
      dispose();
    }
  });

  it("keeps an open primary subagent timeline free of refetches across peer connect and disconnect", async () => {
    const primaryClient: HarnessSubagentHostClient = {
      listHarnessSubagents: vi.fn(async () => [sub("s-primary", "running")]),
      listRunningHarnessSubagents: vi.fn(async () => new Map([["p1", new Set(["s-primary"])]])),
      subscribeHarnessSubagents: vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() })),
    };
    const peerClient: HarnessSubagentHostClient = {
      listHarnessSubagents: vi.fn(async () => []),
      listRunningHarnessSubagents: vi.fn(async () => new Map()),
      subscribeHarnessSubagents: vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() })),
    };
    const fetchTimeline = vi.fn(async (parentAgentId: string, subagentId: string) => ({
      requestId: "r",
      parentAgentId,
      subagentId,
      provider: "claude",
      direction: "tail" as const,
      epoch: "e1",
      startCursor: { epoch: "e1", seq: 1 },
      endCursor: null,
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      hasOlder: false,
      hasNewer: false,
      rows: [
        {
          item: { type: "assistant_message" as const, text: "primary row" },
          timestamp: "2026-12-14T06:00:00.000Z",
          seq: 1,
          seqStart: 1,
          seqEnd: 1,
        },
      ],
      error: null,
    }));

    const [peerChannels, setPeerChannels] = createSignal<readonly HarnessSubagentPeerChannel[]>([]);
    const [timelineClient, setTimelineClient] = createSignal({
      fetchHarnessSubagentTimeline: fetchTimeline,
    });

    const { store, timeline, dispose } = createRoot((dispose) => {
      const store = createHarnessSubagentStore({
        client: () => null,
        primaryClient: () => primaryClient,
        peerChannels,
        primaryHostId: () => asHostId("srv_primary"),
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => [makeThread("p1"), makeThread("srv_peer:bg")],
        activeThreadId: () => "p1",
        reconnect: vi.fn(),
      });
      const timeline = createSubagentTimeline({
        client: timelineClient,
        subscription: () => store.subscription("p1"),
        recover: store.recover,
        parentThreadId: () => "p1",
        subagentId: () => "s-primary",
        onTimeline: store.onTimeline,
      });
      return { store, timeline, dispose };
    });

    try {
      await flush();
      expect(store.subscription("p1")).toBe("ready");
      expect(timeline()?.state().loaded).toBe(true);
      expect(fetchTimeline).toHaveBeenCalledTimes(1);

      setPeerChannels([{ hostId: asHostId("srv_peer"), client: peerClient }]);
      await flush();
      expect(store.subscription("srv_peer:bg")).toBe("ready");
      expect(fetchTimeline).toHaveBeenCalledTimes(1);

      setPeerChannels([]);
      await flush();
      expect(store.subscription("srv_peer:bg")).toBe("pending");
      expect(fetchTimeline).toHaveBeenCalledTimes(1);

      setTimelineClient({ fetchHarnessSubagentTimeline: fetchTimeline });
      await flush();
      expect(fetchTimeline).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  it("keeps peer timelines usable when primary running summary rejects and recovers the primary summary independently", async () => {
    vi.useFakeTimers();
    let failPrimarySummary = true;
    const primarySubscribe = vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() }));
    const primaryListRunning = vi.fn(async () => {
      if (failPrimarySummary) throw new Error("primary summary timeout");
      return new Map([["p-bg", new Set(["s-p-bg"])]]);
    });
    const peerSubscribe = vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() }));
    const peerListRunning = vi.fn(async () => new Map([["bg", new Set(["s-peer"])]]));
    const peerList = vi.fn(async () => [sub("s-peer", "running")]);
    const primaryClient: HarnessSubagentHostClient = {
      listHarnessSubagents: vi.fn(async () => []),
      listRunningHarnessSubagents: primaryListRunning,
      subscribeHarnessSubagents: primarySubscribe,
    };
    const peerClient: HarnessSubagentHostClient = {
      listHarnessSubagents: peerList,
      listRunningHarnessSubagents: peerListRunning,
      subscribeHarnessSubagents: peerSubscribe,
    };
    const fetchTimeline = vi.fn(async (parentAgentId: string, subagentId: string) => ({
      requestId: "r",
      parentAgentId,
      subagentId,
      provider: "claude",
      direction: "tail" as const,
      epoch: "e1",
      startCursor: { epoch: "e1", seq: 1 },
      endCursor: null,
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      hasOlder: false,
      hasNewer: false,
      rows: [
        {
          item: { type: "assistant_message" as const, text: "peer output" },
          timestamp: "2026-12-14T06:00:00.000Z",
          seq: 1,
          seqStart: 1,
          seqEnd: 1,
        },
      ],
      error: null,
    }));

    const [extraId, setExtraId] = createSignal<string | null>(null);
    const { store, timeline, dispose } = createRoot((dispose) => {
      const store = createHarnessSubagentStore({
        client: () => null,
        primaryClient: () => primaryClient,
        peerChannels: () => [{ hostId: asHostId("srv_peer"), client: peerClient }],
        primaryHostId: () => asHostId("srv_primary"),
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => [makeThread("p1"), makeThread("p-bg"), makeThread("srv_peer:bg")],
        activeThreadId: () => "p1",
        extraThreadId: extraId,
        reconnect: vi.fn(),
      });
      const timeline = createSubagentTimeline({
        client: () => ({ fetchHarnessSubagentTimeline: fetchTimeline }),
        subscription: () => store.subscription("srv_peer:bg"),
        recover: store.recover,
        parentThreadId: () => "srv_peer:bg",
        subagentId: () => (extraId() === "srv_peer:bg" ? "s-peer" : null),
        onTimeline: store.onTimeline,
      });
      return { store, timeline, dispose };
    });

    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(primaryListRunning).toHaveBeenCalledTimes(1);
      expect(store.subscription("p1")).toBe("ready");
      expect(store.subscription("srv_peer:bg")).toBe("ready");
      expect([...store.runningThreadIds()]).toEqual(["srv_peer:bg"]);

      setExtraId("srv_peer:bg");
      await vi.advanceTimersByTimeAsync(0);
      expect(store.forThread("srv_peer:bg").map((item) => item.id)).toEqual(["s-peer"]);
      expect(fetchTimeline).toHaveBeenCalledTimes(1);
      expect(timeline()?.state().loaded).toBe(true);
      expect(timeline()?.state().error).toBeNull();

      failPrimarySummary = false;
      await vi.advanceTimersByTimeAsync(1000);
      expect(primaryListRunning).toHaveBeenCalledTimes(2);
      expect(peerListRunning).toHaveBeenCalledTimes(1);
      expect(primarySubscribe).toHaveBeenCalledTimes(1);
      expect(peerSubscribe).toHaveBeenCalledTimes(1);
      expect([...store.runningThreadIds()].sort()).toEqual(["p-bg", "srv_peer:bg"]);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it("compacts raw Claude slugs and brand-prefixed labels for narrow sidebar rows", () => {
    expect(formatCompactSubagentModelLabel("claude-opus-4-6")).toBe("Opus 4.6");
    expect(formatCompactSubagentModelLabel("claude-opus-4-6-extended-context-preview")).toBe(
      "Opus 4.6",
    );
    expect(formatCompactSubagentModelLabel("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5");
    expect(formatCompactSubagentModelLabel("claude-sonnet-4-20250514")).toBe("Sonnet 4");
    expect(formatCompactSubagentModelLabel("claude-opus-4-20250514")).toBe("Opus 4");
    expect(formatCompactSubagentModelLabel("Claude Sonnet 4.6")).toBe("Sonnet 4.6");
    expect(formatCompactSubagentModelLabel("GPT-5.4")).toBe("GPT-5.4");
  });
});
