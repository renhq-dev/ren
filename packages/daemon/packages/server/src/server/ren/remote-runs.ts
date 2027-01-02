import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type { PluginServerContext } from "@ren/plugin/server";
import type { RenPluginRpcInput, RenPluginRpcMethod } from "@ren/protocol/ren/plugin-rpc";
import {
  RunFilesSchema,
  type RemoteOwner,
  type RemoteOrigin,
  type RunFiles,
} from "@ren/protocol/ren/run-origin";
import {
  type SWARM_PLUGIN_ID,
  SwarmStateEventSchema,
  wakeMessageId as swarmWake,
} from "@ren/protocol/ren/swarm";
import {
  WORKFLOWS_PLUGIN_ID,
  WorkflowSnapshotSchema,
  wakeMessageId as workflowWake,
} from "@ren/protocol/ren/workflows";
import { z } from "zod";
import { HostOperationRejectedError, type ToolHosts } from "../agent/host-operations/index.js";
import { HostError } from "../connected-hosts/index.js";
import {
  messageFilesSchema,
  readMessageFiles,
  storeMessageFiles,
  withLocalMessageFiles,
} from "./message-files.js";
import type { AgentRunHost } from "./run-host.js";
import { openRunDb } from "./sqlite-store.js";
import { renStateDir } from "./state-dir.js";
import { raceAbort } from "./utils.js";

interface RunRouting {
  serverId: string;
  renHome: string;
  hosts(): ToolHosts;
}

export type RoutedHost = AgentRunHost & { routing: RunRouting };

export const destination = {
  serverId: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .optional()
    .describe("Execution host from list_hosts. Defaults to this host."),
};
export const launchDestination = {
  ...destination,
  files: messageFilesSchema.describe(
    "Up to 16 absolute paths on the calling host, 50 MiB each and 100 MiB total. Returns uploaded file descriptors on the execution host.",
  ),
};

type Plugin = typeof WORKFLOWS_PLUGIN_ID | typeof SWARM_PLUGIN_ID;
const WatchSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  serverId: z.string(),
  description: z.string(),
  startedAt: z.string(),
  attentionReason: z.enum(["permission", "error"]).optional(),
  stopping: z.boolean(),
});
type Watch = z.output<typeof WatchSchema>;
type Update =
  | { kind: "active"; attentionReason?: Watch["attentionReason"] }
  | { kind: "terminal"; text: string };

function observation(
  plugin: Plugin,
  watch: Watch,
  owner: RemoteOwner,
  event: unknown,
): Update | undefined {
  const matches = (run: {
    id: string;
    originAgentId: string;
    originServerId?: string | undefined;
  }) =>
    run.id === watch.id &&
    run.originAgentId === owner.originAgentId &&
    run.originServerId === owner.originServerId;
  const target = `runId ${watch.id} and serverId ${watch.serverId}`;
  if (plugin === WORKFLOWS_PLUGIN_ID) {
    const run = WorkflowSnapshotSchema.parse(event).runs.find(matches);
    if (!run) return;
    if (run.status === "running") return { kind: "active" };
    const summary =
      run.display?.summary ??
      run.errorSummary ??
      `${run.completedCalls}/${run.totalCalls} calls completed`;
    return {
      kind: "terminal",
      text: `Workflow ${run.title ?? run.name} ${run.status}. ${summary}\nUse workflow_status with ${target} for the result.`,
    };
  }
  const state = SwarmStateEventSchema.parse(event);
  const run =
    "runs" in state
      ? state.runs.find(matches)
      : state.type === "upsert" && matches(state.run)
        ? state.run
        : undefined;
  if (!run) return;
  if (run.status === "active") return { kind: "active", attentionReason: run.attentionReason };
  return {
    kind: "terminal",
    text: `Swarm ${run.name} ${run.status}. ${run.signedOffCount}/${run.peers.length} signed off, ${run.commitCount} commits on ${run.branch}. Use swarm_summary with ${target}.`,
  };
}

