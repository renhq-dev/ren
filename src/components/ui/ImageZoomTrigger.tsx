import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { imageZoomLabel } from "../../lib/media/mediaViewerGallery";

interface ImageZoomTriggerProps {
  active?: boolean;
  alt?: string | null;
  class?: string | undefined;
  children: JSX.Element;
}

export function ImageZoomTrigger(props: ImageZoomTriggerProps) {
  const active = createMemo(() => props.active ?? true);
  const label = createMemo(() => (active() ? imageZoomLabel(props.alt) : undefined));
  return (
    <button
      type="button"
      class={props.class}
      data-zoom-trigger={active() ? "true" : undefined}
      disabled={!active()}
      tabindex={active() ? 0 : -1}
      aria-hidden={!active() ? "true" : undefined}
      aria-label={label()}
    >
      {props.children}
    </button>
  );
}
