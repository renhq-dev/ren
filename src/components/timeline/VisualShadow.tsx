import { createMemo, onSettled } from "solid-js";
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
  onSettled(() => {
    if (!host) return undefined;
    return mountVisualShadow(host, props.visual, {
      onAddDraft: (text) => onAddDraft()?.(text),
    });
  });
  return (
    <div class={props.class ? `${styles.container} ${props.class}` : styles.container}>
      <div
        ref={[
          (el) => {
            host = el;
          },
          props.ref,
        ]}
        {...{ [SHADOW_FOCUS_HOST]: "" }}
      />
    </div>
  );
}
