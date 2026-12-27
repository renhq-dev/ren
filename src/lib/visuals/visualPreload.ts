import { isRemoteHostKey } from "../daemon/hostRef";
import { parseMessageSegments } from "../timeline/segments";
import type { TimelineItem } from "../timeline/timeline";
import { visualDocs } from "./visualStore";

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
  docs: Docs = visualDocs,
  waitMs = VISUAL_PRELOAD_MS,
): Promise<void> {
  if (isRemoteHostKey(threadKey)) return;
  const loads = visualPaths(items)
    .filter((path) => !docs.peek(path))
    .map((path) => docs.fetchDoc(path));
  if (loads.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.race([Promise.all(loads), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
