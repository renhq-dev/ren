import { statSync } from "node:fs";
import { join } from "node:path";
import type { PluginServerContext } from "@ren/plugin/server";
import {
  HOST_UPDATE_PLUGIN_ID,
  HOST_UPDATE_FENCE,
  HOST_UPDATE_FENCE_MS,
  type WorkerTarget,
  type BlockingWork,
} from "@ren/protocol/ren/host-update";
import { classifyTerminalWorkerProtocol } from "../../../terminal/terminal-worker-protocol.js";
import { listTerminalWorkerRecords } from "../../../terminal/terminal-worker-record.js";
import { hostCoordinator } from "./coordinator.js";
import { handleRenRpcs } from "../rpc.js";

export function admissionGuard(home: string) {
  const file = join(home, HOST_UPDATE_FENCE);
  return () => {
    const lease = statSync(file, { throwIfNoEntry: false });
    if (lease && Date.now() - lease.mtimeMs < HOST_UPDATE_FENCE_MS)
      throw new Error("Host update in progress. Try again after reconnecting.");
  };
}

export interface UpdateHost {
  home: string;
  agents(): {
    listAgents(options: { includeInternal: true }): readonly {
      id: string;
      lifecycle: string;
      pendingTurnClaim: string | null;
      pendingPermissions: { size: number };
    }[];
    hasInFlightRun(id: string): boolean;
    runningProviderSubagentCount(id: string): number;
  };
  schedules(): number;
}

export async function snapshot(
  host: UpdateHost,
  workflows: () => number,
  swarms: () => number,
  target?: WorkerTarget,
): Promise<BlockingWork> {
  let incompatibleTerminals = 0;
  for (const file of await listTerminalWorkerRecords(host.home)) {
    if ("error" in file) throw file.error;
    const { record } = file;
    if (record.closing) continue;
    const fit = classifyTerminalWorkerProtocol(record.protocolVersion, target?.protocolVersion, {
      reported: record.renProtocolVersion,
      ...(target && { current: target.renProtocolVersion }),
    });
    if (fit === "obsolete" || fit === "newer") incompatibleTerminals += record.terminals.length;
  }
  const manager = host.agents();
  let activeAgents = 0;
  for (const agent of manager.listAgents({ includeInternal: true })) {
    if (
      agent.lifecycle === "initializing" ||
      manager.hasInFlightRun(agent.id) ||
      agent.pendingTurnClaim ||
      agent.pendingPermissions.size > 0
    )
      activeAgents++;
    activeAgents += manager.runningProviderSubagentCount(agent.id);
  }
  const counts = {
    activeAgents,
    activeWorkflows: workflows(),
    activeSwarms: swarms(),
    activeSchedules: host.schedules(),
    incompatibleTerminals,
  };
  return { ...counts, blocking: Object.values(counts).some((value) => value > 0) };
}

export function contributeHostUpdate(
  host: UpdateHost,
  workflows: () => number,
  swarms: () => number,
) {
  const work = (target?: WorkerTarget) => snapshot(host, workflows, swarms, target);
  const coordinator = hostCoordinator(host.home, work);
  return (server: PluginServerContext) => {
    handleRenRpcs(server, HOST_UPDATE_PLUGIN_ID, {
      work: ({ target }) => work(target),
      status: () => coordinator.status(),
      "apply-now": ({ targetVersion }) => coordinator.act({ action: "apply-now", targetVersion }),
      "when-idle": ({ targetVersion }) => coordinator.act({ action: "when-idle", targetVersion }),
      cancel: () => coordinator.act({ action: "cancel" }),
    });
    return () => undefined;
  };
}
