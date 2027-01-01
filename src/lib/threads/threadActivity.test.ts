import { fakeRoutedClient } from "../../test/fakeDaemon";
import { createMemo, createRenderEffect, flush, createRoot, createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import type { RenAgentBackgroundWorkItem } from "@ren/client";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { makeThread } from "../../test/builders";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { buildSidebarSections, indexSidebarNodes, type SidebarNode } from "../sidebar/sidebar";
import { selectHarnessSubagents } from "./harnessSubagents";
import { createThreadActivityStore, createThreadRelations } from "./threadActivity";
import { must } from "../../test/assert";

it("keeps empty relations stable through sidebar rebuilds", () => {
  const current = makeThread("a", { subscribedTo: [] });
  const { relations, setThreads, dispose } = createRoot((dispose) => {
    const [threads, setThreads] = createSignal([current]);
    const nodeById = createMemo(() =>
      indexSidebarNodes(buildSidebarSections(threads(), [], DEFAULT_SIDEBAR_STATE)),
    );
    const relations = createThreadRelations({
      threadId: () => current.id,
      node: () => nodeById().get(current.id) ?? null,
      findNode: (id) => nodeById().get(id),
      primaryHostId: () => null,
      harnessSubagents: () => selectHarnessSubagents(nodeById().get(current.id)?.thread, new Map()),
      tree: { nodeById, harnessForThread: () => [], hostLabelFor: () => null },
    });
    return { relations, setThreads, dispose };
  });
  const before = Object.values(relations).map((read) => read());
  setThreads([current, makeThread("b")]);
  flush();
  Object.values(relations).forEach((read, index) => expect(read()).toBe(before[index]));
  setThreads([{ ...current, title: "Renamed" }]);
  flush();
  expect(relations.subagentTree?.().rootTitle).toBe("Renamed");
  dispose();
});

it("follows one thread's background work and shows its last known items at once on return", () => {
  const subs: {
    threadId: string;
    emit: (items: RenAgentBackgroundWorkItem[]) => void;
    release: () => void;
  }[] = [];
  const stop = vi.fn(async () => {});
  const ref = vi.fn(() => ({ backgroundWork: { stop } }));
  const client = fakeRoutedClient({
    agents: { ref },
    subscribeBackgroundWork: (
      threadId: string,
      emit: (items: RenAgentBackgroundWorkItem[]) => void,
    ) => {
      if (threadId === "srv_off:x") throw new Error("Host is offline.");
      const release = vi.fn();
      subs.push({ threadId, emit, release });
      return release;
    },
  });
  const frames: [string, boolean, number][] = [];
  const { store, setThreadId, dispose } = createRoot((d) => {
    const [threadId, setThreadId] = createSignal("a");
    const store = createThreadActivityStore({
      client: () => client,
      clientEpoch: () => 1,
      threadId,
      node: () => null,
      findNode: () => undefined,
      primaryHostId: () => null,
      harnessSubagents: () => [],
    });
    createRenderEffect(
      () => [threadId(), store.bgKnown(), store.bgItems().length] as const,
      ([id, known, count]) => {
        frames.push([id, known, count]);
      },
    );
    return { store, setThreadId, dispose: d };
  });
  flush();
  const shown = () => store.bgItems().map((item) => item.id);
  expect(store.bgKnown()).toBe(false);
  must(subs[0]).emit([{ id: "bash_1" } as RenAgentBackgroundWorkItem]);
  flush();
  expect(store.bgKnown()).toBe(true);
  setThreadId("srv_off:x");
  flush();
  must(subs[0]).emit([]);
  flush();
  expect([shown(), subs.length]).toEqual([[], 1]);
  expect(must(subs[0]).release).toHaveBeenCalledOnce();
  frames.length = 0;
  setThreadId("a");
  flush();
  expect(frames).toEqual([["a", true, 1]]);
  expect([shown(), must(subs[1]).threadId, store.bgKnown()]).toEqual([["bash_1"], "a", true]);
  setThreadId("b");
  flush();
  expect(store.bgKnown()).toBe(false);
  must(subs[2]).emit([]);
  flush();
  setThreadId("a");
  flush();
  setThreadId("b");
  flush();
  expect([shown(), store.bgKnown()]).toEqual([[], true]);
  const item = {
    id: "bash_1",
    canStop: true,
    stopToken: "from-a",
  } as unknown as RenAgentBackgroundWorkItem;
  void store.stopWork("a", item);
  expect([stop.mock.calls.length, store.stoppingIds()]).toEqual([0, {}]);
  void store.stopWork("b", item);
  expect([ref.mock.calls, stop.mock.calls]).toEqual([[["b"]], [[item]]]);
  for (let i = 0; i < 128; i++) {
    setThreadId(String(i));
    flush();
    must(subs.at(-1)).emit([]);
    if (i === 100) {
      setThreadId("a");
      flush();
    }
  }
  setThreadId("a");
  flush();
  expect(shown()).toEqual(["bash_1"]);
  setThreadId("b");
  flush();
  expect(store.bgKnown()).toBe(false);
  dispose();
  expect(subs.every((sub) => vi.mocked(sub.release).mock.calls.length === 1)).toBe(true);

  const isolated = createRoot((d) => {
    const [threadId] = createSignal("a");
    const nextStore = createThreadActivityStore({
      client: () => client,
      clientEpoch: () => 1,
      threadId,
      node: () => null,
      findNode: () => undefined,
      primaryHostId: () => null,
      harnessSubagents: () => [],
    });
    return { nextStore, dispose: d };
  });
  flush();
  expect([isolated.nextStore.bgItems(), isolated.nextStore.bgKnown()]).toEqual([[], false]);
  isolated.dispose();
});

it("clears stale cached background work on return when the node reports none without reacting to live node updates", () => {
  const subs: {
    threadId: string;
    emit: (items: RenAgentBackgroundWorkItem[]) => void;
    release: () => void;
  }[] = [];
  const client = fakeRoutedClient({
    agents: { ref: vi.fn() },
    subscribeBackgroundWork: (
      threadId: string,
      emit: (items: RenAgentBackgroundWorkItem[]) => void,
    ) => {
      const release = vi.fn();
      subs.push({ threadId, emit, release });
      return release;
    },
  });
  const nodeWith = (id: string, count: number | undefined): SidebarNode =>
    ({
      thread: {
        id,
        backgroundWork: count === undefined ? undefined : { count },
      },
      children: [],
    }) as unknown as SidebarNode;

  const { store, setThreadId, setNodes, dispose } = createRoot((d) => {
    const [threadId, setThreadId] = createSignal("stale-undef");
    const [nodes, setNodes] = createSignal<Record<string, SidebarNode | null>>({
      "stale-undef": nodeWith("stale-undef", 1),
      "stale-zero": nodeWith("stale-zero", 1),
      "active-cached": nodeWith("active-cached", 1),
      "null-node": null,
      other: nodeWith("other", undefined),
    });
    const store = createThreadActivityStore({
      client: () => client,
      clientEpoch: () => 1,
      threadId,
      node: () => nodes()[threadId()] ?? null,
      findNode: () => undefined,
      primaryHostId: () => null,
      harnessSubagents: () => [],
    });
    return { store, setThreadId, setNodes, dispose: d };
  });
  flush();
  const shown = () => store.bgItems().map((item) => item.id);

  must(subs[0]).emit([{ id: "heartbeat:1" } as RenAgentBackgroundWorkItem]);
  flush();
  expect(shown()).toEqual(["heartbeat:1"]);

  setThreadId("stale-zero");
  flush();
  must(subs[1]).emit([{ id: "heartbeat:2" } as RenAgentBackgroundWorkItem]);
  flush();

  setThreadId("active-cached");
  flush();
  must(subs[2]).emit([{ id: "heartbeat:3" } as RenAgentBackgroundWorkItem]);
  flush();

  setThreadId("null-node");
  flush();
  must(subs[3]).emit([{ id: "heartbeat:4" } as RenAgentBackgroundWorkItem]);
  flush();

  setThreadId("other");
  flush();
  setNodes((prev) => ({
    ...prev,
    "stale-undef": nodeWith("stale-undef", undefined),
    "stale-zero": nodeWith("stale-zero", 0),
  }));
  flush();

  setThreadId("stale-undef");
  flush();
  expect([shown(), store.bgKnown()]).toEqual([[], true]);

  setThreadId("stale-zero");
  flush();
  expect([shown(), store.bgKnown()]).toEqual([[], true]);

  setThreadId("active-cached");
  flush();
  expect([shown(), store.bgKnown()]).toEqual([["heartbeat:3"], true]);

  setThreadId("null-node");
  flush();
  expect([shown(), store.bgKnown()]).toEqual([["heartbeat:4"], true]);

  const subsBeforeLiveUpdate = subs.length;
  setThreadId("stale-undef");
  flush();
  const liveSub = subs[subs.length - 1];
  must(liveSub).emit([{ id: "heartbeat:new" } as RenAgentBackgroundWorkItem]);
  flush();
  expect(shown()).toEqual(["heartbeat:new"]);

  setNodes((prev) => ({
    ...prev,
    "stale-undef": nodeWith("stale-undef", 0),
  }));
  flush();
  expect([shown(), subs.length]).toEqual([["heartbeat:new"], subsBeforeLiveUpdate + 1]);

  dispose();
  expect(subs.every((sub) => vi.mocked(sub.release).mock.calls.length === 1)).toBe(true);
});

it("surfaces offline or disconnected errors when stopping cached work without a client", async () => {
  const item = {
    id: "bash_1",
    canStop: true,
    stopToken: "tok",
  } as unknown as RenAgentBackgroundWorkItem;
  const { store, setThreadId, setClient, dispose } = createRoot((d) => {
    const [threadId, setThreadId] = createSignal("srv_mini:t1");
    const [client, setClient] = createSignal<RoutedRenDaemonClient | null>(null);
    const store = createThreadActivityStore({
      client,
      clientEpoch: () => 1,
      threadId,
      node: () => null,
      findNode: () => undefined,
      primaryHostId: () => null,
      harnessSubagents: () => [],
    });
    return { store, setThreadId, setClient, dispose: d };
  });
  flush();
  try {
    await store.stopWork("srv_mini:t1", item);
    expect(store.stopError()).toBe("Host is offline.");
    setThreadId("local-1");
    flush();
    await store.stopWork("local-1", item);
    expect(store.stopError()).toBe("Not connected");
    setClient(
      fakeRoutedClient({
        agents: { ref: vi.fn() },
        subscribeBackgroundWork: () => () => {},
      }),
    );
    flush();
    expect(store.stopError()).toBeNull();
  } finally {
    dispose();
  }
});
