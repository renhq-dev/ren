import { hostIdFromKey } from "../daemon/hostRef";
import { parseMessageSegments } from "../timeline/segments";
import type { TimelineItem } from "../timeline/timeline";
import type { RemoteVisualReadFile } from "./visualDocs";

const VISUAL_PRELOAD_MS = 500;

export interface VisualPreloadDocs {
  peek(path: string, hostId?: string | null): { kind: "hit" | "failed" | "miss" };
  fetchDoc(
    path: string,
    signal?: AbortSignal,
    remote?: { hostId: string; readFile: RemoteVisualReadFile | null } | null,
  ): Promise<unknown>;
}

let registeredDocs: VisualPreloadDocs | null = null;
let visualFramePreloader: (() => Promise<unknown>) | null = null;
let visualFrameReady = false;

export function registerVisualDocs(docs: VisualPreloadDocs): () => void {
  const prev = registeredDocs;
  registeredDocs = docs;
  return () => {
    if (registeredDocs === docs) registeredDocs = prev;
  };
}

export function registerVisualFramePreloader(load: () => Promise<unknown>): () => void {
  const prevLoad = visualFramePreloader;
  const prevReady = visualFrameReady;
  visualFramePreloader = load;
  visualFrameReady = false;
  return () => {
    if (visualFramePreloader === load) {
      visualFramePreloader = prevLoad;
      visualFrameReady = prevReady;
    }
  };
}

export function visualFrameLoaded<T>(chunk: T): T {
  visualFrameReady = true;
  return chunk;
}

export function visualPaths(items: readonly TimelineItem[]): string[] {
  const paths = new Set<string>();
  for (const item of items) {
    if (item.type !== "assistant_message" || !item.text.includes('"visual")')) continue;
    for (const segment of parseMessageSegments(item.text)) {
      if (segment.kind === "visual") paths.add(segment.path);
    }
  }
  return Array.from(paths);
}

export function areVisualsCached(
  items: readonly TimelineItem[],
  threadKey: string | null,
  docs?: Pick<VisualPreloadDocs, "peek">,
): boolean {
  const paths = visualPaths(items);
  if (!paths.length) return true;
  if (!docs && visualFramePreloader !== null && !visualFrameReady) return false;
  const store = docs ?? registeredDocs;
  if (!store) return false;
  const hostId = hostIdFromKey(threadKey);
  return paths.every((path) => store.peek(path, hostId).kind !== "miss");
}

export async function preloadVisuals(
  items: readonly TimelineItem[],
  threadKey: string | null,
  {
    docs,
    readFile,
    waitMs = VISUAL_PRELOAD_MS,
  }: {
    docs?: VisualPreloadDocs;
    readFile?: RemoteVisualReadFile | null;
    waitMs?: number;
  } = {},
): Promise<void> {
  const hostId = hostIdFromKey(threadKey);
  const paths = visualPaths(items);
  if (!paths.length) return;
  const frameLoad =
    !docs && !visualFrameReady && visualFramePreloader
      ? visualFramePreloader().then(visualFrameLoaded, () => {})
      : null;
  const docWork =
    hostId && !readFile
      ? null
      : (async () => {
          const remote = hostId ? { hostId, readFile: readFile ?? null } : null;
          const activeDocs = docs ?? registeredDocs;
          const fetchMissing = (store: VisualPreloadDocs) =>
            Promise.all(
              paths
                .filter((path) => store.peek(path, hostId).kind === "miss")
                .map((path) => store.fetchDoc(path, undefined, remote)),
            );
          const docLoads = activeDocs
            ? fetchMissing(activeDocs)
            : import("./visualStore").then(({ visualDocs }) => fetchMissing(visualDocs));
          let timer: ReturnType<typeof setTimeout> | undefined;
          const deadline = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, waitMs);
          });
          try {
            await Promise.race([docLoads, deadline]);
          } finally {
            clearTimeout(timer);
          }
        })();
  await Promise.all([docWork, frameLoad]);
}
