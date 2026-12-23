import { createRoot, createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import type { RenAgentBackgroundWorkItem } from "@ren/client";
import type { RenDaemonClient } from "../daemon/daemon";
import { createThreadActivityStore } from "./threadActivity";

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
  subs[0].emit([{ id: "bash_1" } as RenAgentBackgroundWorkItem]);
  expect(store.bgKnown()).toBe(true);
  setThreadId("srv_off:x");
  subs[0].emit([]);
  expect([shown(), subs.length]).toEqual([[], 1]);
  expect(subs[0].release).toHaveBeenCalledOnce();
  setThreadId("a");
  expect([shown(), subs[1].threadId, store.bgKnown()]).toEqual([["bash_1"], "a", true]);
  setThreadId("b");
  expect(store.bgKnown()).toBe(false);
  subs[2].emit([]);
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
});
