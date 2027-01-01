import { hostIdFromKey } from "../daemon/hostRef";
import { parseMessageSegments } from "../timeline/segments";
import type { TimelineItem } from "../timeline/timeline";
import type { RemoteVisualReadFile } from "./visualDocs";
import { visualDocs } from "./visualStore";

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
  docs: Pick<Docs, "peek"> = visualDocs,
): boolean {
  const paths = visualPaths(items);
  if (!paths.length) return true;
  const hostId = hostIdFromKey(threadKey);
  return paths.every((path) => docs.peek(path, hostId).kind !== "miss");
}

type Docs = Pick<typeof visualDocs, "peek" | "fetchDoc">;

export async function preloadVisuals(
  items: readonly TimelineItem[],
  threadKey: string | null,
  {
    docs = visualDocs,
    readFile,
    waitMs = VISUAL_PRELOAD_MS,
  }: {
    docs?: Docs;
    readFile?: RemoteVisualReadFile | null;
    waitMs?: number;
  } = {},
): Promise<void> {
  const hostId = hostIdFromKey(threadKey);
  const paths = visualPaths(items);
  if (!paths.length) return;
  if (hostId && !readFile) return;
  const remote = hostId ? { hostId, readFile: readFile ?? null } : null;
  const loads = Promise.all(
    paths
      .filter((path) => docs.peek(path, hostId).kind === "miss")
      .map((path) => docs.fetchDoc(path, undefined, remote)),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.race([loads, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
