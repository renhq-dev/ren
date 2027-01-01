import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { afterEach, describe, expect, it } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import type { PeerChannel } from "../daemon/hostPool";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { createStageSwitch } from "../timeline/stageSwitch";
import { createSelectedThread } from "./selectedThread";

const REMOTE = "srv_gpu:t1";
const thread = (id: string, workspaceId: string | null = null) =>
  ({ id, workspaceId }) as unknown as RenAgent;
const location = (id: string) => ({ id }) as unknown as RenWorkspace;

let dispose = () => {};
afterEach(() => dispose());

function setup() {
  return createRoot((d) => {
    dispose = d;
    const [selectedId, setSelectedId] = createSignal<string | null>(REMOTE);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const [threads, setThreads] = createSignal([
      thread("a", "wa"),
      thread(REMOTE, "srv_gpu:w1"),
      thread("srv_gpu:t2"),
    ]);
    const [locations, setLocations] = createSignal([location("wa"), location("srv_gpu:w1")]);
    const [channel, setChannel] = createSignal<PeerChannel | null>(
      fakePeer("srv_gpu", {} as never),
    );
    const [pending, setPending] = createSignal(false);
    const [newThreadOpen, setNewThreadOpen] = createSignal(false);
    const selection = createSelectedThread({
      daemon: {
        ...fakeDaemon({ hostPool: fakeHostPool({ getChannel: channel, isPeerPending: pending }) }),
        selectedId,
        connState,
      },
      newThread: { visibleThreads: threads, visibleLocations: locations, newThreadOpen },
    });
    const stage = createStageSwitch({
      selectedId,
      newThreadOpen,
      isPending: () => false,
      sentThreadId: () => null,
      hasBooted: () => true,
      reachable: () => true,
      settled: () => true,
    });
    const presented = selection.present(stage);
    const dropHost = () => {
      setChannel(null);
      setThreads((all) => all.filter((t) => !t.id.startsWith("srv_gpu:")));
      setLocations((all) => all.filter((w) => !w.id.startsWith("srv_gpu:")));
      flush();
    };
    return {
      selected: selection.target,
      presented,
      stage,
      dropHost,
      setSelectedId,
      setConnState,
      setThreads,
      setLocations,
      setChannel,
      setPending,
      setNewThreadOpen,
    };
  });
}

