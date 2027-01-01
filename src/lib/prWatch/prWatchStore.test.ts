import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import type { PluginHost } from "../daemon/pluginHosts";
import { createPrWatchStore } from "./prWatchStore";
import { must } from "../../test/assert";

const snap = (agentId: string) => ({
  watches: [
    {
      id: "pw_a",
      agentId,
      prs: ["https://github.com/acme/app/pull/12"],
      wakeOn: ["check_failed"],
      status: "active",
      statuses: [],
      wakes: [
        { seq: 1, messageId: "pr-watch:pw_a:1", events: [{ kind: "conflicts", number: 12 }] },
      ],
    },
  ],
});

describe("prWatchStore contract", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function mount(initialHosts: PluginHost[]) {
    const m = createRoot((dispose) => {
      const [hosts, setHosts] = createSignal<PluginHost[]>(initialHosts);
      return {
        store: createPrWatchStore({ hosts, primaryHostId: () => "srv_self" }),
        setHosts,
        dispose,
      };
    });
    await vi.advanceTimersByTimeAsync(0);
    return m;
  }

  it("indexes watches/wakes per host, routes stop RPCs, and drops disconnected hosts", async () => {
    const self = fakePluginClient();
    const peer = fakePluginClient();
    const { store, setHosts, dispose } = await mount([
      { serverId: "srv_self", client: self.client },
      { serverId: "srv_peer", client: peer.client },
    ]);
    self.push(snap("t1"));
    flushSync();
    peer.push(snap("t2"));
    flushSync();
    expect(store.watchesFor("t1").map((w) => w.id)).toEqual(["pw_a"]);
    expect(store.watchesFor("srv_peer:t2").map((w) => w.agentId)).toEqual(["t2"]);
    expect(must(store.wakeFor(null, "pr-watch:pw_a:1")?.events[0]).kind).toBe("conflicts");
    await store.stop("srv_peer", "pw_b", "https://github.com/acme/app/pull/12");
    expect(peer.invoke).toHaveBeenCalledWith("ren-pr-watch", "stop", {
      watchId: "pw_b",
      pr: "https://github.com/acme/app/pull/12",
    });
    await expect(store.stop("srv_gone", "pw_a")).rejects.toThrow("offline");
    setHosts([{ serverId: "srv_self", client: self.client }]);
    flushSync();
    expect(must(peer.subs[0]).released).toBe(true);
    expect(store.hostState("srv_peer")).toBeNull();
    dispose();
  });

  it("retains watches only for registered peers, guards stale stops and isolates identical IDs", async () => {
    const local = fakePluginClient();
    const remote = fakePluginClient();
    const primary = { serverId: "srv_self", client: local.client };
    const peer = { serverId: "peer", client: remote.client };
    const [hosts, setHosts] = createSignal([primary, peer]);
    const [registeredPeers, setPeers] = createSignal(["peer"]);
    const { store, dispose } = createRoot((dispose) => ({
      store: createPrWatchStore({ hosts, primaryHostId: () => primary.serverId, registeredPeers }),
      dispose,
    }));
    try {
      flushSync();
      remote.push(snap("same"));
      local.push(snap("local"));
      flushSync();
      setHosts([primary]);
      flushSync();
      expect(store.watchesFor("peer:same")).toHaveLength(1);
      expect(store.watchesFor("same")).toEqual([]);
      expect(store.available("peer")).toBe(false);
      await expect(store.stop("peer", "pw_a")).rejects.toThrow(/offline/i);
      expect(local.invoke).not.toHaveBeenCalled();
      setHosts([primary, peer]);
      flushSync();
      expect(store.available("peer")).toBe(false);
      remote.push(snap("new"));
      flushSync();
      expect(store.available("peer")).toBe(true);
      expect(store.watchesFor("peer:same")).toEqual([]);
      setHosts([primary]);
      setPeers([]);
      flushSync();
      expect(store.hostState("peer")).toBeNull();
      expect(store.watchesFor("local")).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  it("retains primary state across peer churn and ignores replaced and removed streams", async () => {
    const self = fakePluginClient();
    const old = fakePluginClient();
    const next = fakePluginClient();
    const primary = { serverId: "srv_self", client: self.client };
    const { store, setHosts, dispose } = await mount([primary]);
    self.push(snap("local"));
    flushSync();
    setHosts([{ ...primary }, { serverId: "peer", client: old.client }]);
    flushSync();
    old.push(snap("first"));
    flushSync();
    setHosts([{ serverId: "peer", client: next.client }, primary]);
    flushSync();
    expect(must(old.subs[0]).released).toBe(true);
    expect(store.watchesFor("peer:first")).toHaveLength(1);
    next.push(snap("latest"));
    flushSync();
    old.push(snap("late"));
    flushSync();
    expect(store.watchesFor("peer:latest")).toHaveLength(1);
    setHosts([primary]);
    flushSync();
    next.push(snap("late"));
    flushSync();
    expect(store.hostState("peer")).toBeNull();
    expect(must(next.subs[0]).released).toBe(true);
    expect(self.subs).toHaveLength(1);
    expect(must(self.subs[0]).released).toBe(false);
    expect(store.watchesFor("local")).toHaveLength(1);
    dispose();
    expect(must(self.subs[0]).released).toBe(true);
  });

  it("resubscribes with backoff on a closed or failed stream, keeping the last snapshot", async () => {
    const peer = fakePluginClient();
    const { store, dispose } = await mount([{ serverId: "srv_peer", client: peer.client }]);
    peer.push(snap("t1"));
    flushSync();
    peer.close();
    flushSync();
    expect(store.hostState("srv_peer")).toMatchObject({ available: false });
    expect(store.watchesFor("srv_peer:t1")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(peer.subs).toHaveLength(2);
    peer.fail("timeout");
    await vi.advanceTimersByTimeAsync(14_900);
    expect(peer.subs).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(peer.subs).toHaveLength(3);
    dispose();
  });

  it("keeps its subscription and watches through a reconnect", async () => {
    const host = fakePluginClient();
    const { store, dispose } = await mount([{ serverId: "srv_peer", client: host.client }]);
    host.push(snap("t1"));
    flushSync();
    for (const status of ["disconnected", "connecting"]) {
      host.setStatus(status);
      flushSync();
      expect(store.watchesFor("srv_peer:t1")).toHaveLength(1);
      expect(store.hostState("srv_peer")).toMatchObject({ available: true });
    }
    host.setStatus("connected");
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    expect([host.subs.length, must(host.subs[0]).released]).toEqual([1, false]);
    dispose();
  });

  it("keeps retrying a failing host every minute, and at once after it reconnects", async () => {
    const host = fakePluginClient();
    const { store, dispose } = await mount([{ serverId: "srv_peer", client: host.client }]);
    for (const [wait, subs] of [
      [5_000, 2],
      [15_000, 3],
      [60_000, 4],
      [60_000, 5],
    ]) {
      host.fail("Request failed: Plugin is not available: ren-pr-watch");
      await vi.advanceTimersByTimeAsync(must(wait));
      expect(host.subs).toHaveLength(must(subs));
    }
    host.fail("Request failed: Plugin is not available: ren-pr-watch");
    await vi.advanceTimersByTimeAsync(0);
    host.setStatus("disconnected");
    flushSync();
    host.setStatus("connected");
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.subs).toHaveLength(6);
    host.push(snap("t1"));
    flushSync();
    expect(store.hostState("srv_peer")).toMatchObject({ available: true });
    dispose();
  });
});
