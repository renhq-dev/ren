import { join } from "node:path";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  WORKFLOWS_PLUGIN_ID,
  WorkflowFilterSchema,
  WorkflowHistoryInputSchema,
  WorkflowRunInputSchema,
  WorkflowSnapshotSchema,
} from "@ren/protocol/ren/workflows";
import { z } from "zod";
import type { AgentRunHost } from "../run-host.js";
import { handleRenRpcs, handleStateSubscription } from "../rpc.js";
import { renStateDir } from "../state-dir.js";
import { defineRenTool } from "../tools.js";
import { compact } from "./view.js";
import { LaunchInput } from "./scripts.js";
import { createService } from "./service.js";

export function createWorkflows(host: AgentRunHost, admit: () => void) {
  let service: ReturnType<typeof createService> | undefined;
  function current() {
    if (!service) throw new Error("Workflows are not running");
    return service;
  }
  function contribute(server: PluginServerContext) {
    const runs = createService(host, server.ren, join(renStateDir(), "workflows"), admit);
    service = runs;
    const archive = server.addHook("agent.archive.after", async ({ agent }) =>
      runs.archiveFor(agent.id),
    );
    const deleted = host.onThreadDeleted((id) => runs.delete(id));
    handleRenRpcs(server, WORKFLOWS_PLUGIN_ID, {
      stop: ({ runId }) => runs.stop(runId),
      resume: ({ runId }) => runs.resume(runId),
      "get-history": (input) => runs.history(input),
      "list-templates": ({ agentId }) => runs.templates(agentId),
    });
    handleStateSubscription(
      server,
      WorkflowFilterSchema,
      WorkflowSnapshotSchema,
      ({ agentId }, push) => {
        const emit = () => push({ runs: runs.list(agentId) });
        emit();
        return runs.subscribe(emit);
      },
    );
    return () => {
      archive();
      deleted();
      service = undefined;
      runs.dispose();
    };
  }
  const tools = [
    defineRenTool({
      name: "run_workflow",
      title: "Run workflow",
      input: LaunchInput,
      description:
        "Launch a saved workflow by name or scriptPath, an inline script, or resumeRunId. Set title to distinguish this run. Set workspaceId to target a local workspace for templates and workers. validateOnly checks without launching. Start with export const meta = {name,description,phases:[{title}]}; then use args, phase(title), log(message), await agent(prompt,{profileId or provider and model, schema, tools: 'deny', label, phase, summarize}). Override workspaceId per agent or reuse session: 'builder' for sequential turns on the same worker with matching settings. Use parallel(thunks), parallelSettled(thunks), pipeline(items,...stages). Return JSON with optional display. A terminal message wakes this thread.",
      async execute(input, { agentId }) {
        return { structuredContent: await current().launch(agentId, input) };
      },
    }),
    defineRenTool({
      name: "workflow_status",
      title: "Workflow status",
      input: WorkflowRunInputSchema.extend({ agentId: WorkflowFilterSchema.shape.agentId }),
      description:
        "Read compact progress, workers and result for a run (pass agentId to inspect another local thread's run). Use workflow_history for omitted data.",
      async execute({ runId, agentId: targetAgentId }, { agentId }) {
        return { structuredContent: current().status(runId, targetAgentId ?? agentId) };
      },
    }),
    defineRenTool({
      name: "workflow_history",
      title: "Workflow history",
      input: WorkflowHistoryInputSchema.extend({ agentId: WorkflowFilterSchema.shape.agentId }),
      description:
        "Page through workflow call results and logs using nextCursor (pass agentId to inspect another local thread's run). Pass includePrompts: true to include worker prompts and options.",
      async execute({ agentId: targetAgentId, ...input }, { agentId }) {
        return { structuredContent: current().history(input, targetAgentId ?? agentId) };
      },
    }),
    defineRenTool({
      name: "stop_workflow",
      title: "Stop workflow",
      input: WorkflowRunInputSchema,
      description: "Cancel this thread's run and its active workers.",
      async execute({ runId }, { agentId }) {
        return { structuredContent: compact(current().stop(runId, agentId)) };
      },
    }),
    defineRenTool({
      name: "list_workflows",
      title: "List workflows",
      input: WorkflowFilterSchema.extend({ includeTemplates: z.boolean().optional() }),
      description: "List runs for a thread and optionally discover repository and user workflows.",
      async execute(input, { agentId }) {
        const id = input.agentId ?? agentId;
        const runs = current()
          .list(id)
          .map(({ id, name, title, status, startedAt, finishedAt, phase }) => ({
            id,
            name,
            title,
            status,
            startedAt,
            finishedAt,
            phase,
          }));
        return {
          structuredContent: {
            runs,
            ...(input.includeTemplates ? { templates: await current().templates(id) } : {}),
          },
        };
      },
    }),
  ];
  return {
    activeCount: () => current().activeCount(),
    tools,
    contribute,
    workerTools: (id: string) => service?.workerTools(id),
    pruneHistory: (
      isOriginArchivedBefore: (originAgentId: string) => boolean,
      options?: { limit?: number; scanLimit?: number; afterRowId?: number },
    ) => service?.pruneHistory(isOriginArchivedBefore, options) ?? null,
  };
}
