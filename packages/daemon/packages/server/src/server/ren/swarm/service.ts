import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { RenApi } from "@ren/client";
import {
  wakeMessageId,
  type SwarmRun,
  type SwarmStart,
  type SwarmCommitInput,
} from "@ren/protocol/ren/swarm";
import {
  resolveAgentSelection,
  resolveWorkspace,
  resolveProfile,
  type AgentRunHost,
} from "../run-host.js";
import type { SwarmActivityHost } from "./attention.js";
import { createWakeRetry } from "../wake-retry.js";
import { createSerialQueue, type SerialQueue } from "../utils.js";
import { createBoard, now } from "./board.js";
import { checkout } from "./git.js";
import { SwarmStore } from "./store.js";

export type SwarmHost = AgentRunHost & SwarmActivityHost;

const key = (run: SwarmRun) => ({
  agentId: run.originAgentId,
  namespace: "swarm" as const,
  id: run.id,
});

export function createSwarmService(
  host: SwarmHost,
  ren: RenApi,
  directory: string,
  peerTools: readonly string[],
  admit?: () => void,
) {
  const store = new SwarmStore(directory);
  const active = new Map<string, SwarmRun>();
  const queues = new Map<string, SerialQueue>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  let disposed = false;
  const isDisposed = () => disposed;
  const retries = createWakeRetry(isDisposed);

  function queueFor(run: SwarmRun) {
    const queue = queues.get(run.worktree);
    if (!queue) throw new Error("Inactive swarm");
    return queue;
  }

  function wake(run: SwarmRun) {
    return retries.send(
      run.id,
      async () => {
        if (!(await host.isThreadActive(run.originAgentId)) || disposed) return;
        const text = `Swarm ${run.name} ${run.status}. ${run.signedOffCount}/${run.peers.length} signed off, ${run.commitCount} commits on ${run.branch}. Use swarm_summary with runId ${run.id}.`;
        await ren.agents
          .ref(run.originAgentId)
          .send(text, { messageId: wakeMessageId(run.id), activeTurnBehavior: "steer" });
        if (!isDisposed()) store.delivered(run.id);
      },
      (error) => console.error("[ren-swarm] Could not wake coordinator", error),
    );
  }

  function changed(run: SwarmRun) {
    if (run.status === "active") publishWork(run);
    else if (active.delete(run.id)) {
      board.close(run);
      host.removeBackgroundWork(key(run));
      if (!Array.from(active.values()).some((other) => other.worktree === run.worktree))
        queues.delete(run.worktree);
      if (!disposed) void wake(run);
    }
    notify();
  }

  const board = createBoard(store, changed, refreshActivity);

  function activity(id: string) {
    const state = host.peerActivity(id);
    return state === "working" && board.isWaiting(id) ? "waiting" : state;
  }

  function refreshActivity(id: string) {
    const match = binding(id);
    if (!match || disposed) return;
    const value = activity(id);
    if (match.peer.activity === value) return;
    match.peer.activity = value;
    store.save(match.run);
    changed(match.run);
  }

  const unsubscribe = host.onThreadStateChanged(refreshActivity);

  function track(run: SwarmRun) {
    active.set(run.id, run);
    if (!queues.has(run.worktree)) queues.set(run.worktree, createSerialQueue());
    board.prune(run);
    changed(run);
  }

  function publishWork(run: SwarmRun) {
    const attentionReason = run.peers.some((p) => p.activity === "needs_input")
      ? "permission"
      : run.peers.some((p) => p.activity === "failed")
        ? "error"
        : undefined;
    host.setBackgroundWork({
      attentionReason,
      ...key(run),
      kind: "monitor",
      description: run.name,
      startedAt: run.startedAt,
      countsAsRunning: true,
      stop: async () => {
        await stop(run.id);
      },
    });
  }

  function current(id: string) {
    const run = active.get(id);
    if (!run || disposed) throw new Error("Inactive swarm");
    return run;
  }

  function binding(agentId: string) {
    for (const run of active.values()) {
      const peer = run.peers.find((p) => p.agentId === agentId && p.status === "active");
      if (peer) return { run, peer };
    }
    return undefined;
  }

  function peer(agentId: string) {
    const result = binding(agentId);
    if (!result || disposed) throw new Error("Inactive swarm peer");
    return [result.run, result.peer] as const;
  }

  async function stop(id: string, origin?: string) {
    const saved = store.get(id, origin);
    const queue = queues.get(saved.worktree);
    if (!active.has(id) || !queue) return saved;
    return queue(async () => {
      const run = active.get(id);
      if (!run) return store.get(id, origin);
      run.status = "stopped";
      run.finishedAt = now();
      run.claims = [];
      const working = run.peers.filter((p) => p.status === "active");
      for (const p of working) {
        p.status = "stopped";
        delete p.activity;
      }
      store.save(run);
      changed(run);
      await Promise.allSettled(working.map((p) => ren.agents.ref(p.agentId).cancel()));
      return run;
    });
  }

  async function stopFor(agentId: string) {
    for (const run of active.values()) if (run.originAgentId === agentId) await stop(run.id);
  }

  async function start(originAgentId: string, input: SwarmStart) {
    const names = new Set(input.peers.map((p) => p.name.toLowerCase()));
    if (names.has("user") || names.size !== input.peers.length)
      throw new Error("Choose distinct peer names other than user");
    const origin = await host.runOrigin(originAgentId);
    const workspaceId = input.workspaceId ?? origin.workspaceId;
    if (!workspaceId || origin.denyTools)
      throw new Error("A local workspace with tools enabled is required");
    const workspace = await resolveWorkspace(host, workspaceId);
    const target = await checkout(workspace.cwd, input.expectedBranch);
    const specs = await Promise.all(
      input.peers.map(async ({ name, profileId }) => {
        const selection = profileId ? resolveProfile(host, profileId) : origin.config;
        const { provider } = selection;
        if (!host.canUseTools(provider, peerTools))
          throw new Error(`Swarm tools unavailable for ${provider}`);
        const { model, config } = await resolveAgentSelection(host, selection, workspace.cwd);
        return {
          peer: { name, profileId, provider, model, agentId: randomUUID() },
          config,
        };
      }),
    );
    if (!(await host.isThreadActive(originAgentId)) || disposed)
      throw new Error("Inactive coordinator");
    const startedAt = now();
    const run: SwarmRun = {
      ...target,
      id: randomUUID(),
      name: input.name,
      goal: input.goal,
      originAgentId,
      workspaceId,
      startedAt,
      status: "active",
      claims: [],
      signedOffCount: 0,
      messageCount: 0,
      commitCount: 0,
      recentCommits: [],
      peers: specs.map(({ peer }) => ({
        ...peer,
        status: "active",
        activity: "working",
        lastReadId: 0,
        lastReadAt: startedAt,
        unreadCount: 0,
        commitCount: 0,
      })),
    };
    admit?.();
    store.create(run);
    track(run);
    const scratch = join(directory, run.id, "scratch");
    const agents = ren.workspaces.ref(workspaceId).agents;
    try {
      for (const { peer, config } of specs) {
        current(run.id);
        const prompt = [
          input.goal,
          `You are ${peer.name}, an equal peer with ${run.peers.map((p) => p.name).join(", ")} on shared branch ${run.branch}. Inspect independently and organize on one board. Shared scratch: ${scratch}.`,
          "Use swarm_read before editing. Share findings, check-ins every two minutes and attachment paths with swarm_post. Use swarm_wait when blocked.",
          "Use swarm_claim on files or subtrees before editing and swarm_release when finished. Commit only via swarm_commit with explicit files. Never reset, discard others' edits or push.",
          "Coordinate combined verification. Sign off with swarm_done and exit when your work is complete and the final gate is covered. All peers must sign off.",
        ].join("\n\n");
        const handle = await agents.create({
          agentId: peer.agentId,
          parent: originAgentId,
          title: peer.name,
          config,
          prompt,
          background: true,
        });
        if (run.status === "stopped") await handle.cancel();
      }
      return { ...run, runId: run.id, scratch };
    } catch (error) {
      if (active.has(run.id) && !isDisposed()) await stop(run.id);
      throw error;
    }
  }

  for (const run of store.list(undefined, "active")) {
    for (const peer of run.peers)
      if (peer.status === "active") peer.activity = activity(peer.agentId);
    store.save(run);
    track(run);
  }
  for (const run of store.list(undefined, "pending")) void wake(run);

  return {
    activeCount: () => active.size,
    start,
    stop,
    stopFor,
    board,
    peer,
    isPeer: (id: string) => !!binding(id),
    status: (id: string, origin: string) => store.get(id, origin),
    summary(id: string, origin: string) {
      const run = store.get(id, origin);
      return {
        ...run,
        elapsedSec: Math.floor(
          (Date.parse(run.finishedAt ?? now()) - Date.parse(run.startedAt)) / 1000,
        ),
      };
    },
    commit(agentId: string, input: SwarmCommitInput) {
      const [run] = peer(agentId);
      return queueFor(run)(async () => board.commit(...peer(agentId), input));
    },
    done(agentId: string, summary?: string) {
      const [run] = peer(agentId);
      return queueFor(run)(async () => board.done(...peer(agentId), summary));
    },
    note: (id: string, body: string) => board.note(current(id), body),
    messages({
      runId,
      cursor,
      limit,
    }: {
      runId: string;
      cursor?: number | undefined;
      limit?: number | undefined;
    }) {
      store.get(runId);
      return store.messages(runId, cursor, limit);
    },
    list: (agentId?: string) => store.list(agentId),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async delete(agentId: string) {
      await stopFor(agentId);
      if (disposed) return;
      store.delete(agentId);
      notify();
    },
    async dispose() {
      disposed = true;
      unsubscribe();
      listeners.clear();
      retries.dispose();
      await Promise.all(Array.from(queues.values(), (queue) => queue(async () => {})));
      board.dispose();
      for (const run of active.values()) host.removeBackgroundWork(key(run));
      store.close();
    },
  };
}
