import { Show, type ParentProps } from "solid-js";
import { createDisclosurePresence } from "../../lib/motion/presence";
import styles from "./Disclosure.module.css";

export function Disclosure(
  props: ParentProps<{ id?: string; open: boolean; class?: string | undefined }>,
) {
  const disclosure = createDisclosurePresence(() => props.open);
  return (
    <Show when={disclosure.mounted()}>
      <div
        id={props.id}
        class={`${styles.disclosure} ${props.class ?? ""}`}
        data-enter={disclosure.enter()}
      >
        {props.children}
      </div>
    </Show>
  );
}
