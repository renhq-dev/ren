import { flush, createRoot, createSignal } from "solid-js";
import { expect, it } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createPluginSnapshots } from "../daemon/pluginHosts";
import { createWorkflowStore } from "./workflowStore";
import { activeWorkflows, workflowWakeId } from "./workflow";
import { wakeMessageId, parseWakeMessageId } from "@ren/protocol/ren/workflows";

it("recognizes only terminal workflow messages on the protocol boundary", () => {
  for (const id of [
    wakeMessageId("run-1"),
    "workflow::terminal",
    "workflow:1:terminal:2",
    "workflow:foo bar:terminal",
    "pr-watch:1:1",
  ])
    expect(workflowWakeId(id)).toEqual(parseWakeMessageId(id)?.runId);
});

it("routes identical thread and run IDs by host and drops retired streams", async () => {
  const local = fakePluginClient();
  const remote = fakePluginClient();
  const primary = { serverId: "home", client: local.client };
  const peer = { serverId: "peer", client: remote.client };
  const { store, setHosts, setRegistered, dispose } = createRoot((dispose) => {
    const [hosts, setHosts] = createSignal([primary, peer]);
    const [registeredPeers, setRegistered] = createSignal(["peer"]);
    return {
      setRegistered,
      store: createWorkflowStore({ hosts, registeredPeers, primaryHostId: () => "home" }),
      setHosts,
      dispose,
    };
  });
  flush();
  const snap = (name: string) => ({ runs: [{ originAgentId: "a", id: "1", name }] });
  try {
    expect(store.pending(null)).toBe(true);
    expect(store.pending()).toBe(true);
    expect(store.pending("absent")).toBe(false);
    local.push(snap("self"));
    flush();
    expect(store.pending(null)).toBe(false);
    expect(store.pending("peer")).toBe(true);
    expect(store.pending()).toBe(true);
    remote.push(snap("remote"));
    flush();
    expect(store.pending()).toBe(false);
    expect(store.runsFor("a")[0]?.name).toBe("self");
    expect(store.runsFor("peer:a")[0]?.name).toBe("remote");
    expect(store.runsFor("peer:b")).toEqual([]);
    await store.stop("peer", "1");
    expect(remote.invoke).toHaveBeenCalledWith("ren-workflows", "stop", { runId: "1" });
    const replacement = fakePluginClient();
    setHosts([primary, { serverId: "peer", client: replacement.client }]);
    flush();
    remote.push(snap("retired"));
    flush();
    expect(store.runsFor("peer:a")[0]?.name).toBe("remote");
    expect(store.available("peer")).toBe(false);
    await expect(store.stop("peer", "1")).rejects.toThrow(Error);
    replacement.push(snap("latest"));
    flush();
    expect(store.runsFor("peer:a")[0]?.name).toBe("latest");
    expect(store.available("peer")).toBe(true);
    replacement.close();
    flush();
    expect(store.pending("peer")).toBe(false);
    expect(store.available("peer")).toBe(false);
    await expect(store.resume("peer", "1")).rejects.toThrow(Error);
    setHosts([primary]);
    flush();
    remote.push(snap("late"));
    flush();
    expect(store.runsFor("peer:a")[0]?.name).toBe("latest");
    expect(store.available("peer")).toBe(false);
    await expect(store.resume("peer", "1")).rejects.toThrow(Error);
    setRegistered([]);
    flush();
    expect(store.runsFor("peer:a")).toEqual([]);
    expect(store.available(null)).toBe(true);
    await expect(store.result("peer", "1")).rejects.toThrow(Error);
    expect(local.invoke).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("scopes interruption successors to the originating host and thread", () => {
  const local = fakePluginClient(),
    peer = fakePluginClient();
  const { store, dispose } = createRoot((dispose) => ({
    dispose,
    store: createWorkflowStore({
      hosts: () => [
        { serverId: "home", client: local.client },
        { serverId: "peer", client: peer.client },
      ],
      primaryHostId: () => "home",
    }),
  }));
  flush();
  const original = { originAgentId: "a", id: "1", status: "interrupted" };
  const successor = { originAgentId: "a", id: "2", resumeRunId: "1", status: "succeeded" };
  try {
    local.push({ runs: [successor, original] });
    peer.push({ runs: [{ ...successor, originAgentId: "b" }, original] });
    flush();
    expect(activeWorkflows(store.runsFor("a"))).toEqual([]);
    expect(activeWorkflows(store.runsFor("peer:a"))).toEqual([{ ...original, hostId: "peer" }]);
    peer.push({ runs: [successor, original] });
    flush();
    expect(activeWorkflows(store.runsFor("peer:a"))).toEqual([]);
    expect(store.runsFor("peer:a")).toHaveLength(2);
  } finally {
    dispose();
  }
});

it("marks a reconnecting peer pending when it previously disconnected before its first snapshot and on same-client renewal", () => {
  const local = fakePluginClient();
  const initialPeer = fakePluginClient();
  const reconnectedPeer = fakePluginClient();
  const primary = { serverId: "home", client: local.client };
  const { store, setHosts, dispose } = createRoot((dispose) => {
    const [hosts, setHosts] = createSignal([
      primary,
      { serverId: "peer", client: initialPeer.client },
    ]);
    return {
      store: createWorkflowStore({
        hosts,
        registeredPeers: () => ["peer"],
        primaryHostId: () => "home",
      }),
      setHosts,
      dispose,
    };
  });
  flush();
  try {
    expect(store.pending("peer")).toBe(true);
    expect(store.available("peer")).toBe(false);
    initialPeer.close();
    flush();
    expect(store.pending("peer")).toBe(false);
    initialPeer.setStatus("disconnected");
    initialPeer.setStatus("connected");
    flush();
    expect(store.pending("peer")).toBe(true);
    setHosts([primary]);
    flush();
    expect(store.pending("peer")).toBe(false);
    setHosts([primary, { serverId: "peer", client: reconnectedPeer.client }]);
    flush();
    expect(store.pending("peer")).toBe(true);
    reconnectedPeer.push({ runs: [{ originAgentId: "a", id: "1", name: "fresh" }] });
    flush();
    expect(store.pending("peer")).toBe(false);
    expect(store.runsFor("peer:a")[0]?.name).toBe("fresh");

    const thirdPeer = fakePluginClient();
    setHosts([primary, { serverId: "peer", client: thirdPeer.client }]);
    flush();
    expect(store.pending("peer")).toBe(false);
    expect(store.runsFor("peer:a")[0]?.name).toBe("fresh");
  } finally {
    dispose();
  }
});

it("keeps hostState null while the initial plugin snapshot is pending", () => {
  const peer = fakePluginClient();
  const { snapshots, dispose } = createRoot((dispose) => ({
    snapshots: createPluginSnapshots(
      {
        hosts: () => [{ serverId: "peer", client: peer.client }],
        primaryHostId: () => "home",
        registeredPeers: () => ["peer"],
        connected: () => true,
      },
      "ren-pr-watch",
    ),
    dispose,
  }));
  flush();
  try {
    expect(snapshots.pending("peer")).toBe(true);
    expect(snapshots.hostState("peer")).toBeNull();
    peer.push({ watches: [] });
    flush();
    expect(snapshots.pending("peer")).toBe(false);
    expect(snapshots.hostState("peer")).toEqual({ available: true, snapshot: { watches: [] } });
  } finally {
    dispose();
  }
});

it("matches the full origin across hosts and resumes through the caller with the execution server", async () => {
  const home = fakePluginClient();
  const peer = fakePluginClient(async () => ({
    entries: [{ kind: "result", result: 42 }],
    nextCursor: null,
  }));
  const { store, dispose } = createRoot((dispose) => ({
    dispose,
    store: createWorkflowStore({
      hosts: () => [
        { serverId: "home", client: home.client },
        { serverId: "peer", client: peer.client },
      ],
      primaryHostId: () => "home",
    }),
  }));
  try {
    flush();
    const run = { originAgentId: "a", id: "1", status: "interrupted" };
    home.push({
      runs: [
        { ...run, id: "2", resumeRunId: "1", status: "succeeded" },
        { ...run, id: "3", originServerId: "peer" },
      ],
    });
    peer.push({ runs: [{ ...run, originServerId: "home" }] });
    flush();
    expect(activeWorkflows(store.runsFor("a"))).toMatchObject([{ id: "1", hostId: "peer" }]);
    expect(store.runsFor("peer:a")).toMatchObject([{ id: "3", hostId: null }]);
    await store.resume("peer", "1");
    expect(home.invoke).toHaveBeenCalledWith("ren-workflows", "resume-remote", {
      runId: "1",
      serverId: "peer",
      agentId: "a",
    });
    expect(await store.result("peer", "1")).toBe(42);
    expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "get-history", {
      runId: "1",
      cursor: 0,
      limit: 20,
    });
    await store.resume(null, "3");
    expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "resume-remote", {
      runId: "3",
      serverId: "home",
      agentId: "a",
    });
    peer.close();
    flush();
    await expect(store.resume("peer", "1")).rejects.toThrow(Error);
    await expect(store.resume(null, "3")).rejects.toThrow(Error);
    expect(home.invoke).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});
