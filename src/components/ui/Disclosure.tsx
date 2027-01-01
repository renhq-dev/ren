import { createMemo, Show, type ParentProps } from "solid-js";
import styles from "./Disclosure.module.css";

export function Disclosure(
  props: ParentProps<{ id?: string; open: boolean; class?: string | undefined }>,
) {
  const initiallyOpen = createMemo<boolean>((initial = true) => initial && props.open);
  return (
    <Show when={props.open}>
      <div
        id={props.id}
        class={`${styles.disclosure} ${props.class ?? ""}`}
        data-enter={initiallyOpen() ? undefined : "true"}
      >
        {props.children}
      </div>
    </Show>
  );
}
