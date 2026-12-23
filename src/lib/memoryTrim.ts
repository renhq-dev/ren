import { MAX_PREVIEW_CACHE_BYTES, trimPreviewCache } from "./media/filePreview";
import { MAX_DIFF_CACHE_BYTES, trimLocationDiffCache } from "./git/locationDiff";
import { MARKDOWN_CACHE_MAX_BYTES, trimMarkdownCache } from "./timeline/markdown";
import { REMOTE_IMAGE_CACHE_MAX_BYTES, trimRemoteImageCache } from "./media/remoteMedia";
import { VISUAL_DOC_MAX_BYTES } from "./visuals/visualDocs";
import { visualDocs } from "./visuals/visualStore";

export const BACKGROUND_TRIM_DELAY_MS = 15_000;
export const COLD_CACHE_TRIM_RATIO = 0.25;
export const MEDIA_CACHE_TRIM_RATIO = 0.5;

export function trimBackgroundCaches(activeCwd: string | null = null): number {
  let evicted = 0;
  evicted += trimMarkdownCache(Math.floor(MARKDOWN_CACHE_MAX_BYTES * COLD_CACHE_TRIM_RATIO));
  evicted += trimLocationDiffCache(
    Math.floor(MAX_DIFF_CACHE_BYTES * COLD_CACHE_TRIM_RATIO),
    activeCwd,
  );
  evicted += trimPreviewCache(Math.floor(MAX_PREVIEW_CACHE_BYTES * COLD_CACHE_TRIM_RATIO));
  evicted += visualDocs.trim(Math.floor(VISUAL_DOC_MAX_BYTES * COLD_CACHE_TRIM_RATIO));
  evicted += trimRemoteImageCache(
    Math.floor(REMOTE_IMAGE_CACHE_MAX_BYTES * MEDIA_CACHE_TRIM_RATIO),
  );
  return evicted;
}

interface MemoryTrimCoordinatorOptions {
  doc?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  delayMs?: number;
  activeCwd?: () => string | null;
  onTrim?: () => void;
}

export function createMemoryTrimCoordinator(options: MemoryTrimCoordinatorOptions = {}) {
  const doc = options.doc ?? (typeof document !== "undefined" ? document : null);
  const delayMs = options.delayMs ?? BACKGROUND_TRIM_DELAY_MS;
  const onTrim = options.onTrim ?? (() => void trimBackgroundCaches(options.activeCwd?.() ?? null));
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const onVisibilityChange = () => {
    if (!doc) return;
    if (doc.visibilityState !== "hidden") {
      cancel();
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (doc.visibilityState === "hidden") onTrim();
    }, delayMs);
  };

  doc?.addEventListener("visibilitychange", onVisibilityChange);

  return {
    dispose() {
      cancel();
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
    },
    pending: () => timer !== null,
  };
}
