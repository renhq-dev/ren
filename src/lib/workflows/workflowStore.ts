import type { WorkflowHistory, WORKFLOWS_PLUGIN_ID } from "@ren/protocol/ren/workflows";
import type { Accessor } from "solid-js";
import { invokeRenRpc } from "../daemon/daemonRpc";
import { parseHostKey } from "../daemon/hostRef";
import { createPluginSnapshots, type PluginHosts } from "../daemon/pluginHosts";
import { t } from "../i18n/runtime";

const plugin: typeof WORKFLOWS_PLUGIN_ID = "ren-workflows";

export function createWorkflowStore(
  options: PluginHosts & {
    registeredPeers?: Accessor<readonly string[]>;
    connected?: Accessor<boolean>;
  },
) {
  const { hostState, clientFor } = createPluginSnapshots(options, plugin, () => [
    options.primaryHostId(),
    ...(options.registeredPeers?.() ?? []),
  ]);
  const available = (host: string | null) =>
    Boolean(hostState(host)?.available && (options.connected?.() ?? true));
  const runsFor = (threadKey: string | null) => {
    if (!threadKey) return [];
    const { hostId, rawId } = parseHostKey(threadKey);
    return hostState(hostId)?.snapshot?.runs.filter((run) => run.originAgentId === rawId) ?? [];
  };
  const onlineClient = (host: string | null) => {
    const match = clientFor(host);
    if (!match || !available(host)) throw new Error(t("timeline.workflow.unavailable"));
    return match;
  };
  const result = async (host: string | null, runId: string) => {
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
  const stop = async (host: string | null, runId: string) =>
    invokeRenRpc(onlineClient(host), plugin, "stop", { runId });
  const resume = async (host: string | null, runId: string) =>
    invokeRenRpc(onlineClient(host), plugin, "resume", { runId });
  return { runsFor, available, result, stop, resume };
}

export type WorkflowStore = ReturnType<typeof createWorkflowStore>;
