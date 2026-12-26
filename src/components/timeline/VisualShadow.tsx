import { createMemo, onCleanup, onMount } from "solid-js";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import { mountVisualShadow, type SanitizedVisual } from "../../lib/visuals/visualShadow";
import styles from "./VisualShadow.module.css";

interface VisualShadowProps {
  visual: SanitizedVisual;
  class?: string | undefined;
  onAddDraft?: ((text: string) => void) | undefined;
  ref?: (el: HTMLDivElement) => void;
}

export function VisualShadow(props: VisualShadowProps) {
  let host: HTMLDivElement | undefined;
  const onAddDraft = createMemo(() => props.onAddDraft);
  onMount(() => {
    if (!host) return;
    onCleanup(
      mountVisualShadow(host, props.visual, {
        onAddDraft: (text) => onAddDraft()?.(text),
      }),
    );
  });
  return (
    <div class={props.class ? `${styles.container} ${props.class}` : styles.container}>
      <div
        ref={(el) => {
          host = el;
          props.ref?.(el);
        }}
        {...{ [SHADOW_FOCUS_HOST]: "" }}
      />
    </div>
  );
}
