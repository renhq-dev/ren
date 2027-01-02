import { join } from "node:path";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  WORKFLOWS_PLUGIN_ID,
  WorkflowFilterSchema,
  WorkflowLaunchInputSchema,
  WorkflowHistoryInputSchema,
  WorkflowRunInputSchema,
  WorkflowSnapshotSchema,
} from "@ren/protocol/ren/workflows";
import { z } from "zod";
import { resolveWorkspace } from "../run-host.js";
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
import { compact } from "./view.js";
import { templates } from "./scripts.js";
import { createService } from "./service.js";
import type { ArchivedOriginLookup, WorkflowPruneOptions } from "./store.js";

export function createWorkflows(host: RoutedHost, admit: () => void) {
  const rpc = REN_PLUGIN_RPC_SCHEMAS[WORKFLOWS_PLUGIN_ID];
  let service:
    | (ReturnType<typeof createService> & { watches: ReturnType<typeof watchRemoteRuns> })
    | undefined;
  function current() {
    if (!service) throw new Error("Workflows are not running");
    return service;
  }
  async function list(
    agentId: string,
    includeTemplates?: boolean,
    workspaceId?: string,
    originServerId?: string,
  ) {
    const runs = current()
      .list(agentId, originServerId)
      .map(({ id, name, title, status, startedAt, finishedAt, phase }) => ({
        id,
        name,
        title,
        status,
        startedAt,
        finishedAt,
        phase,
      }));
    if (!includeTemplates) return { runs };
    if (originServerId && !workspaceId)
      throw new Error("Remote template discovery requires workspaceId");
    return {
      runs,
      templates: workspaceId
        ? await templates((await resolveWorkspace(host, workspaceId)).cwd)
        : await current().templates(agentId),
    };
  }
  function contribute(server: PluginServerContext) {
    const runs = createService(host, server.ren, join(renStateDir(), "workflows"), admit);
    const watches = watchRemoteRuns(host, server, WORKFLOWS_PLUGIN_ID);
    service = { ...runs, watches };
    const archive = server.addHook("agent.archive.after", async ({ agent }) =>
      runs.archiveFor(agent.id),
    );
    const deleted = host.onThreadDeleted((id) => runs.delete(id));
    handleRenRpcs(server, WORKFLOWS_PLUGIN_ID, {
      launch: ({ origin, input, files }) => runs.launch(origin, input, files),
      list: ({ owner, includeTemplates, workspaceId }) =>
        list(owner.originAgentId, includeTemplates, workspaceId, owner.originServerId),
      status: ({ runId, owner }) => runs.status(runId, owner),
      stop: ({ runId, owner }) => runs.stop(runId, owner),
      resume: ({ runId, remote }) => runs.resume(runId, remote),
      "resume-remote": async ({ runId, serverId, agentId }) => {
        const route = remoteRun(host, serverId, agentId);
        if (!route || !(await host.isThreadActive(agentId)))
          throw new Error("Invalid remote coordinator");
        const { config, denyTools } = await host.runOrigin(agentId);
        const launch = rpc.resume.output.parse(
          await route.use((client) =>
            client.invokePluginRpc(WORKFLOWS_PLUGIN_ID, "resume", {
              runId,
              remote: { origin: { ...route.owner, config, denyTools } },
            }),
          ),
        );
        watches.add(agentId, serverId, launch);
        return launch;
      },
      "get-history": ({ owner, ...input }) => runs.history(input, owner),
      "list-templates": ({ agentId }) => runs.templates(agentId),
    });
    handleStateSubscription(
      server,
      WorkflowFilterSchema,
      WorkflowSnapshotSchema,
      ({ agentId, originServerId, runId }, push) => {
        const emit = () =>
          push({
            runs:
              runId && agentId && originServerId
                ? [runs.status(runId, { originServerId, originAgentId: agentId })]
                : runs.list(agentId, originServerId),
          });
        emit();
        return runs.subscribe(emit);
      },
    );
    return () => {
      archive();
      deleted();
      watches.dispose();
      service = undefined;
      runs.dispose();
    };
  }
  const tools = [
    defineRenTool({
      name: "run_workflow",
      title: "Run workflow",
      input: WorkflowLaunchInputSchema.extend(launchDestination),
      description:
        "Launch a saved workflow by name or scriptPath, an inline script, or resumeRunId. Set title to distinguish this run. Remote serverId requires workspaceId. Uploaded files are available as meta.files on the execution host. validateOnly checks without launching. Start with export const meta = {name,description,phases:[{title}]}; then use args, phase(title), log(message), await agent(prompt,{profileId or provider and model, schema, tools: 'deny', label, phase, summarize}). Override workspaceId per agent or reuse session: 'builder' for sequential turns on the same worker with matching settings. Use parallel(thunks), parallelSettled(thunks), pipeline(items,...stages). Return JSON with optional display. A terminal message wakes this thread.",
      async execute(input, { agentId }) {
        const { serverId: _serverId, files, ...launch } = input;
        if (launch.resumeRunId && files?.length) throw new Error("Resume reuses saved files");
        return {
          structuredContent: await launchRun(
            host,
            current().watches,
            agentId,
            input,
            (uploads) => current().launch(agentId, launch, uploads),
            async (client, origin, workspaceId, uploads) =>
              rpc.launch.output.parse(
                await client.invokePluginRpc(WORKFLOWS_PLUGIN_ID, "launch", {
                  input: { ...launch, workspaceId },
                  origin,
                  files: uploads,
                }),
              ),
          ),
        };
      },
    }),
    defineRenTool({
      name: "workflow_status",
      title: "Workflow status",
      input: WorkflowRunInputSchema.extend({
        ...destination,
        agentId: WorkflowFilterSchema.shape.agentId,
      }),
      description:
        "Read compact progress, workers and result for a run (pass agentId to inspect another local thread's run). Use workflow_history for omitted data.",
      async execute({ runId, serverId, agentId: targetAgentId }, { agentId }) {
        const route = remoteRun(host, serverId, agentId, targetAgentId);
        return {
          structuredContent: route
            ? rpc.status.output.parse(await route.invoke(WORKFLOWS_PLUGIN_ID, "status", { runId }))
            : current().status(runId, targetAgentId ?? agentId),
        };
      },
    }),
    defineRenTool({
      name: "workflow_history",
      title: "Workflow history",
      input: WorkflowHistoryInputSchema.extend({
        ...destination,
        agentId: WorkflowFilterSchema.shape.agentId,
      }),
      description:
        "Page through workflow call results and logs using nextCursor (pass agentId to inspect another local thread's run). Pass includePrompts: true to include worker prompts and options.",
      async execute({ serverId, agentId: targetAgentId, ...input }, { agentId }) {
        const route = remoteRun(host, serverId, agentId, targetAgentId);
        return {
          structuredContent: route
            ? rpc["get-history"].output.parse(
                await route.invoke(WORKFLOWS_PLUGIN_ID, "get-history", input),
              )
            : current().history(input, targetAgentId ?? agentId),
        };
      },
    }),
    defineRenTool({
      name: "stop_workflow",
      title: "Stop workflow",
      input: WorkflowRunInputSchema.extend(destination),
      description: "Cancel this thread's run and its active workers.",
      async execute({ runId, serverId }, { agentId }) {
        const route = remoteRun(host, serverId, agentId);
        const run = route
          ? rpc.stop.output.parse(await route.invoke(WORKFLOWS_PLUGIN_ID, "stop", { runId }))
          : current().stop(runId, agentId);
        return { structuredContent: compact(run) };
      },
    }),
    defineRenTool({
      name: "list_workflows",
      title: "List workflows",
      input: WorkflowFilterSchema.pick({ agentId: true }).extend({
        ...destination,
        workspaceId: WorkflowLaunchInputSchema.shape.workspaceId,
        includeTemplates: z.boolean().optional(),
      }),
      description:
        "List runs for a thread and optionally discover repository and user workflows. Remote templates require workspaceId.",
      async execute(
        { serverId, agentId: targetAgentId, workspaceId, includeTemplates },
        { agentId },
      ) {
        const route = remoteRun(host, serverId, agentId, targetAgentId);
        return {
          structuredContent: route
            ? rpc.list.output.parse(
                await route.invoke(WORKFLOWS_PLUGIN_ID, "list", { workspaceId, includeTemplates }),
              )
            : await list(targetAgentId ?? agentId, includeTemplates, workspaceId),
        };
      },
    }),
  ];
  return {
    activeCount: () => current().activeCount(),
    tools,
    contribute,
    workerTools: (id: string) => service?.workerTools(id),
    fileReferences: (afterRowId: number, limit: number) =>
      current().fileReferences(afterRowId, limit),
    pruneHistory: (findArchivedOrigins: ArchivedOriginLookup, options?: WorkflowPruneOptions) =>
      service?.pruneHistory(findArchivedOrigins, options) ?? null,
  };
}
