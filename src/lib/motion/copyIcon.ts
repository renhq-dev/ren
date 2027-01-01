import type { Accessor } from "solid-js";
import { prefersReducedMotion } from "../platform/media";
import { createEnterPhase, createPresence } from "./presence";

export const COPY_ICON_EXIT_MS = 180;

export interface CopyIconState {
  engaged: Accessor<boolean>;
  shown: Accessor<boolean>;
}

export function createCopyIconState(
  copied: Accessor<boolean>,
  reducedMotion: () => boolean = prefersReducedMotion,
): CopyIconState {
  return createSwapState(copied, () => (reducedMotion() ? 0 : COPY_ICON_EXIT_MS));
}

export function createSwapState(
  active: Accessor<boolean>,
  exitMs: number | Accessor<number> = COPY_ICON_EXIT_MS,
): CopyIconState {
  const presence = createPresence(active, exitMs);
  const shown = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => !presence.animated(),
  });
  return {
    engaged: presence.mounted,
    shown,
  };
}
