import { lazy } from "solid-js";
import { isPrWakeMessage } from "../../lib/prWatch/prWatchCore";
import { swarmWakeId } from "../../lib/swarm/swarm";
import { swarmLaunch, workflowLaunch } from "../../lib/timeline/daemonTools";
import type { TimelineItem } from "../../lib/timeline/timeline";
import type { RemoteVisualReadFile } from "../../lib/visuals/visualDocs";
import { preloadVisuals } from "../../lib/visuals/visualPreload";
import { workflowWakeId } from "../../lib/workflows/workflow";

export const SwarmRow = lazy(() => import("./SwarmRow"));
export const WorkflowRow = lazy(() => import("./WorkflowRow"));
export const PrTimelineRow = lazy(() => import("./PrWatchRows"));
export const VisualFrame = lazy(() =>
  import("./VisualFrame").then(({ VisualFrame }) => ({ default: VisualFrame })),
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
