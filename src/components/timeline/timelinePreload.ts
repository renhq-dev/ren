import { lazy } from "solid-js";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { waitUntilSettled } from "../../lib/interaction/reactive";
import { isPrWakeMessage } from "../../lib/prWatch/prWatchCore";
import { swarmWakeId } from "../../lib/swarm/swarm";
import { swarmLaunch, workflowLaunch } from "../../lib/timeline/daemonTools";
import type { TimelineItem } from "../../lib/timeline/timeline";
import type { RemoteVisualReadFile } from "../../lib/visuals/visualDocs";
import { areVisualsCached, preloadVisuals, visualPaths } from "../../lib/visuals/visualPreload";
import { workflowWakeId } from "../../lib/workflows/workflow";

let swarmLoaded = false;
let workflowLoaded = false;
let prLoaded = false;
let visualFrameLoaded = false;

export const SwarmRow = lazy(() =>
  import("./SwarmRow").then((mod) => {
    swarmLoaded = true;
    return mod;
  }),
);
export const WorkflowRow = lazy(() =>
  import("./WorkflowRow").then((mod) => {
    workflowLoaded = true;
    return mod;
  }),
);
export const PrTimelineRow = lazy(() =>
  import("./PrWatchRows").then((mod) => {
    prLoaded = true;
    return mod;
  }),
);
export const VisualFrame = lazy(() =>
  import("./VisualFrame").then(({ VisualFrame }) => {
    visualFrameLoaded = true;
    return { default: VisualFrame };
  }),
);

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
  if ((!swarmLoaded || plugins?.swarmPending?.(hostId)) && items.some(swarmReference)) return false;
  if ((!workflowLoaded || plugins?.workflowPending?.(hostId)) && items.some(workflowReference))
    return false;
  if ((!prLoaded || plugins?.prWatchPending?.(hostId)) && items.some(isPrWakeMessage)) return false;
  return visualFrameLoaded ? areVisualsCached(items, threadKey) : visualPaths(items).length === 0;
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
    preloadVisuals(items, threadKey, { readFile, preloadFrame: () => VisualFrame.preload() }),
    hasSwarm && SwarmRow.preload(),
    hasSwarm &&
      swarmPending &&
      waitUntilSettled(() => swarmPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
    hasWorkflow && WorkflowRow.preload(),
    hasWorkflow &&
      workflowPending &&
      waitUntilSettled(() => workflowPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
    hasPrWatch && PrTimelineRow.preload(),
    hasPrWatch &&
      prWatchPending &&
      waitUntilSettled(() => prWatchPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
  ]);
}
