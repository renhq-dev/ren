import type {
  WorkflowHistory,
  WorkflowRun,
  WORKFLOWS_PLUGIN_ID,
} from "@ren/protocol/ren/workflows";
import { invokeRenRpc } from "../daemon/daemonRpc";
import type { HostIdInput } from "../daemon/hostRef";
import {
  createPluginSnapshots,
  createRunsFor,
  type HostedRun,
  type PluginHosts,
} from "../daemon/pluginHosts";
import { t } from "../i18n/runtime";

export type HostedWorkflow = HostedRun<WorkflowRun>;

const plugin: typeof WORKFLOWS_PLUGIN_ID = "ren-workflows";

export function createWorkflowStore(options: PluginHosts) {
  const { states, hostState, clientFor, available, pending } = createPluginSnapshots(
    options,
    plugin,
  );
  const runsFor = createRunsFor<WorkflowRun>(states, options.primaryHostId);
  const onlineClient = (host: HostIdInput | null) => {
    const match = clientFor(host);
    if (!match || !available(host)) throw new Error(t("timeline.workflow.unavailable"));
    return match;
  };
  const result = async (host: HostIdInput | null, runId: string) => {
    const client = onlineClient(host);
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: WorkflowHistory = await invokeRenRpc(client, plugin, "get-history", {
        runId,
        cursor,
        limit: 20,
      });
      const entry = page.entries.find((e) => e.kind === "result");
      if (entry) return entry.result;
      cursor = page.nextCursor;
    }
    throw new Error(t("timeline.workflow.unavailable"));
  };
  const stop = async (host: HostIdInput | null, runId: string) =>
    invokeRenRpc(onlineClient(host), plugin, "stop", { runId });
  const resume = async (host: HostIdInput | null, runId: string) => {
    const execution = onlineClient(host);
    const run = hostState(host)?.snapshot?.runs.find((item) => item.id === runId);
    if (!run?.originServerId) return invokeRenRpc(execution, plugin, "resume", { runId });
    const serverId = host ?? options.primaryHostId();
    if (!serverId) throw new Error(t("timeline.workflow.unavailable"));
    return invokeRenRpc(onlineClient(run.originServerId), plugin, "resume-remote", {
      runId,
      agentId: run.originAgentId,
      serverId,
    });
  };
  return { runsFor, pending, available, result, stop, resume };
}

export type WorkflowStore = ReturnType<typeof createWorkflowStore>;
