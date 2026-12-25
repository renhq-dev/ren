import type { Accessor } from "solid-js";
import { createEnterPhase } from "../interaction/dialog";
import { prefersReducedMotion } from "../platform/media";
import { createPresence } from "./presence";

export const COPY_ICON_EXIT_MS = 180;

export interface CopyIconState {
  engaged: Accessor<boolean>;
  shown: Accessor<boolean>;
}

export function createCopyIconState(
  copied: Accessor<boolean>,
  reducedMotion: () => boolean = prefersReducedMotion,
): CopyIconState {
  const presence = createPresence(copied, () => (reducedMotion() ? 0 : COPY_ICON_EXIT_MS));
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

export function createSwapState(active: Accessor<boolean>): CopyIconState {
  const presence = createPresence(active, () => COPY_ICON_EXIT_MS);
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
