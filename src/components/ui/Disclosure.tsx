import { Show, type ParentProps } from "solid-js";
import { createDisclosurePresence } from "../../lib/motion/presence";
import styles from "./Disclosure.module.css";

export function Disclosure(props: ParentProps<{ open: boolean; class?: string }>) {
  const disclosure = createDisclosurePresence(() => props.open);
  return (
    <Show when={disclosure.mounted()}>
      <div class={`${styles.disclosure} ${props.class ?? ""}`} data-enter={disclosure.enter()}>
        {props.children}
      </div>
    </Show>
  );
}
