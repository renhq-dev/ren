import { createRoot, createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import type { RenAgent, RenAgentBackgroundWorkItem } from "@ren/client";
import type { RenDaemonClient } from "../daemon/daemon";
import type { SidebarNode } from "../sidebar/sidebar";
import { createArchivedThreadsStore, createThreadActivityStore } from "./threadActivity";
import { must } from "../../test/assert";

it("follows one thread's background work and shows its last known items at once on return", () => {
  const subs: {
    threadId: string;
    emit: (items: RenAgentBackgroundWorkItem[]) => void;
    release: () => void;
  }[] = [];
  const stop = vi.fn(async () => {});
  const ref = vi.fn(() => ({ backgroundWork: { stop } }));
  const client = {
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
  } as unknown as RenDaemonClient;
  const { store, setThreadId, dispose } = createRoot((d) => {
    const [threadId, setThreadId] = createSignal("a");
    const store = createThreadActivityStore({
      client: () => client,
      clientEpoch: () => 1,
      threadId,
      node: () => null,
      findNode: () => undefined,
      primaryHostId: () => null,
      hostLabelFor: () => null,
      harnessSubagents: () => [],
    });
    return { store, setThreadId, dispose: d };
  });
  const shown = () => store.bgItems().map((item) => item.id);
  expect(store.bgKnown()).toBe(false);
  must(subs[0]).emit([{ id: "bash_1" } as RenAgentBackgroundWorkItem]);
  expect(store.bgKnown()).toBe(true);
  setThreadId("srv_off:x");
  must(subs[0]).emit([]);
  expect([shown(), subs.length]).toEqual([[], 1]);
  expect(must(subs[0]).release).toHaveBeenCalledOnce();
  setThreadId("a");
  expect([shown(), must(subs[1]).threadId, store.bgKnown()]).toEqual([["bash_1"], "a", true]);
  setThreadId("b");
  expect(store.bgKnown()).toBe(false);
  must(subs[2]).emit([]);
  setThreadId("a");
  setThreadId("b");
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
      hostLabelFor: () => null,
      harnessSubagents: () => [],
    });
    return { nextStore, dispose: d };
  });
  expect([isolated.nextStore.bgItems(), isolated.nextStore.bgKnown()]).toEqual([[], false]);
  isolated.dispose();
});

it("clears stale cached background work on return when the node reports none without reacting to live node updates", () => {
  const subs: {
    threadId: string;
    emit: (items: RenAgentBackgroundWorkItem[]) => void;
    release: () => void;
  }[] = [];
  const client = {
    agents: { ref: vi.fn() },
    subscribeBackgroundWork: (
      threadId: string,
      emit: (items: RenAgentBackgroundWorkItem[]) => void,
    ) => {
      const release = vi.fn();
      subs.push({ threadId, emit, release });
      return release;
    },
  } as unknown as RenDaemonClient;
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
      hostLabelFor: () => null,
      harnessSubagents: () => [],
    });
    return { store, setThreadId, setNodes, dispose: d };
  });
  const shown = () => store.bgItems().map((item) => item.id);

  must(subs[0]).emit([{ id: "heartbeat:1" } as RenAgentBackgroundWorkItem]);
  expect(shown()).toEqual(["heartbeat:1"]);

  setThreadId("stale-zero");
  must(subs[1]).emit([{ id: "heartbeat:2" } as RenAgentBackgroundWorkItem]);

  setThreadId("active-cached");
  must(subs[2]).emit([{ id: "heartbeat:3" } as RenAgentBackgroundWorkItem]);

  setThreadId("null-node");
  must(subs[3]).emit([{ id: "heartbeat:4" } as RenAgentBackgroundWorkItem]);

  setThreadId("other");
  setNodes((prev) => ({
    ...prev,
    "stale-undef": nodeWith("stale-undef", undefined),
    "stale-zero": nodeWith("stale-zero", 0),
  }));

  setThreadId("stale-undef");
  expect([shown(), store.bgKnown()]).toEqual([[], true]);

  setThreadId("stale-zero");
  expect([shown(), store.bgKnown()]).toEqual([[], true]);

  setThreadId("active-cached");
  expect([shown(), store.bgKnown()]).toEqual([["heartbeat:3"], true]);

  setThreadId("null-node");
  expect([shown(), store.bgKnown()]).toEqual([["heartbeat:4"], true]);

  const subsBeforeLiveUpdate = subs.length;
  setThreadId("stale-undef");
  const liveSub = subs[subs.length - 1];
  must(liveSub).emit([{ id: "heartbeat:new" } as RenAgentBackgroundWorkItem]);
  expect(shown()).toEqual(["heartbeat:new"]);

  setNodes((prev) => ({
    ...prev,
    "stale-undef": nodeWith("stale-undef", 0),
  }));
  expect([shown(), subs.length]).toEqual([["heartbeat:new"], subsBeforeLiveUpdate + 1]);

  dispose();
  expect(subs.every((sub) => vi.mocked(sub.release).mock.calls.length === 1)).toBe(true);
});

it("tracks archived threads across hosts, prunes disconnected peers on epoch change, and clears on disconnect", () => {
  type Handlers = Parameters<RenDaemonClient["subscribeArchivedThreads"]>[0];
  let currentHandlers: Handlers | null = null;
  let hostKeys: string[] = ["", "srv_gpu"];
  const releases: Array<ReturnType<typeof vi.fn>> = [];
  const client = {
    subscribeArchivedThreads: (handlers: Handlers) => {
      currentHandlers = handlers;
      const release = vi.fn();
      releases.push(release);
      return { hostKeys: [...hostKeys], release };
    },
  } as unknown as RenDaemonClient;
  const archived = (id: string) =>
    ({ id, archivedAt: "2026-12-25T01:00:00.000Z" }) as unknown as RenAgent;

  const { archivedThreads, setConnected, setEpoch, dispose } = createRoot((d) => {
    const [connected, setConnected] = createSignal(true);
    const [epoch, setEpoch] = createSignal(1);
    const archivedThreads = createArchivedThreadsStore({
      client: () => (connected() ? client : null),
      clientEpoch: epoch,
    });
    return { archivedThreads, setConnected, setEpoch, dispose: d };
  });

  const ids = () => archivedThreads().map((thread) => thread.id);
  currentHandlers!.onSnapshot("", [archived("a1")]);
  currentHandlers!.onSnapshot("srv_gpu", [archived("srv_gpu:p1")]);
  expect(ids()).toEqual(["a1", "srv_gpu:p1"]);

  currentHandlers!.onUpsert("", archived("a2"));
  expect(ids()).toEqual(["a1", "a2", "srv_gpu:p1"]);

  currentHandlers!.onRemove("", "a1");
  expect(ids()).toEqual(["a2", "srv_gpu:p1"]);

  hostKeys = [""];
  setEpoch(2);
  expect(releases[0]).toHaveBeenCalledOnce();
  expect(ids()).toEqual(["a2"]);

  setConnected(false);
  expect(releases[1]).toHaveBeenCalledOnce();
  expect(ids()).toEqual([]);

  dispose();
});
