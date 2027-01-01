import { join } from "node:path";
import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  SWARM_PLUGIN_ID,
  SwarmStartSchema,
  SwarmRunInputSchema,
  SwarmFilterSchema,
  SwarmSnapshotSchema,
  SwarmClaimSchema,
  SwarmReleaseSchema,
  SwarmPostSchema,
  SwarmCommitInputSchema,
} from "@ren/protocol/ren/swarm";
import { z } from "zod";
import type { RenHost } from "../features.js";
import { handleRenRpcs } from "../rpc.js";
import { renStateDir } from "../state-dir.js";
import { defineRenTool } from "../tools.js";
import { createSwarmService } from "./service.js";

const state = defineSubscription({
  name: "state",
  input: SwarmFilterSchema,
  event: SwarmSnapshotSchema,
});

export function createSwarm(host: RenHost, admit: () => void) {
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
          .catch((error) => console.error("[ren-swarm] Could not delete runs", error)),
    );
    handleRenRpcs(server, SWARM_PLUGIN_ID, {
      stop: ({ runId }) => runs.stop(runId),
      "post-note": ({ runId, body }) => runs.note(runId, body),
      "get-messages": (input) => runs.messages(input),
    });
    server.handle(state, ({ agentId }, ctx) => {
      const emit = () => void ctx.push({ runs: runs.list(agentId) }).catch(() => undefined);
      emit();
      return runs.subscribe(emit);
    });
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
      input: z.strictObject({ timeoutSec: z.number().int().min(1).max(600).optional() }),
      description:
        "Wait up to timeoutSec (default 180) for board messages and read them, or return when stopped.",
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
        "Claim files or subtrees for 600 seconds by default. Coordinate overlapping claims with peers.",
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
      input: z.strictObject({ summary: z.string().trim().min(1).max(2048).optional() }),
      description:
        "Sign off permanently and release all claims. The swarm finishes after every peer signs off.",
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
  };
}
