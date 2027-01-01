import { lazy } from "solid-js";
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
): boolean {
  if (!swarmLoaded && items.some(swarmReference)) return false;
  if (!workflowLoaded && items.some(workflowReference)) return false;
  if (!prLoaded && items.some(isPrWakeMessage)) return false;
  return visualFrameLoaded ? areVisualsCached(items, threadKey) : visualPaths(items).length === 0;
}

export async function preloadTimelineRows(
  items: readonly TimelineItem[],
  threadKey: string | null,
  readFile: RemoteVisualReadFile | null,
) {
  await Promise.allSettled([
    preloadVisuals(items, threadKey, { readFile, preloadFrame: () => VisualFrame.preload() }),
    items.some(swarmReference) && SwarmRow.preload(),
    items.some(workflowReference) && WorkflowRow.preload(),
    items.some(isPrWakeMessage) && PrTimelineRow.preload(),
  ]);
}
