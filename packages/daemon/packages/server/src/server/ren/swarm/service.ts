import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RemoteOrigin, RunFiles } from "@ren/protocol/ren/run-origin";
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
  type RunOwner,
  runParent,
  runOwner,
} from "../run-host.js";
import type { SwarmActivityHost } from "./attention.js";
import { createWakeRetry } from "../wake-retry.js";
import { createSerialQueue, type SerialQueue } from "../utils.js";
import { createBoard, now } from "./board.js";
import { checkout } from "./git.js";
import {
  SwarmStore,
  type SwarmPruneCandidate,
  type SwarmPruneOptions,
  type SwarmPruneResult,
} from "./store.js";

export type SwarmHost = AgentRunHost & SwarmActivityHost;

export interface SwarmServiceOptions {
  waitCoalesceMs?: number;
  readPersistMs?: number;
  idleGraceMs?: number;
  staleCheckIntervalMs?: number;
  stallWithSignalMs?: number;
  stallSilentMs?: number;
  activityBroadcastIntervalMs?: number;
}

export type SwarmChangeEvent =
  | { type: "upsert"; run: SwarmRun }
  | { type: "delete"; runIds: string[] };

type ProjectedSwarmRun = SwarmRun & { worktreeAvailable: boolean };

const DEFAULT_IDLE_GRACE_MS = 2_000;
const DEFAULT_STALE_CHECK_INTERVAL_MS = 60_000;
const DEFAULT_STALL_WITH_SIGNAL_MS = 10 * 60_000;
const DEFAULT_STALL_SILENT_MS = 15 * 60_000;
const DEFAULT_ACTIVITY_BROADCAST_INTERVAL_MS = 60_000;

const key = (run: SwarmRun) => ({
  agentId: run.originAgentId,
  namespace: "swarm" as const,
  id: run.id,
});

function newerTimestamp(a?: string, b?: string) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

function hasWorktree(worktree: string) {
  return Boolean(worktree) && existsSync(worktree) && existsSync(join(worktree, ".git"));
}

