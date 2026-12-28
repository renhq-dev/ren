import { isRemoteHostKey } from "../daemon/hostRef";
import { parseMessageSegments } from "../timeline/segments";
import type { TimelineItem } from "../timeline/timeline";
import type { visualDocs } from "./visualStore";

const VISUAL_PRELOAD_MS = 500;

export function visualPaths(items: readonly TimelineItem[]): string[] {
  const paths = new Set<string>();
  for (const item of items) {
    if (item.type !== "assistant_message" || !item.text?.includes('"visual")')) continue;
    for (const segment of parseMessageSegments(item.text)) {
      if (segment.kind === "visual") paths.add(segment.path);
    }
  }
  return Array.from(paths);
}

type Docs = Pick<typeof visualDocs, "peek" | "fetchDoc">;

export async function preloadVisuals(
  items: readonly TimelineItem[],
  threadKey: string | null,
  {
    docs,
    waitMs = VISUAL_PRELOAD_MS,
    preloadFrame,
  }: { docs?: Docs; waitMs?: number; preloadFrame?: () => Promise<unknown> } = {},
): Promise<void> {
  if (isRemoteHostKey(threadKey)) return;
  const paths = visualPaths(items);
  if (!paths.length) return;
  const fetchMissing = (store: Docs) =>
    Promise.all(paths.filter((path) => !store.peek(path)).map((path) => store.fetchDoc(path)));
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
    await Promise.race([Promise.all([loads, preloadFrame?.().catch(() => {})]), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
