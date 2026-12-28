import { createMemo, Show } from "solid-js";
import { splitFileExtension } from "../../lib/git/locationDiff";
import styles from "./FileName.module.css";

export function FileName(props: { name: string; class?: string | undefined }) {
  const name = createMemo(() => props.name.replace(/\r\n|\r|\n/g, " "));
  const parts = createMemo(() => splitFileExtension(name()));
  return (
    <span class={`${styles.name} ${props.class ?? ""}`} translate="no">
      <span class={styles.full}>{name()}</span>
      <span class={styles.stem} aria-hidden="true" data-text={parts().stem} />
      <Show when={parts().extension}>
        {(extension) => (
          <span class={styles.extension} aria-hidden="true" data-text={extension()} />
        )}
      </Show>
    </span>
  );
}