export function watchRemoteRuns(host: RoutedHost, server: PluginServerContext, plugin: Plugin) {
  const db = openRunDb(
    join(renStateDir(), "remote", plugin),
    `
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, origin TEXT NOT NULL, watch TEXT NOT NULL);
  `,
  );
  const namespace = plugin === WORKFLOWS_PLUGIN_ID ? "workflow" : "swarm";
  const wakeMessageId = plugin === WORKFLOWS_PLUGIN_ID ? workflowWake : swarmWake;
  const active = new Map<string, { watch: Watch; controller: AbortController }>();
  const key = ({ agentId, id }: Watch) => ({ agentId, id, namespace }) as const;
  const save = (watch: Watch) =>
    db
      .prepare("INSERT OR REPLACE INTO runs VALUES (?,?,?)")
      .run(watch.id, watch.agentId, JSON.stringify(watch));
  const stop = (watch: Watch, signal: AbortSignal) =>
    host.routing.hosts().use(
      watch.serverId,
      async (client) => {
        await client.invokePluginRpc(plugin, "stop", {
          runId: watch.id,
          owner: remoteOwner(host, watch.agentId),
        });
      },
      signal,
    );

  function publish(watch: Watch, signal: AbortSignal) {
    host.setBackgroundWork({
      ...key(watch),
      kind: "monitor",
      countsAsRunning: true,
      description: watch.description,
      startedAt: watch.startedAt,
      attentionReason: watch.attentionReason,
      stop: () => stop(watch, signal),
    });
  }

  async function observe(client: DaemonClient, watch: Watch, signal: AbortSignal) {
    const owner = remoteOwner(host, watch.agentId);
    const subscription = client.observePluginRpc(
      plugin,
      "state",
      { agentId: watch.agentId, originServerId: owner.originServerId, runId: watch.id },
      { signal },
    );
    let off: () => void = () => undefined;
    const pending = new Promise<Extract<Update, { kind: "terminal" }>>((resolve, reject) => {
      off = client.subscribeConnectionStatus((state) => {
        if (state.status === "disconnected" || state.status === "disposed")
          reject(new Error("Host disconnected"));
      });
      subscription.subscribe({
        snapshot: () => undefined,
        error: reject,
        update(message) {
          if (signal.aborted || message.type !== "plugin.rpc.event") return;
          try {
            const update = observation(plugin, watch, owner, message.payload.event);
            if (update?.kind === "terminal") resolve(update);
            else if (update && update.attentionReason !== watch.attentionReason) {
              watch.attentionReason = update.attentionReason;
              save(watch);
              publish(watch, signal);
            }
          } catch (error) {
            reject(error instanceof Error ? error : new Error("Invalid run event"));
          }
        },
      });
      void subscription.ready.catch(reject);
      void subscription.closed.then(() => reject(new Error("Run subscription closed")));
    });
    try {
      return await raceAbort(pending, signal);
    } finally {
      off();
      await subscription.release();
    }
  }

  async function waitForOutcome(watch: Watch, signal: AbortSignal) {
    try {
      if (watch.stopping) {
        await stop(watch, signal);
        return;
      }
      const terminal = await host.routing
        .hosts()
        .use(watch.serverId, (client) => observe(client, watch, signal), signal);
      return terminal?.text;
    } catch (error) {
      const target = `${namespace} runId ${watch.id} on serverId ${watch.serverId}`;
      if (
        (error instanceof HostOperationRejectedError || error instanceof HostError) &&
        error.code === "host_unknown"
      )
        return `Stopped tracking ${target} because the host was removed. The run may still be active there.`;
      if (
        error instanceof Error &&
        /^(?:Request failed: )?(?:UNKNOWN_RUN\b|Unknown swarm$)/.test(error.message)
      )
        return `Stopped tracking ${target} because the run is gone.`;
      throw error;
    }
  }

  async function follow(watch: Watch, signal: AbortSignal) {
    let backoff = 250;
    for (;;) {
      try {
        signal.throwIfAborted();
        if (!watch.stopping && !(await host.isThreadActive(watch.agentId))) {
          if (!signal.aborted) archive(watch.agentId);
          return;
        }
        signal.throwIfAborted();
        const text = await waitForOutcome(watch, signal);
        signal.throwIfAborted();
        if (text && !watch.stopping && (await host.isThreadActive(watch.agentId))) {
          signal.throwIfAborted();
          await server.ren.agents
            .ref(watch.agentId)
            .send(text, { messageId: wakeMessageId(watch.id), activeTurnBehavior: "steer" });
        }
        signal.throwIfAborted();
        db.prepare("DELETE FROM runs WHERE id=?").run(watch.id);
        active.delete(watch.id);
        host.removeBackgroundWork(key(watch));
        return;
      } catch (error) {
        if (signal.aborted) return;
        if (backoff === 250)
          console.warn(
            "[remote-runs] Retrying",
            watch.id,
            error instanceof Error ? error.message : error,
          );
        await delay(backoff, undefined, { signal }).catch(() => undefined);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  }

  function track(watch: Watch) {
    const controller = new AbortController();
    active.get(watch.id)?.controller.abort();
    active.set(watch.id, { watch, controller });
    if (watch.stopping) host.removeBackgroundWork(key(watch));
    else publish(watch, controller.signal);
    void follow(watch, controller.signal);
  }
  function archive(agentId: string) {
    for (const { watch } of active.values()) {
      if (watch.agentId !== agentId || watch.stopping) continue;
      const stopping = { ...watch, stopping: true };
      save(stopping);
      track(stopping);
    }
  }

  const archived = server.addHook("agent.archive.after", async ({ agent }) => archive(agent.id));
  const deleted = host.onThreadDeleted(archive);
  for (const row of db.prepare("SELECT watch FROM runs").all())
    track(WatchSchema.parse(JSON.parse(String(row.watch))));
  return {
    add(
      agentId: string,
      serverId: string,
      run: { runId: string; name: string; title?: string | undefined; startedAt: string },
    ) {
      const watch = {
        id: run.runId,
        agentId,
        serverId,
        startedAt: run.startedAt,
        description: run.title ?? run.name,
        stopping: false,
      };
      save(watch);
      track(watch);
    },
    dispose() {
      archived();
      deleted();
      for (const { watch, controller } of active.values()) {
        controller.abort();
        host.removeBackgroundWork(key(watch));
      }
      active.clear();
      db.close();
    },
  };
}

function remoteOwner(host: RoutedHost, agentId: string): RemoteOwner {
  return { originAgentId: agentId, originServerId: host.routing.serverId };
}

export function remoteRun(
  host: RoutedHost,
  serverId: string | undefined,
  agentId: string,
  targetAgentId?: string,
) {
  if (!serverId || serverId === host.routing.serverId) return;
  if (targetAgentId && targetAgentId !== agentId)
    throw new Error("Remote runs belong to the calling thread");
  const owner = remoteOwner(host, agentId);
  const use = <T>(action: (client: DaemonClient) => Promise<T>) =>
    host.routing.hosts().use(serverId, action);
  return {
    serverId,
    owner,
    use,
    invoke<P extends Plugin, M extends RenPluginRpcMethod<P>>(
      plugin: P,
      method: M,
      input: Omit<RenPluginRpcInput<P, M>, "owner">,
    ) {
      return use((client) => client.invokePluginRpc(plugin, method, { ...input, owner }));
    },
  };
}

type LaunchResult = { runId: string; name: string; startedAt: string } | { valid: boolean };
export async function launchRun(
  host: RoutedHost,
  watches: ReturnType<typeof watchRemoteRuns>,
  agentId: string,
  options: {
    serverId?: string | undefined;
    workspaceId?: string | undefined;
    files?: string[] | undefined;
    validateOnly?: boolean | undefined;
  },
  local: (files: RunFiles | undefined) => Promise<LaunchResult>,
  remote: (
    client: DaemonClient,
    origin: RemoteOrigin,
    workspaceId: string,
    files: RunFiles | undefined,
  ) => Promise<LaunchResult>,
) {
  const { serverId, workspaceId, files, validateOnly } = options;
  const caller = { callerAgentId: agentId, renHome: host.routing.renHome };
  const route = remoteRun(host, serverId, agentId);
  if (!route) {
    if (validateOnly) {
      await readMessageFiles(files, caller);
      return local(undefined);
    }
    return withLocalMessageFiles(files, caller, async (uploads, commit) => {
      const result = await local(RunFilesSchema.optional().parse(uploads));
      commit();
      return result;
    });
  }
  if (!workspaceId) throw new Error("Remote launch requires workspaceId on the execution host");
  if (!(await host.isThreadActive(agentId))) throw new Error("Inactive coordinator");
  const { config, denyTools } = await host.runOrigin(agentId);
  const bytes = await readMessageFiles(files, caller);
  return route.use(async (client) => {
    const uploads = validateOnly ? undefined : await storeMessageFiles(bytes, { client });
    const result = await remote(
      client,
      { ...route.owner, config, denyTools },
      workspaceId,
      RunFilesSchema.optional().parse(uploads),
    );
    if ("runId" in result) watches.add(agentId, route.serverId, result);
    return { ...result, serverId: route.serverId };
  });
}