export function createSwarmService(
  host: SwarmHost,
  ren: RenApi,
  directory: string,
  peerTools: readonly string[],
  admit?: () => void,
  options?: SwarmServiceOptions,
) {
  const idleGraceMs = options?.idleGraceMs ?? DEFAULT_IDLE_GRACE_MS;
  const staleCheckIntervalMs = options?.staleCheckIntervalMs ?? DEFAULT_STALE_CHECK_INTERVAL_MS;
  const stallWithSignalMs = options?.stallWithSignalMs ?? DEFAULT_STALL_WITH_SIGNAL_MS;
  const stallSilentMs = options?.stallSilentMs ?? DEFAULT_STALL_SILENT_MS;
  const activityBroadcastIntervalMs =
    options?.activityBroadcastIntervalMs ?? DEFAULT_ACTIVITY_BROADCAST_INTERVAL_MS;
  const store = new SwarmStore(directory);
  const active = new Map<string, SwarmRun>();
  const queues = new Map<string, SerialQueue>();
  const listeners = new Set<(event: SwarmChangeEvent) => void>();
  const launching = new Set<string>();
  const escalatedIdle = new Set<string>();
  const pendingStop = new Set<string>();
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const archiveTimers = new Set<ReturnType<typeof setTimeout>>();
  const broadcastWorktreeStates = new Map<string, boolean>();
  const lastBroadcastActivityMs = new Map<string, number>();
  let staleTimer: ReturnType<typeof setInterval> | undefined;
  const notify = (event: SwarmChangeEvent) => listeners.forEach((listener) => listener(event));
  const seedBroadcastWorktreeStates = (runs: readonly ProjectedSwarmRun[]) => {
    for (const run of runs) {
      if (!broadcastWorktreeStates.has(run.id)) {
        broadcastWorktreeStates.set(run.id, run.worktreeAvailable);
      }
    }
  };
  const recordBroadcastActivity = (projected: SwarmRun) => {
    for (const p of projected.peers) {
      if (p.status !== "active") {
        lastBroadcastActivityMs.delete(p.agentId);
        continue;
      }
      const ts = Date.parse(p.lastActivityAt ?? p.lastReadAt);
      if (Number.isFinite(ts)) lastBroadcastActivityMs.set(p.agentId, ts);
    }
  };
  const publishUpsert = (projected: ProjectedSwarmRun) => {
    if (listeners.size > 0) {
      broadcastWorktreeStates.set(projected.id, projected.worktreeAvailable);
    }
    recordBroadcastActivity(projected);
    notify({ type: "upsert", run: projected });
  };
  const emitUpsert = (run: SwarmRun) => {
    publishUpsert(projectRun(run));
  };
  const shouldBroadcastActivity = (peer: SwarmRun["peers"][number]) => {
    if (peer.status !== "active" || peer.activity !== "working" || peer.unreadCount <= 0) {
      return false;
    }
    const latestMs = Date.parse(peer.lastActivityAt ?? "");
    if (!Number.isFinite(latestMs)) return false;
    const prevMs = lastBroadcastActivityMs.get(peer.agentId) ?? Date.parse(peer.lastReadAt);
    return !Number.isFinite(prevMs) || latestMs - prevMs >= activityBroadcastIntervalMs;
  };
  let disposed = false;
  const isDisposed = () => disposed;
  const retries = createWakeRetry(isDisposed);

  function queueFor(run: SwarmRun) {
    const queue = queues.get(run.worktree);
    if (!queue) throw new Error("Inactive swarm");
    return queue;
  }

  function clearIdleTimer(id: string) {
    const timer = idleTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      idleTimers.delete(id);
    }
  }

  function archivePeers(run: SwarmRun, defer = false) {
    const ids = run.peers.map((p) => p.agentId);
    const runArchive = () => {
      if (disposed) return Promise.resolve();
      return Promise.allSettled(ids.map((id) => ren.agents.ref(id).archive()));
    };
    if (!defer) return runArchive();
    const timer = setTimeout(() => {
      archiveTimers.delete(timer);
      void runArchive();
    }, 0);
    archiveTimers.add(timer);
    return Promise.resolve();
  }

  function wake(run: SwarmRun) {
    return retries.send(
      run.id,
      async () => {
        if (disposed) return;
        if (!(await host.isThreadActive(run.originAgentId))) {
          if (!isDisposed()) store.delivered(run.id);
          return;
        }
        const text = `Swarm ${run.name} ${run.status}. ${run.signedOffCount}/${run.peers.length} signed off, ${run.commitCount} commits on ${run.branch}. Use swarm_summary with runId ${run.id}.`;
        await ren.agents
          .ref(run.originAgentId)
          .send(text, { messageId: wakeMessageId(run.id), activeTurnBehavior: "steer" });
        if (!isDisposed()) store.delivered(run.id);
      },
      (error) => console.error("[ren-swarm] Could not wake coordinator", error),
    );
  }

  function checkStalled() {
    if (disposed) return;
    const currentMs = Date.now();
    for (const run of active.values()) {
      let dirty = false;
      let activityNotify = false;
      for (const peer of run.peers) {
        if (peer.status !== "active" || peer.activity !== "working" || launching.has(peer.agentId))
          continue;
        const latest = host.peerLastActivityAt?.(peer.agentId);
        if (
          latest &&
          (!peer.lastActivityAt || Date.parse(latest) > Date.parse(peer.lastActivityAt))
        ) {
          peer.lastActivityAt = latest;
          if (peer.stalledSince) {
            delete peer.stalledSince;
            dirty = true;
          }
          if (shouldBroadcastActivity(peer)) activityNotify = true;
        } else if (shouldBroadcastActivity(peer)) {
          activityNotify = true;
        }
        const anchor = peer.lastActivityAt ?? peer.lastReadAt;
        const silentMs = currentMs - Date.parse(anchor);
        const hasSignal = peer.unreadCount > 0 || run.signedOffCount > 0;
        const stalled = silentMs >= stallSilentMs || (hasSignal && silentMs >= stallWithSignalMs);
        if (stalled && !peer.stalledSince) {
          peer.stalledSince = now();
          dirty = true;
        } else if (!stalled && peer.stalledSince) {
          delete peer.stalledSince;
          dirty = true;
        }
      }
      if (dirty) {
        store.save(run);
        changed(run);
      } else if (activityNotify) {
        emitUpsert(run);
      }
    }
  }

  function syncStaleTimer() {
    if (active.size > 0 && !disposed) {
      if (!staleTimer) {
        staleTimer = setInterval(checkStalled, staleCheckIntervalMs);
        staleTimer.unref();
      }
    } else if (staleTimer) {
      clearInterval(staleTimer);
      staleTimer = undefined;
    }
  }

  async function handleIdlePeer(id: string) {
    const match = binding(id);
    if (!match || disposed || launching.has(id)) return;
    if (activity(id) !== "idle") return;
    const { run, peer } = match;
    if (peer.cancelledAt || peer.idleNudgedAt) {
      if (!escalatedIdle.has(id)) {
        escalatedIdle.add(id);
        changed(run);
      }
      return;
    }
    peer.idleNudgedAt = now();
    store.save(run);
    const unreadNote = peer.unreadCount
      ? `You have ${peer.unreadCount} unread board message${peer.unreadCount === 1 ? "" : "s"}. `
      : "";
    const text = `Your turn ended without calling swarm_done. ${unreadNote}Call swarm_read({}) to check the board, continue your work or wait with swarm_wait({}), or call swarm_done({ summary }) to sign off.`;
    try {
      await ren.agents.ref(id).send(text, {
        messageId: `swarm:${run.id}:idle-nudge:${id}`,
        activeTurnBehavior: "steer",
      });
      if (!isDisposed() && binding(id) && activity(id) === "idle") {
        scheduleIdleCheck(id);
      }
    } catch {
      if (!isDisposed() && binding(id)?.peer.activity === "idle") {
        escalatedIdle.add(id);
        changed(run);
      }
    }
  }

  function handleStoppedPeer(id: string) {
    const match = binding(id);
    if (!match || disposed) return;
    const { run, peer } = match;
    clearIdleTimer(id);
    const currentActivity = activity(id);
    if (currentActivity !== "idle") pendingStop.add(id);
    else pendingStop.delete(id);
    peer.cancelledAt = now();
    delete peer.stalledSince;
    escalatedIdle.add(id);
    store.save(run);
    changed(run);
  }

  function scheduleIdleCheck(id: string) {
    if (disposed || launching.has(id) || idleTimers.has(id)) return;
    const timer = setTimeout(() => {
      idleTimers.delete(id);
      void handleIdlePeer(id);
    }, idleGraceMs);
    idleTimers.set(id, timer);
  }

  function changed(run: SwarmRun) {
    if (run.status === "active") {
      if (!run.originServerId) publishWork(run);
      syncStaleTimer();
    } else if (active.delete(run.id)) {
      for (const p of run.peers) {
        clearIdleTimer(p.agentId);
        escalatedIdle.delete(p.agentId);
        pendingStop.delete(p.agentId);
        launching.delete(p.agentId);
      }
      syncStaleTimer();
      board.close(run);
      if (!run.originServerId) host.removeBackgroundWork(key(run));
      if (!Array.from(active.values()).some((other) => other.worktree === run.worktree))
        queues.delete(run.worktree);
      if (!disposed) {
        if (!run.originServerId) void wake(run);
        if (run.status === "finished") void archivePeers(run, true);
      }
    }
    emitUpsert(run);
  }

  const board = createBoard(
    store,
    changed,
    refreshActivity,
    options?.waitCoalesceMs !== undefined || options?.readPersistMs !== undefined
      ? {
          ...(options.waitCoalesceMs !== undefined
            ? { waitCoalesceMs: options.waitCoalesceMs }
            : {}),
          ...(options.readPersistMs !== undefined ? { readPersistMs: options.readPersistMs } : {}),
        }
      : undefined,
  );

  function activity(id: string) {
    const state = host.peerActivity(id);
    return board.isWaiting(id) && (state === "working" || state === "idle") ? "waiting" : state;
  }

  function refreshActivity(id: string) {
    const match = binding(id);
    if (!match || disposed) return;
    const { run, peer } = match;
    const value = activity(id);
    const latest = host.peerLastActivityAt?.(id);
    let dirty = false;
    if (latest && (!peer.lastActivityAt || Date.parse(latest) > Date.parse(peer.lastActivityAt))) {
      peer.lastActivityAt = latest;
      if (peer.stalledSince) {
        delete peer.stalledSince;
        dirty = true;
      }
    }
    if (value !== "working" && peer.stalledSince) {
      delete peer.stalledSince;
      dirty = true;
    }
    if (value === "idle") {
      pendingStop.delete(id);
      if (peer.cancelledAt) {
        clearIdleTimer(id);
        if (!escalatedIdle.has(id)) {
          escalatedIdle.add(id);
          dirty = true;
        }
      } else if (!launching.has(id) && !escalatedIdle.has(id)) {
        scheduleIdleCheck(id);
      }
    } else {
      clearIdleTimer(id);
      const settlingStop = pendingStop.has(id) && (value === "working" || value === "waiting");
      if (!settlingStop) {
        pendingStop.delete(id);
        if (peer.cancelledAt) {
          delete peer.cancelledAt;
          dirty = true;
        }
        if (escalatedIdle.delete(id)) dirty = true;
      }
    }
    if (peer.activity !== value) {
      peer.activity = value;
      dirty = true;
    }
    if (dirty) {
      store.save(run);
      changed(run);
      return;
    }
    if (shouldBroadcastActivity(peer)) emitUpsert(run);
  }

  function workspaceChanged(workspaceId: string) {
    if (disposed || listeners.size === 0) return;
    for (const saved of store.listByWorkspace(workspaceId)) {
      const prev = broadcastWorktreeStates.get(saved.id);
      const projected = projectRun(saved);
      if (prev === undefined || prev !== projected.worktreeAvailable) {
        publishUpsert(projected);
      }
    }
  }

  const unsubscribe = host.onThreadStateChanged(refreshActivity);
  const unsubscribeStop = host.onThreadStopped?.(handleStoppedPeer) ?? (() => undefined);
  const unsubscribeWorkspace =
    host.onWorkspaceBackingChanged?.(workspaceChanged) ?? (() => undefined);

  function track(run: SwarmRun) {
    active.set(run.id, run);
    if (!queues.has(run.worktree)) queues.set(run.worktree, createSerialQueue());
    board.prune(run);
    for (const p of run.peers) {
      if (
        p.status === "active" &&
        p.activity === "idle" &&
        !launching.has(p.agentId) &&
        !p.cancelledAt &&
        !escalatedIdle.has(p.agentId)
      ) {
        scheduleIdleCheck(p.agentId);
      }
    }
    changed(run);
  }

  function attention(run: SwarmRun) {
    return run.peers.some((p) => p.activity === "needs_input")
      ? "permission"
      : run.peers.some(
            (p) =>
              p.activity === "failed" ||
              Boolean(p.stalledSince) ||
              (p.activity === "idle" && escalatedIdle.has(p.agentId)),
          )
        ? "error"
        : undefined;
  }

  function publishWork(run: SwarmRun) {
    host.setBackgroundWork({
      attentionReason: attention(run),
      ...key(run),
      kind: "monitor",
      description: run.name,
      startedAt: run.startedAt,
      countsAsRunning: true,
      stop: async () => {
        await stop(run.id, runOwner(run));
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

  async function stop(id: string, origin?: RunOwner) {
    const saved = store.get(id, origin);
    const queue = queues.get(saved.worktree);
    if (!active.has(id) || !queue) return projectRun(saved);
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
        delete p.stalledSince;
        delete p.cancelledAt;
      }
      store.save(run);
      changed(run);
      await Promise.allSettled(working.map((p) => ren.agents.ref(p.agentId).cancel()));
      await archivePeers(run, false);
      return projectRun(run);
    });
  }

  async function stopFor(agentId: string) {
    for (const run of active.values())
      if (!run.originServerId && run.originAgentId === agentId) await stop(run.id, runOwner(run));
  }

  async function start(owner: string | RemoteOrigin, input: SwarmStart, files?: RunFiles) {
    const originAgentId = typeof owner === "string" ? owner : owner.originAgentId;
    const names = new Set(input.peers.map((p) => p.name.toLowerCase()));
    if (names.has("user") || names.size !== input.peers.length)
      throw new Error("Choose distinct peer names other than user");
    const origin = typeof owner === "string" ? await host.runOrigin(originAgentId) : owner;
    const workspaceId =
      input.workspaceId ?? ("workspaceId" in origin ? origin.workspaceId : undefined);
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
    if ((typeof owner === "string" && !(await host.isThreadActive(originAgentId))) || disposed)
      throw new Error("Inactive coordinator");
    const startedAt = now();
    const run: SwarmRun = {
      ...target,
      id: randomUUID(),
      name: input.name,
      originAgentId,
      ...(typeof owner === "string" ? {} : { originServerId: owner.originServerId }),
      ...(files ? { files } : {}),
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
        lastActivityAt: startedAt,
        lastReadId: 0,
        lastReadAt: startedAt,
        unreadCount: 0,
        commitCount: 0,
      })),
    };
    admit?.();
    for (const p of run.peers) launching.add(p.agentId);
    store.create(run, input.goal);
    track(run);
    const scratch = join(directory, run.id, "scratch");
    const agents = ren.workspaces.ref(workspaceId).agents;
    const peerNames = run.peers.map((p) => p.name).join(", ");
    try {
      current(run.id);
      const results = await Promise.allSettled(
        specs.map(async ({ peer, config }) => {
          const prompt = [
            input.goal,
            ...(files ? [`Uploaded references on this host: ${JSON.stringify(files)}`] : []),
            `You are ${peer.name}, an equal peer with ${peerNames} on shared branch ${run.branch}. Inspect independently and organize on one board. Shared scratch: ${scratch} (also set in $REN_SWARM_SCRATCH).`,
            "Use swarm_read({}) before editing. Share concise findings, check-ins every two minutes, and local attachment paths with swarm_post({ body, attachments }) (body <= 8192 chars; put long reports and artifacts in $REN_SWARM_SCRATCH instead of long chat posts). Use swarm_wait({ timeoutSec }) (1-150s, default 90) when waiting for peers.",
            "Use swarm_claim({ paths, note }) before editing (Git worktree paths only, never $REN_SWARM_SCRATCH; 1-128 paths or a subtree; optional note <= 512 chars) and swarm_release({ paths }) when finished. Commit only via swarm_commit({ paths, message }) with explicit individual file paths (never directories; message <= 8192 chars). Never reset, discard others' edits or push.",
            "Coordinate combined verification. Sign off with swarm_done({ summary }) (optional summary <= 4096 chars) and exit when your work is complete and the final gate is covered. All peers must sign off.",
          ].join("\n\n");
          const handle = await agents.create({
            agentId: peer.agentId,
            parent: runParent(owner),
            title: peer.name,
            config,
            env: { REN_SWARM_SCRATCH: scratch },
            prompt,
            background: true,
          });
          if (run.status === "stopped" || isDisposed()) {
            await handle.cancel().catch(() => undefined);
            await handle.archive().catch(() => undefined);
          }
          return handle;
        }),
      );
      for (const p of run.peers) launching.delete(p.agentId);
      const failed = results.find(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      if (failed) {
        if (active.has(run.id) && !isDisposed()) await stop(run.id, runOwner(run));
        else {
          await Promise.allSettled(
            results
              .filter((result) => result.status === "fulfilled")
              .map(async ({ value: handle }) => {
                await handle.cancel().catch(() => undefined);
                await handle.archive().catch(() => undefined);
              }),
          );
        }
        throw failed.reason;
      }
      if (run.status !== "active" || isDisposed()) {
        await Promise.allSettled(
          results
            .filter((result) => result.status === "fulfilled")
            .map(async ({ value: handle }) => {
              await handle.cancel().catch(() => undefined);
              await handle.archive().catch(() => undefined);
            }),
        );
        throw new Error("Inactive swarm");
      }
      for (const p of run.peers) refreshActivity(p.agentId);
      return { ...projectRun(run), runId: run.id, scratch };
    } catch (error) {
      for (const p of run.peers) launching.delete(p.agentId);
      if (active.has(run.id) && !isDisposed()) await stop(run.id, runOwner(run));
      throw error;
    }
  }

  function projectRun(saved: SwarmRun): ProjectedSwarmRun {
    const live = active.get(saved.id);
    const base = live ?? saved;
    const worktreeAvailable = hasWorktree(base.worktree);
    if (!live) return { ...base, worktreeAvailable };
    return {
      ...live,
      ...(live.originServerId ? { attentionReason: attention(live) } : {}),
      worktreeAvailable,
      peers: live.peers.map((p) => {
        if (p.status !== "active") return { ...p };
        const latest = newerTimestamp(p.lastActivityAt, host.peerLastActivityAt?.(p.agentId));
        return latest && latest !== p.lastActivityAt ? { ...p, lastActivityAt: latest } : { ...p };
      }),
      claims: live.claims.map((c) => ({ ...c })),
      recentCommits: live.recentCommits.map((c) => ({ ...c, files: [...c.files] })),
    };
  }

  for (const run of store.list(undefined, "active")) {
    for (const peer of run.peers) {
      if (peer.status === "active") {
        peer.activity = activity(peer.agentId);
        peer.lastActivityAt = newerTimestamp(
          newerTimestamp(peer.lastActivityAt, peer.lastReadAt),
          host.peerLastActivityAt?.(peer.agentId) ?? run.startedAt,
        );
        if (peer.activity === "idle" && (peer.idleNudgedAt || peer.cancelledAt)) {
          escalatedIdle.add(peer.agentId);
        }
      }
    }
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
    status: (id: string, origin: RunOwner) => projectRun(store.get(id, origin)),
    summary(id: string, origin: RunOwner) {
      const run = projectRun(store.get(id, origin));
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
    note(id: string, body: string, owner?: RunOwner) {
      store.get(id, owner);
      return board.note(current(id), body);
    },
    messages({
      runId,
      owner,
      cursor,
      limit,
    }: {
      runId: string;
      owner?: RunOwner | undefined;
      cursor?: number | undefined;
      limit?: number | undefined;
    }) {
      store.get(runId, owner);
      return store.messages(runId, cursor, limit);
    },
    goal(id: string, owner?: RunOwner) {
      const saved = store.get(id, owner);
      const prev = broadcastWorktreeStates.get(saved.id);
      const projected = projectRun(saved);
      if (prev !== undefined && prev !== projected.worktreeAvailable) {
        publishUpsert(projected);
      }
      return {
        goal: store.getGoal(id),
        worktreeAvailable: projected.worktreeAvailable,
      };
    },
    workspaceChanged,
    list: (agentId?: string, serverId?: string) =>
      store.list(agentId, undefined, serverId).map(projectRun),
    subscribe(
      listener: (event: SwarmChangeEvent) => void,
      initialRuns?: readonly ProjectedSwarmRun[],
    ) {
      if (initialRuns) {
        seedBroadcastWorktreeStates(initialRuns);
      } else {
        for (const saved of store.list()) {
          if (!broadcastWorktreeStates.has(saved.id)) {
            broadcastWorktreeStates.set(saved.id, hasWorktree(saved.worktree));
          }
        }
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) broadcastWorktreeStates.clear();
      };
    },
    pruneArtifacts(
      canPruneRun: (run: SwarmPruneCandidate) => boolean,
      options?: SwarmPruneOptions,
    ): SwarmPruneResult | null {
      if (disposed) return null;
      return store.pruneArtifacts(canPruneRun, options);
    },
    async delete(agentId: string) {
      await stopFor(agentId);
      if (disposed) return;
      const deletedIds = store.delete(agentId);
      for (const id of deletedIds) broadcastWorktreeStates.delete(id);
      if (deletedIds.length) notify({ type: "delete", runIds: deletedIds });
    },
    async dispose() {
      disposed = true;
      if (staleTimer) {
        clearInterval(staleTimer);
        staleTimer = undefined;
      }
      for (const timer of idleTimers.values()) clearTimeout(timer);
      idleTimers.clear();
      for (const timer of archiveTimers) clearTimeout(timer);
      archiveTimers.clear();
      unsubscribe();
      unsubscribeStop();
      unsubscribeWorkspace();
      listeners.clear();
      broadcastWorktreeStates.clear();
      lastBroadcastActivityMs.clear();
      retries.dispose();
      await Promise.all(Array.from(queues.values(), (queue) => queue(async () => {})));
      board.dispose();
      for (const run of active.values())
        if (!run.originServerId) host.removeBackgroundWork(key(run));
      store.close();
    },
  };
}
