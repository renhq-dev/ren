import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { waitUntilSettled } from "../../lib/interaction/reactive";
import { isPrWakeMessage } from "../../lib/prWatch/prWatchCore";
import { swarmWakeId } from "../../lib/swarm/swarm";
import { swarmLaunch, workflowLaunch } from "../../lib/timeline/daemonTools";
import type { TimelineItem } from "../../lib/timeline/timeline";
import type { RemoteVisualReadFile } from "../../lib/visuals/visualDocs";
import { areVisualsCached, preloadVisuals } from "../../lib/visuals/visualPreload";
import { workflowWakeId } from "../../lib/workflows/workflow";

export const PLUGIN_PRELOAD_TIMEOUT_MS = 1500;

export interface TimelinePluginGate {
  swarmPending?: ((hostId: string | null) => boolean) | undefined;
  workflowPending?: ((hostId: string | null) => boolean) | undefined;
  prWatchPending?: ((hostId: string | null) => boolean) | undefined;
}

export function swarmReference(item: TimelineItem) {
  const launch = swarmLaunch(item);
  const id = item.type === "user_message" ? swarmWakeId(item.messageId) : launch?.runId;
  return id ? { id, launch } : null;
}

export function workflowReference(item: TimelineItem) {
  const launch = workflowLaunch(item);
  const id = item.type === "user_message" ? workflowWakeId(item.messageId) : launch?.runId;
  return id ? { id, launch } : null;
}

export function areTimelineRowsWarm(
  items: readonly TimelineItem[],
  threadKey: string | null,
  plugins?: TimelinePluginGate,
): boolean {
  const hostId = hostIdFromKey(threadKey);
  if (plugins?.swarmPending?.(hostId) && items.some(swarmReference)) return false;
  if (plugins?.workflowPending?.(hostId) && items.some(workflowReference)) return false;
  if (plugins?.prWatchPending?.(hostId) && items.some(isPrWakeMessage)) return false;
  return areVisualsCached(items, threadKey);
}

export async function preloadTimelineRows(
  items: readonly TimelineItem[],
  threadKey: string | null,
  readFile: RemoteVisualReadFile | null,
  plugins?: TimelinePluginGate,
) {
  const hostId = hostIdFromKey(threadKey);
  const hasSwarm = items.some(swarmReference);
  const hasWorkflow = items.some(workflowReference);
  const hasPrWatch = items.some(isPrWakeMessage);
  const swarmPending = plugins?.swarmPending;
  const workflowPending = plugins?.workflowPending;
  const prWatchPending = plugins?.prWatchPending;
  await Promise.allSettled([
    preloadVisuals(items, threadKey, { readFile }),
    hasSwarm &&
      swarmPending &&
      waitUntilSettled(() => swarmPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
    hasWorkflow &&
      workflowPending &&
      waitUntilSettled(() => workflowPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
    hasPrWatch &&
      prWatchPending &&
      waitUntilSettled(() => prWatchPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
  ]);
}
