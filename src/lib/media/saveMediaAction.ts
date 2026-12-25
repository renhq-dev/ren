import { batch, createSignal } from "solid-js";
import { createAction } from "../actionStatus";
import type { MediaKind } from "./saveMedia";

export const SAVED_DONE_MS = 1400;

export function createSaveMediaAction(
  source: () => string | Blob | null | undefined,
  kind: MediaKind | (() => MediaKind),
  name: () => string | undefined = () => undefined,
) {
  const [failed, setFailed] = createSignal(false);
  const action = createAction(async (isCurrent) => {
    const media = source();
    if (!media) return false;
    const mediaKind = typeof kind === "function" ? kind() : kind;
    const src = typeof media === "string" ? media : URL.createObjectURL(media);
    const filename = name();
    setFailed(false);
    try {
      const { saveMedia } = await import("./saveMedia");
      return (await saveMedia(src, mediaKind, filename)).saved;
    } catch {
      if (isCurrent()) setFailed(true);
      return false;
    } finally {
      if (src !== media) URL.revokeObjectURL(src);
    }
  }, SAVED_DONE_MS);

  return {
    busy: action.busy,
    slow: action.slow,
    done: action.done,
    failed,
    start: action.start,
    reset: () =>
      batch(() => {
        setFailed(false);
        action.reset();
      }),
  };
}
