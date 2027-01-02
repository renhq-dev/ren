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
import { REN_PLUGIN_RPC_SCHEMAS } from "@ren/protocol/ren/plugin-rpc-schemas";
import {
  destination,
  launchDestination,
  launchRun,
  remoteRun,
  watchRemoteRuns,
  type RoutedHost,
} from "../remote-runs.js";
import { handleRenRpcs, handleStateSubscription } from "../rpc.js";
import { renStateDir } from "../state-dir.js";
import { defineRenTool } from "../tools.js";
import { createSwarmService, type SwarmHost } from "./service.js";
import type { SwarmPruneCandidate, SwarmPruneOptions } from "./store.js";

function matchesAgent(run: SwarmRun, agentId?: string, originServerId?: string) {
  if (!agentId) return true;
  return (
    (run.originAgentId === agentId && run.originServerId === originServerId) ||
    (!originServerId && run.peers.some((peer) => peer.agentId === agentId))
  );
}

export function createSwarm(host: SwarmHost & RoutedHost, admit: () => void) {
  const rpc = REN_PLUGIN_RPC_SCHEMAS[SWARM_PLUGIN_ID];
  let service:
    | (ReturnType<typeof createSwarmService> & { watches: ReturnType<typeof watchRemoteRuns> })
    | undefined;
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
    const watches = watchRemoteRuns(host, server, SWARM_PLUGIN_ID);
    service = { ...runs, watches };
    const archive = server.addHook("agent.archive.after", ({ agent }) => runs.stopFor(agent.id));
    const deleted = host.onThreadDeleted(
      (id) =>
        void runs
          .delete(id)
          .catch((error: unknown) => console.error("[ren-swarm] Could not delete runs", error)),
    );
    handleRenRpcs(server, SWARM_PLUGIN_ID, {
      start: ({ origin, input, files }) => runs.start(origin, input, files),
      status: ({ runId, owner }) => runs.status(runId, owner),
      summary: ({ runId, owner }) => runs.summary(runId, owner),
      stop: ({ runId, owner }) => runs.stop(runId, owner),
      "post-note": ({ runId, body, owner }) => runs.note(runId, body, owner),
      "get-messages": (input) => runs.messages(input),
      "get-goal": ({ runId, owner }) => runs.goal(runId, owner),
    });
    handleStateSubscription(
      server,
      SwarmFilterSchema,
      SwarmStateEventSchema,
      ({ agentId, originServerId, runId }, push) => {
        const initial =
          runId && agentId && originServerId
            ? [runs.status(runId, { originAgentId: agentId, originServerId })]
            : runs.list(agentId, originServerId);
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
            if (
              (runId && event.run.id !== runId) ||
              !matchesAgent(event.run, agentId, originServerId)
            )
              return;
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
      watches.dispose();
      service = undefined;
      return runs.dispose();
    };
  }
  const tools = [
    defineRenTool({
      name: "start_swarm",
      title: "Start swarm",
      input: SwarmStartSchema.extend(launchDestination),
      description:
        "Start 2 to 8 equal peers on one Git workspace branch. Remote serverId requires workspaceId. Peers receive paths to uploaded files. Give the same verbatim goal to all peers. Choose distinct names and optional profileId per peer from list_profiles, defaulting to your configuration. A terminal message wakes this thread.",
      async execute(input, { agentId }) {
        const { serverId: _serverId, files: _files, ...start } = input;
        return {
          structuredContent: await launchRun(
            host,
            current().watches,
            agentId,
            input,
            (uploads) => current().start(agentId, start, uploads),
            async (client, origin, workspaceId, uploads) =>
              rpc.start.output.parse(
                await client.invokePluginRpc(SWARM_PLUGIN_ID, "start", {
                  input: { ...start, workspaceId },
                  origin,
                  files: uploads,
                }),
              ),
          ),
        };
      },
    }),
    defineRenTool({
      name: "swarm_status",
      title: "Swarm status",
      input: SwarmRunInputSchema.extend(destination),
      description: "Check this thread's swarm, peers, unread counts, claims and sign-offs.",
      async execute({ runId, serverId }, { agentId }) {
        const route = remoteRun(host, serverId, agentId);
        return {
          structuredContent: route
            ? rpc.status.output.parse(await route.invoke(SWARM_PLUGIN_ID, "status", { runId }))
            : current().status(runId, agentId),
        };
      },
    }),
    defineRenTool({
      name: "swarm_summary",
      title: "Swarm summary",
      input: SwarmRunInputSchema.extend(destination),
      description:
        "Read elapsed time, peer summaries, commit counts and highlights for this thread's swarm.",
      async execute({ runId, serverId }, { agentId }) {
        const route = remoteRun(host, serverId, agentId);
        return {
          structuredContent: route
            ? rpc.summary.output.parse(await route.invoke(SWARM_PLUGIN_ID, "summary", { runId }))
            : current().summary(runId, agentId),
        };
      },
    }),
    defineRenTool({
      name: "stop_swarm",
      title: "Stop swarm",
      input: SwarmRunInputSchema.extend(destination),
      description: "Stop this thread's swarm and cancel its working peers.",
      async execute({ runId, serverId }, { agentId }) {
        const route = remoteRun(host, serverId, agentId);
        return {
          structuredContent: route
            ? rpc.stop.output.parse(await route.invoke(SWARM_PLUGIN_ID, "stop", { runId }))
            : await current().stop(runId, agentId),
        };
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
      options?: SwarmPruneOptions,
    ) => service?.pruneArtifacts(canPruneRun, options) ?? null,
  };
}
