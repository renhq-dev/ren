import { bindObserver } from "../../lib/interaction/reactive";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import { VISUAL_LOAD_EVENT } from "../../lib/visuals/visualArrival";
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
  bindObserver(
    () => props.visual,
    (visual) => {
      if (!host) return undefined;
      const dispose = mountVisualShadow(host, visual, {
        onAddDraft: (text) => props.onAddDraft?.(text),
      });
      host.dispatchEvent(new Event(VISUAL_LOAD_EVENT, { bubbles: true }));
      return dispose;
    },
  );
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
