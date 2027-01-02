import { join } from "node:path";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  SWARM_PLUGIN_ID,
  SwarmStartSchema,
  SwarmRunInputSchema,
  SwarmFilterSchema,
  SwarmStateEventSchema,
  SwarmClaimSchema,
  SwarmReleaseSchema,
  SwarmPostSchema,
  SwarmCommitInputSchema,
  SwarmWaitInputSchema,
  SwarmDoneInputSchema,
  type SwarmRun,
} from "@ren/protocol/ren/swarm";
import { z } from "zod";
import { handleRenRpcs, handleStateSubscription } from "../rpc.js";
import { renStateDir } from "../state-dir.js";
import { defineRenTool } from "../tools.js";
import { createSwarmService, type SwarmHost } from "./service.js";
import type { SwarmPruneCandidate } from "./store.js";

function matchesAgent(run: SwarmRun, agentId?: string) {
  if (!agentId) return true;
  return run.originAgentId === agentId || run.peers.some((peer) => peer.agentId === agentId);
}

export function createSwarm(host: SwarmHost, admit: () => void) {
  let service: ReturnType<typeof createSwarmService> | undefined;
  function current() {
    if (!service) throw new Error("Swarm service unavailable");
    return service;
  }
  function contribute(server: PluginServerContext) {
    const runs = createSwarmService(
      host,
      server.ren,
      join(renStateDir(), "swarms"),
      peerTools.map((tool) => tool.name),
      admit,
    );
    service = runs;
    const archive = server.addHook("agent.archive.after", ({ agent }) => runs.stopFor(agent.id));
    const deleted = host.onThreadDeleted(
      (id) =>
        void runs
          .delete(id)
          .catch((error: unknown) => console.error("[ren-swarm] Could not delete runs", error)),
    );
    handleRenRpcs(server, SWARM_PLUGIN_ID, {
      stop: ({ runId }) => runs.stop(runId),
      "post-note": ({ runId, body }) => runs.note(runId, body),
      "get-messages": (input) => runs.messages(input),
      "get-goal": ({ runId }) => runs.goal(runId),
    });
    handleStateSubscription(
      server,
      SwarmFilterSchema,
      SwarmStateEventSchema,
      ({ agentId }, push) => {
        const initial = runs.list(agentId);
        const knownIds = agentId ? new Set(initial.map((run) => run.id)) : null;
        push({ runs: initial });
        const pendingUpserts = new Map<string, SwarmRun>();
        const pendingDeletes = new Set<string>();
        let scheduled = false;
        let active = true;
        const flush = () => {
          scheduled = false;
          if (!active) return;
          if (pendingDeletes.size > 0) {
            const runIds = [...pendingDeletes];
            pendingDeletes.clear();
            push({ type: "delete", runIds });
          }
          if (pendingUpserts.size > 0) {
            const upserts = [...pendingUpserts.values()];
            pendingUpserts.clear();
            for (const run of upserts) push({ type: "upsert", run });
          }
        };
        const unsubscribe = runs.subscribe((event) => {
          if (event.type === "upsert") {
            if (!matchesAgent(event.run, agentId)) return;
            knownIds?.add(event.run.id);
            pendingDeletes.delete(event.run.id);
            pendingUpserts.set(event.run.id, event.run);
          } else {
            let matched = false;
            for (const id of event.runIds) {
              if (knownIds && !knownIds.delete(id)) continue;
              matched = true;
              pendingUpserts.delete(id);
              pendingDeletes.add(id);
            }
            if (!matched) return;
          }
          if (!scheduled) {
            scheduled = true;
            queueMicrotask(flush);
          }
        }, initial);
        return () => {
          active = false;
          pendingUpserts.clear();
          pendingDeletes.clear();
          unsubscribe();
        };
      },
    );
    return () => {
      archive();
      deleted();
      service = undefined;
      return runs.dispose();
    };
  }
  const tools = [
    defineRenTool({
      name: "start_swarm",
      title: "Start swarm",
      input: SwarmStartSchema,
      description:
        "Start 2 to 8 equal peers on one local Git workspace branch. Give the same verbatim goal to all peers. Choose distinct names and optional profileId per peer from list_profiles, defaulting to your configuration. A terminal message wakes this thread.",
      async execute(input, { agentId }) {
        return { structuredContent: await current().start(agentId, input) };
      },
    }),
    defineRenTool({
      name: "swarm_status",
      title: "Swarm status",
      input: SwarmRunInputSchema,
      description: "Check this thread's swarm, peers, unread counts, claims and sign-offs.",
      async execute({ runId }, { agentId }) {
        return { structuredContent: current().status(runId, agentId) };
      },
    }),
    defineRenTool({
      name: "swarm_summary",
      title: "Swarm summary",
      input: SwarmRunInputSchema,
      description:
        "Read elapsed time, peer summaries, commit counts and highlights for this thread's swarm.",
      async execute({ runId }, { agentId }) {
        return { structuredContent: current().summary(runId, agentId) };
      },
    }),
    defineRenTool({
      name: "stop_swarm",
      title: "Stop swarm",
      input: SwarmRunInputSchema,
      description: "Stop this thread's swarm and cancel its working peers.",
      async execute({ runId }, { agentId }) {
        return { structuredContent: await current().stop(runId, agentId) };
      },
    }),
  ];
  const peerTools = [
    defineRenTool({
      name: "swarm_post",
      title: "Post to board",
      input: SwarmPostSchema,
      description:
        "Share a message or up to four local file paths (16 MiB each) on the shared board.",
      async execute(input, { agentId }) {
        return { structuredContent: await current().board.post(...current().peer(agentId), input) };
      },
    }),
    defineRenTool({
      name: "swarm_read",
      title: "Read board",
      input: z.strictObject({}),
      description:
        "Read and acknowledge up to 50 unread board messages. Repeat while unread remains.",
      async execute(_input, { agentId }) {
        return { structuredContent: current().board.read(...current().peer(agentId)) };
      },
    }),
    defineRenTool({
      name: "swarm_wait",
      title: "Wait for board",
      input: SwarmWaitInputSchema,
      description:
        "Wait up to timeoutSec (1-150, default 90) for substantive board messages (chat, user, done) and read all unread messages, or return when stopped.",
      async execute({ timeoutSec }, { agentId, signal }) {
        return {
          structuredContent: await current().board.wait(
            ...current().peer(agentId),
            signal,
            timeoutSec,
          ),
        };
      },
    }),
    defineRenTool({
      name: "swarm_claim",
      title: "Claim paths",
      input: SwarmClaimSchema,
      description:
        "Claim Git worktree files or subtrees (never $REN_SWARM_SCRATCH) for 600 seconds by default. Optional note up to 512 chars. Coordinate overlapping claims with peers.",
      async execute(input, { agentId }) {
        return { structuredContent: current().board.claim(...current().peer(agentId), input) };
      },
    }),
    defineRenTool({
      name: "swarm_release",
      title: "Release paths",
      input: SwarmReleaseSchema,
      description: "Release your exact claims. Omit paths to release all your claims.",
      async execute({ paths }, { agentId }) {
        return { structuredContent: current().board.relinquish(...current().peer(agentId), paths) };
      },
    }),
    defineRenTool({
      name: "swarm_commit",
      title: "Commit files",
      input: SwarmCommitInputSchema,
      description:
        "Commit explicit files on the shared branch. Read the board and retry if blocked by unread user notes, path mentions or stale messages. Set allowUnread only for a deliberate override.",
      async execute(input, { agentId }) {
        return { structuredContent: await current().commit(agentId, input) };
      },
    }),
    defineRenTool({
      name: "swarm_done",
      title: "Sign off",
      input: SwarmDoneInputSchema,
      description:
        "Sign off permanently (optional summary up to 4096 chars) and release all claims. Read the board and retry if blocked by unread user notes. The swarm finishes after every peer signs off.",
      async execute({ summary }, { agentId }) {
        return { structuredContent: await current().done(agentId, summary) };
      },
    }),
  ];
  return {
    activeCount: () => current().activeCount(),
    contribute,
    tools,
    peerTools,
    isPeer: (id: string) => service?.isPeer(id),
    pruneArtifacts: (
      canPruneRun: (run: SwarmPruneCandidate) => boolean,
      options?: { limit?: number; scanLimit?: number; afterRowId?: number },
    ) => service?.pruneArtifacts(canPruneRun, options) ?? null,
  };
}