describe("createSelectedThread", () => {
  it("keeps the outgoing host and location during a switch even after its rows drop", () => {
    const { selected, presented, stage, setSelectedId, dropHost } = setup();
    expect(presented.thread()?.id).toBe(REMOTE);
    expect(presented.location()?.id).toBe("srv_gpu:w1");
    setSelectedId("a");
    flush();
    dropHost();
    expect([selected.thread()?.id, selected.remoteHostId()]).toEqual(["a", null]);
    expect([presented.thread()?.id, presented.location()?.id, presented.remoteHostId()]).toEqual([
      REMOTE,
      "srv_gpu:w1",
      "srv_gpu",
    ]);
    stage.gate.commit("a");
    flush();
    expect([presented.thread()?.id, presented.location()?.id, presented.remoteHostId()]).toEqual([
      "a",
      "wa",
      null,
    ]);
  });

  it("retains a disconnected presented peer when navigation turns back during a hold", () => {
    const { presented, stage, setSelectedId, dropHost } = setup();
    expect(presented.thread()?.id).toBe(REMOTE);
    expect(presented.location()?.id).toBe("srv_gpu:w1");
    setSelectedId("a");
    flush();
    dropHost();
    setSelectedId(REMOTE);
    flush();
    expect(stage.holding()).toBe(false);
    expect([presented.thread()?.id, presented.location()?.id, presented.remoteHostId()]).toEqual([
      REMOTE,
      "srv_gpu:w1",
      "srv_gpu",
    ]);
  });

  it("treats a routed disconnect as offline while the directory still lists the host", () => {
    const { selected, setChannel } = setup();
    const [connected, setConnected] = createSignal(true);
    setChannel(fakePeer("srv_gpu", {} as never, { connected }));
    flush();
    setConnected(false);
    flush();
    expect([selected.hostOffline(), selected.thread()?.id]).toEqual([true, REMOTE]);
    setConnected(true);
    flush();
    expect(selected.hostOffline()).toBe(false);
  });

  it("keeps a remote thread and its location while the host is offline, then follows the live copy again", () => {
    const { selected, dropHost, setChannel, setThreads, setLocations } = setup();
    expect([selected.thread()?.id, selected.location()?.id, selected.remoteHostId()]).toEqual([
      REMOTE,
      "srv_gpu:w1",
      "srv_gpu",
    ]);
    dropHost();
    expect(selected.hostOffline()).toBe(true);
    expect([selected.thread()?.id, selected.location()?.id]).toEqual([REMOTE, "srv_gpu:w1"]);

    const back = thread(REMOTE, "srv_gpu:w2");
    setChannel(fakePeer("srv_gpu", {} as never));
    setThreads([back]);
    setLocations([location("srv_gpu:w2")]);
    flush();
    expect(selected.hostOffline()).toBe(false);
    expect(selected.thread()).toBe(back);
    expect(selected.location()?.id).toBe("srv_gpu:w2");
  });

  it("keeps the retained copy while the host is pending and drops it once the host is back without the thread", () => {
    const { selected, setPending, setThreads } = setup();
    setPending(true);
    setThreads([]);
    flush();
    expect(selected.hostOffline()).toBe(false);
    expect(selected.thread()?.id).toBe(REMOTE);
    setPending(false);
    flush();
    expect([selected.thread(), selected.location()]).toEqual([null, null]);
  });

  it("never shows one thread's retained copy for another, or retains a primary host thread", () => {
    const { selected, dropHost, setSelectedId, setThreads } = setup();
    dropHost();
    setSelectedId("srv_gpu:t2");
    flush();
    expect(selected.thread()).toBeNull();
    setSelectedId(REMOTE);
    flush();
    expect(selected.thread()).toBeNull();
    setSelectedId("a");
    flush();
    expect([selected.thread()?.id, selected.location()?.id, selected.remoteHostId()]).toEqual([
      "a",
      "wa",
      null,
    ]);
    setThreads([]);
    flush();
    expect(selected.thread()).toBeNull();
  });

  it("reports a remote host as offline only while connected to the primary host and outside a new thread", () => {
    const { selected, dropHost, setConnState, setNewThreadOpen } = setup();
    dropHost();
    setConnState("reconnecting");
    flush();
    expect(selected.hostOffline()).toBe(false);
    setConnState("connected");
    flush();
    expect(selected.hostOffline()).toBe(true);
    setNewThreadOpen(true);
    flush();
    expect([selected.hostOffline(), selected.remoteHostId()]).toEqual([false, null]);
  });

  it("retains remote state synchronously without intermediate nulls or redundant emissions on unrelated thread updates", () => {
    const { selected, dropHost, setSelectedId, setThreads } = setup();
    const threadIds: Array<string | null> = [];
    const locationIds: Array<string | null> = [];
    let stopObserver = () => {};
    createRoot((d) => {
      stopObserver = d;
      createRenderEffect(
        () => selected.thread()?.id ?? null,
        (id) => {
          threadIds.push(id);
        },
      );
      createRenderEffect(
        () => selected.location()?.id ?? null,
        (id) => {
          locationIds.push(id);
        },
      );
    });
    try {
      threadIds.length = 0;
      locationIds.length = 0;

      const currentRemote = selected.thread()!;
      setThreads([thread("other", "wa"), currentRemote, thread("srv_gpu:t2")]);
      flush();
      expect(threadIds).toEqual([]);
      expect(locationIds).toEqual([]);

      dropHost();
      expect(threadIds).toEqual([]);
      expect(locationIds).toEqual([]);
      expect([selected.thread()?.id, selected.location()?.id]).toEqual([REMOTE, "srv_gpu:w1"]);

      setSelectedId("srv_gpu:t2");
      flush();
      expect(threadIds).toEqual([null]);
      expect(locationIds).toEqual([null]);
    } finally {
      stopObserver();
    }
  });
});
