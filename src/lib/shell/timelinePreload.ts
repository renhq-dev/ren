import { hostIdFromKey } from "../daemon/hostRef";
import { waitUntilSettled } from "../interaction/reactive";
import { isPrWakeMessage } from "../prWatch/prWatchCore";
import { swarmWakeId } from "../swarm/swarm";
import { swarmLaunch, workflowLaunch } from "../timeline/daemonTools";
import type { TimelineItem } from "../timeline/timeline";
import { summarizeToolFileEdits } from "../timeline/turnDiff";
import { findTrailingTurnFailure } from "../usage/apiKeyFallback";
import type { RemoteVisualReadFile } from "../visuals/visualDocs";
import { areVisualsCached, preloadVisuals } from "../visuals/visualPreload";
import { workflowWakeId } from "../workflows/workflow";

export const PLUGIN_PRELOAD_TIMEOUT_MS = 1500;

export interface TimelinePluginGate {
  swarmPending?: ((hostId: string | null) => boolean) | undefined;
  workflowPending?: ((hostId: string | null) => boolean) | undefined;
  prWatchPending?: ((hostId: string | null) => boolean) | undefined;
}

type TimelineChunkKind = "swarm" | "workflow" | "prWatch" | "turnDiff" | "outOfQuota";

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

export function timelineChunkLoaded(kind: TimelineChunkKind) {
  return <T>(chunk: T) => {
    loadedChunks.add(kind);
    return chunk;
  };
}

function isChunkWarm(kind: TimelineChunkKind): boolean {
  return !chunkPreloaders.has(kind) || loadedChunks.has(kind);
}

function preloadChunk(kind: TimelineChunkKind): Promise<unknown> | false {
  if (loadedChunks.has(kind)) return false;
  const load = chunkPreloaders.get(kind);
  if (!load) return false;
  return load().then(timelineChunkLoaded(kind), () => {});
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

function runHosts(
  items: readonly TimelineItem[],
  threadHost: string | null,
  reference: typeof workflowReference | typeof swarmReference,
) {
  const hosts = new Map<string, string | null>();
  for (const item of items) {
    const ref = reference(item);
    if (ref) hosts.set(ref.id, ref.launch?.serverId ?? hosts.get(ref.id) ?? threadHost);
  }
  return [...new Set(hosts.values())];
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
  const swarms = runHosts(items, hostId, swarmReference);
  if (swarms.length && (!isChunkWarm("swarm") || swarms.some((id) => plugins?.swarmPending?.(id))))
    return false;
  const workflows = runHosts(items, hostId, workflowReference);
  if (
    workflows.length &&
    (!isChunkWarm("workflow") || workflows.some((id) => plugins?.workflowPending?.(id)))
  )
    return false;
  if (
    items.some(isPrWakeMessage) &&
    (plugins?.prWatchPending?.(hostId) || !isChunkWarm("prWatch"))
  ) {
    return false;
  }
  if (items.some(hasTurnDiffItem) && !isChunkWarm("turnDiff")) {
    return false;
  }
  if (findTrailingTurnFailure(items) && !isChunkWarm("outOfQuota")) {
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
  const swarms = runHosts(items, hostId, swarmReference);
  const workflows = runHosts(items, hostId, workflowReference);
  const hasPrWatch = items.some(isPrWakeMessage);
  const hasTurnDiff = items.some(hasTurnDiffItem);
  const hasTrailingFailure = Boolean(findTrailingTurnFailure(items));
  const swarmPending = plugins?.swarmPending;
  const workflowPending = plugins?.workflowPending;
  const prWatchPending = plugins?.prWatchPending;
  await Promise.allSettled([
    preloadVisuals(items, threadKey, { readFile }),
    swarms.length && preloadChunk("swarm"),
    workflows.length && preloadChunk("workflow"),
    hasPrWatch && preloadChunk("prWatch"),
    hasTurnDiff && preloadChunk("turnDiff"),
    hasTrailingFailure && preloadChunk("outOfQuota"),
    swarms.length &&
      swarmPending &&
      waitUntilSettled(() => swarms.some((id) => swarmPending(id)), PLUGIN_PRELOAD_TIMEOUT_MS),
    workflows.length &&
      workflowPending &&
      waitUntilSettled(
        () => workflows.some((id) => workflowPending(id)),
        PLUGIN_PRELOAD_TIMEOUT_MS,
      ),
    hasPrWatch &&
      prWatchPending &&
      waitUntilSettled(() => prWatchPending(hostId), PLUGIN_PRELOAD_TIMEOUT_MS),
  ]);
}
