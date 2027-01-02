import { hostIdFromKey } from "../daemon/hostRef";
import { waitUntilSettled } from "../interaction/reactive";
import { isPrWakeMessage } from "../prWatch/prWatchCore";
import { swarmWakeId } from "../swarm/swarm";
import { swarmLaunch, workflowLaunch } from "../timeline/daemonTools";
import type { TimelineItem } from "../timeline/timeline";
import { summarizeToolFileEdits } from "../timeline/turnDiff";
import type { RemoteVisualReadFile } from "../visuals/visualDocs";
import { areVisualsCached, preloadVisuals } from "../visuals/visualPreload";
import { workflowWakeId } from "../workflows/workflow";

export const PLUGIN_PRELOAD_TIMEOUT_MS = 1500;

export interface TimelinePluginGate {
  swarmPending?: ((hostId: string | null) => boolean) | undefined;
  workflowPending?: ((hostId: string | null) => boolean) | undefined;
  prWatchPending?: ((hostId: string | null) => boolean) | undefined;
}

type TimelineChunkKind = "swarm" | "workflow" | "prWatch" | "turnDiff";

const chunkPreloaders = new Map<TimelineChunkKind, () => Promise<unknown>>();
const loadedChunks = new Set<TimelineChunkKind>();

export function registerTimelineChunkPreloader(
  kind: TimelineChunkKind,
  load: () => Promise<unknown>,
): () => void {
  const prev = chunkPreloaders.get(kind);
  const wasLoaded = loadedChunks.has(kind);
  chunkPreloaders.set(kind, load);
  loadedChunks.delete(kind);
  return () => {
    if (chunkPreloaders.get(kind) !== load) return;
    if (prev) chunkPreloaders.set(kind, prev);
    else chunkPreloaders.delete(kind);
    if (wasLoaded) loadedChunks.add(kind);
    else loadedChunks.delete(kind);
  };
}

function isChunkWarm(kind: TimelineChunkKind): boolean {
  return !chunkPreloaders.has(kind) || loadedChunks.has(kind);
}

function preloadChunk(kind: TimelineChunkKind): Promise<unknown> | false {
  if (loadedChunks.has(kind)) return false;
  const load = chunkPreloaders.get(kind);
  if (!load) return false;
  return load().then(
    () => {
      loadedChunks.add(kind);
    },
    () => {},
  );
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

function hasTurnDiffItem(item: TimelineItem): boolean {
  return item.type === "tool_call" && summarizeToolFileEdits(item).files.length > 0;
}

export function areTimelineRowsWarm(
  items: readonly TimelineItem[],
  threadKey: string | null,
  plugins?: TimelinePluginGate,
): boolean {
  const hostId = hostIdFromKey(threadKey);
  if (items.some(swarmReference) && (plugins?.swarmPending?.(hostId) || !isChunkWarm("swarm"))) {
    return false;
  }
  if (
    items.some(workflowReference) &&
    (plugins?.workflowPending?.(hostId) || !isChunkWarm("workflow"))
  ) {
    return false;
  }
  if (
    items.some(isPrWakeMessage) &&
    (plugins?.prWatchPending?.(hostId) || !isChunkWarm("prWatch"))
  ) {
    return false;
  }
  if (items.some(hasTurnDiffItem) && !isChunkWarm("turnDiff")) {
    return false;
  }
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
  const hasTurnDiff = items.some(hasTurnDiffItem);
  const swarmPending = plugins?.swarmPending;
  const workflowPending = plugins?.workflowPending;
  const prWatchPending = plugins?.prWatchPending;
  await Promise.allSettled([
    preloadVisuals(items, threadKey, { readFile }),
    hasSwarm && preloadChunk("swarm"),
    hasWorkflow && preloadChunk("workflow"),
    hasPrWatch && preloadChunk("prWatch"),
    hasTurnDiff && preloadChunk("turnDiff"),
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
