import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { asHostId } from "../daemon/hostRef";
import { createRoot, createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import type { DiffCompare } from "../daemon/domain";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createSwarmGit } from "./swarmGit";
import { createSwarmStore } from "./swarmStore";

it("isolates coordinator and peer lookups and RPCs across disconnect and replacement", async () => {
  const local = fakePluginClient();
  const remote = fakePluginClient();
  const replacement = fakePluginClient();
  const home = { serverId: "home", client: local.client };
  const peer = { serverId: "remote", client: remote.client };
  const { store, setHosts, dispose } = createRoot((dispose) => {
    const [hosts, setHosts] = createSignal([home, peer]);
    return {
      store: createSwarmStore({
        hosts,
        primaryHostId: () => "home",
        registeredPeers: () => ["remote"],
      }),
      setHosts,
      dispose,
    };
  });
  const snapshot = (name: string) => ({
    runs: [{ id: "r", originAgentId: "a", peers: [{ agentId: "p" }], name }],
  });
  try {
    flush();
    local.push(snapshot("local"));
    remote.push(snapshot("other"));
    store.open(asHostId("remote"), "r");
    flush();
    expect(store.target()?.hostId).toBe("remote");
    expect(store.runsFor("a")[0]?.name).toBe("local");
    expect(store.runsFor("remote:p")[0]?.name).toBe("other");
    expect(store.runsFor("remote:a")[0]?.name).toBe("other");
    expect(store.runsFor("remote:b")).toEqual([]);
    await store.getMessages("remote", "r", 12);
    await store.postNote("remote", "r", "  check  ");
    expect(remote.invoke.mock.calls).toEqual([
      ["ren-swarm", "get-messages", { runId: "r", cursor: 12, limit: 100 }],
      ["ren-swarm", "post-note", { runId: "r", body: "check" }],
    ]);
    setHosts([home]);
    flush();
    expect(store.lookup("remote", "r")?.name).toBe("other");
    expect(store.available("remote")).toBe(false);
    await expect(store.stop("remote", "r")).rejects.toThrow(Error);
    await expect(store.postNote("remote", "r", "note")).rejects.toThrow(Error);
    await expect(store.getMessages("remote", "r", 0)).rejects.toThrow(Error);
    setHosts([home, { ...peer, client: replacement.client }]);
    flush();
    expect(store.available("remote")).toBe(false);
    replacement.push(snapshot("rejoined"));
    remote.push(snapshot("stale"));
    flush();
    expect(store.lookup("remote", "r")?.name).toBe("rejoined");
    await store.stop("remote", "r");
    expect(replacement.invoke).toHaveBeenCalledWith("ren-swarm", "stop", { runId: "r" });
    expect(local.invoke).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("applies scoped upsert and delete deltas and caches goals per host", async () => {
  const local = fakePluginClient(async (_, method, input) => {
    if (method === "get-goal") return { goal: `local-${(input as { runId: string }).runId}` };
    return {};
  });
  const remote = fakePluginClient(async (_, method, input) => {
    if (method === "get-goal")
      return { goal: `remote-${(input as { runId: string }).runId}`, worktreeAvailable: false };
    return {};
  });
  const { store, dispose } = createRoot((dispose) => ({
    store: createSwarmStore({
      hosts: () => [
        { serverId: "home", client: local.client },
        { serverId: "remote", client: remote.client },
      ],
      primaryHostId: () => "home",
      registeredPeers: () => ["remote"],
    }),
    dispose,
  }));
  try {
    flush();
    local.push({
      runs: [
        { id: "r1", originAgentId: "a", peers: [{ agentId: "p1" }], name: "first" },
        { id: "r0", originAgentId: "a", peers: [{ agentId: "p0" }], name: "archived" },
      ],
    });
    remote.push({
      runs: [{ id: "r1", originAgentId: "a", peers: [{ agentId: "p1" }], name: "remote-first" }],
    });
    flush();

    const archivedBefore = store.lookup(null, "r0");
    local.push({
      type: "upsert",
      run: { id: "r1", originAgentId: "a", peers: [{ agentId: "p1" }], name: "first-updated" },
    });
    flush();
    expect(store.lookup(null, "r1")?.name).toBe("first-updated");
    expect(store.lookup(null, "r0")).toBe(archivedBefore);

    local.push({
      type: "upsert",
      run: { id: "r2", originAgentId: "a", peers: [{ agentId: "p2" }], name: "newest" },
    });
    flush();
    expect(store.runsFor("a").map((run) => run.id)).toEqual(["r2", "r1", "r0"]);

    expect(await store.getGoal(null, "r1")).toEqual({ goal: "local-r1" });
    expect(await store.getGoal("remote", "r1")).toEqual({
      goal: "remote-r1",
      worktreeAvailable: false,
    });
    expect(store.cachedGoal(null, "r1")).toBe("local-r1");
    expect(store.cachedGoal("remote", "r1")).toBe("remote-r1");

    local.push({ type: "delete", runIds: ["r1"] });
    flush();
    expect(store.runsFor("a").map((run) => run.id)).toEqual(["r2", "r0"]);
    expect(store.cachedGoal(null, "r1")).toBeNull();
    expect(store.cachedGoal("remote", "r1")).toBe("remote-r1");
  } finally {
    dispose();
  }
});

it("keeps cross-host coordinators and local peer membership separate while a host goes offline", async () => {
  const home = fakePluginClient();
  const peer = fakePluginClient();
  const { store, dispose } = createRoot((dispose) => ({
    dispose,
    store: createSwarmStore({
      hosts: () => [
        { serverId: "home", client: home.client },
        { serverId: "remote", client: peer.client },
      ],
      primaryHostId: () => "home",
    }),
  }));
  try {
    flush();
    const run = { id: "r", originAgentId: "a", originServerId: "home", peers: [{ agentId: "p" }] };
    home.push({ runs: [] });
    peer.push({ type: "upsert", run });
    flush();
    expect(store.runsFor("a")).toMatchObject([{ id: "r", hostId: "remote" }]);
    expect(store.runsFor("remote:a")).toEqual([]);
    expect(store.runsFor("p")).toEqual([]);
    expect(store.runsFor("remote:p")).toEqual(store.runsFor("a"));
    peer.close();
    flush();
    expect(store.runsFor("a")[0]?.hostId).toBe("remote");
    await expect(store.getMessages("remote", "r", 0)).rejects.toThrow(Error);
    expect(home.invoke).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("gates swarmGit diff bodies to the active diff mode on the changes tab only", () => {
  const compares: DiffCompare[] = [];
  const client = {
    observeDiff: vi.fn((compare: DiffCompare) => {
      compares.push(compare);
      return {
        subscriptionId: `sub-${compares.length}`,
        ready: new Promise<never>(() => {}),
        subscribe: () => () => {},
        release: vi.fn().mockResolvedValue(undefined),
      };
    }),
    git: {
      listCheckoutCommits: vi.fn().mockResolvedValue({ commits: [], baseRef: "base-sha" }),
      getCommitFileDiff: vi.fn().mockResolvedValue(null),
    },
  };
  const run: SwarmRun = {
    id: "r1",
    originAgentId: "a",
    name: "swarm",
    status: "active",
    workspaceId: "ws-1",
    worktree: "/repo/swarm",
    worktreeAvailable: true,
    branch: "feat/swarm",
    baseCommit: "base-sha",
    startedAt: "2026-01-01T00:00:00Z",
    peers: [],
    claims: [],
    recentCommits: [],
    signedOffCount: 0,
    messageCount: 0,
    commitCount: 1,
  };
  const button = {} as HTMLElement;
  const { swarmGit, dispose } = createRoot((dispose) => ({
    swarmGit: createSwarmGit(
      {
        connState: () => "connected",
        getClientForHost: () => client as never,
        epochForHost: () => 1,
      },
      null,
      () => run,
    ),
    dispose,
  }));
  try {
    flush();
    expect(compares).toHaveLength(0);

    swarmGit.open("commits", button);
    flush();
    expect(compares).toHaveLength(2);
    expect(compares.every((compare) => compare.includeBodies === false)).toBe(true);
    expect(swarmGit.diff.branch.includeBodies?.()).toBe(false);
    expect(swarmGit.diff.uncommitted.includeBodies?.()).toBe(false);

    swarmGit.setView({ tab: "changes", path: null, sha: null });
    flush();
    expect(compares).toHaveLength(3);
    expect(compares.at(-1)).toMatchObject({ base: { rev: "base-sha" } });
    expect(compares.at(-1)).not.toHaveProperty("includeBodies");
    expect(swarmGit.diff.branch.includeBodies?.()).toBe(true);
    expect(swarmGit.diff.uncommitted.includeBodies?.()).toBe(false);

    swarmGit.setView({ tab: "commits", path: null, sha: null });
    flush();
    expect(compares).toHaveLength(4);
    expect(compares.at(-1)).toMatchObject({
      base: { rev: "base-sha" },
      includeBodies: false,
    });
  } finally {
    dispose();
  }
});
