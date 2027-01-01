import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { imageZoomLabel } from "../../lib/media/mediaViewerGallery";
import { BaseButton } from "../ui/BaseButton";

interface ImageZoomTriggerProps {
  "data-tooltip"?: string | undefined;
  "data-tooltip-detail"?: string | undefined;
  active?: boolean;
  alt?: string | null;
  class?: string | undefined;
  children: JSX.Element;
}

export function ImageZoomTrigger(props: ImageZoomTriggerProps) {
  const active = createMemo(() => props.active ?? true);
  const label = createMemo(() => (active() ? imageZoomLabel(props.alt) : undefined));
  return (
    <BaseButton
      data-tooltip={active() ? props["data-tooltip"] : undefined}
      data-tooltip-detail={active() ? props["data-tooltip-detail"] : undefined}
      class={props.class}
      data-zoom-trigger={active() ? "true" : undefined}
      disabled={!active()}
      tabindex={active() ? 0 : -1}
      aria-hidden={!active() ? "true" : undefined}
      aria-label={label()}
    >
      {props.children}
    </BaseButton>
  );
}
