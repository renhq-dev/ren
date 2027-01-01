import { hostIdFromKey } from "../daemon/hostRef";
import { parseMessageSegments } from "../timeline/segments";
import type { TimelineItem } from "../timeline/timeline";
import { isVisualCached } from "./visualCache";
import type { RemoteVisualReadFile } from "./visualDocs";
import type { visualDocs } from "./visualStore";

const VISUAL_PRELOAD_MS = 500;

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
  peek: (path: string, hostId?: string | null) => boolean = isVisualCached,
): boolean {
  const paths = visualPaths(items);
  if (!paths.length) return true;
  const hostId = hostIdFromKey(threadKey);
  return paths.every((path) => peek(path, hostId));
}

type Docs = Pick<typeof visualDocs, "peek" | "fetchDoc">;

export async function preloadVisuals(
  items: readonly TimelineItem[],
  threadKey: string | null,
  {
    docs,
    readFile,
    waitMs = VISUAL_PRELOAD_MS,
    preloadFrame,
  }: {
    docs?: Docs;
    readFile?: RemoteVisualReadFile | null;
    waitMs?: number;
    preloadFrame?: () => Promise<unknown>;
  } = {},
): Promise<void> {
  const hostId = hostIdFromKey(threadKey);
  const paths = visualPaths(items);
  if (!paths.length) return;
  const fetchMissing = (store: Docs) => {
    if (hostId && !readFile) return undefined;
    const remote = hostId ? { hostId, readFile: readFile ?? null } : null;
    return Promise.all(
      paths
        .filter((path) => store.peek(path, hostId).kind === "miss")
        .map((path) => store.fetchDoc(path, undefined, remote)),
    );
  };
  const loads = docs
    ? fetchMissing(docs)
    : import("./visualStore").then(
        ({ visualDocs }) => fetchMissing(visualDocs),
        () => undefined,
      );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.all([preloadFrame?.().catch(() => {}), Promise.race([loads, deadline])]);
  } finally {
    clearTimeout(timer);
  }
}
